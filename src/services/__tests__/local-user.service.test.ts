import { createHash } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext, SuperAdminAuthContext } from "@/types/auth";
import { legacyBcryptFixtures, legacyLocalFixtures } from "@/lib/__tests__/bcrypt-compatibility.fixture";
import { localAuth, makeLocalTx, makeLocalUser, password, rawToken } from "./local-user.fixture";

const db = vi.hoisted(() => ({ $transaction: vi.fn(), user: { findFirst: vi.fn(), update: vi.fn(), updateMany: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({ prisma: db }));
const publishAccess = vi.hoisted(() => vi.fn());
vi.mock("@/lib/account-access-events", () => ({ publishAccountAccessChanged: publishAccess }));
import * as service from "@/services/local-user.service";

let fixture: ReturnType<typeof makeLocalTx>;
const root: SuperAdminAuthContext = { type: "super_admin", email: "root@example.com" };
const agentAuth = { ...localAuth, type: "agent" } as unknown as AuthContext;
const account = { username: " ALICE ", email: " Alice@Example.COM ", name: " Alice " };
const bootstrap = { name: "New workspace", initialAdmin: account };
const accept = () => service.acceptLocalCredential({ token: rawToken, password });
const expectStatus = (promise: Promise<unknown>, status: number) => expect(promise).rejects.toMatchObject({ status });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("APP_URL", "https://chorus.example.com/base-path");
  fixture = makeLocalTx();
  db.$transaction.mockImplementation(async (fn: (tx: typeof fixture.tx) => Promise<unknown>) => fn(fixture.tx));
});
afterEach(() => vi.unstubAllEnvs());

function expectLocked() {
  const { tx } = fixture;
  expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  const [sql, tenant] = tx.$queryRaw.mock.calls[0];
  expect(sql.join("?")).toContain('SELECT "uuid" FROM "Company" WHERE "uuid" = ? FOR UPDATE');
  expect(tenant).toBe(localAuth.companyUuid);
  expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.company.findUnique.mock.invocationCallOrder[0]);
  expect(tx.company.findUnique.mock.invocationCallOrder[0]).toBeLessThan(tx.user.findFirst.mock.invocationCallOrder[0]);
  expect(db.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 15000 });
}
function expectNoSecrets(value: unknown) {
  const serialized = JSON.stringify(value);
  for (const secret of ["passwordHash", "tokenHash", "oidcSub", "sessionVersion", "existing-secret-hash", password]) expect(serialized).not.toContain(secret);
}

// Account authority is Superadmin-only: every legacy workspace-local account
// mutation is retired server-side. These tests pin the lockout contract for
// all four legacy mutation entry points across every actor type.
describe("legacy mutation lockout", () => {
  const LOCKOUT = { status: 403, code: "FORBIDDEN", message: "Legacy workspace account management is retired; Superadmin account administration is required" };
  // The lockout rejects before the actor is inspected, so a hypothetical
  // super_admin context is exercised too via a cast (legacy routes never
  // produce one; requireAuth yields AuthContext only).
  const mutations: [string, (auth: AuthContext | SuperAdminAuthContext) => Promise<unknown>][] = [
    ["createLocalUser", auth => service.createLocalUser(auth as AuthContext, account)],
    ["updateLocalUser", auth => service.updateLocalUser(auth as AuthContext, "target-a", { status: "disabled" })],
    ["removeLocalUser", auth => service.removeLocalUser(auth as AuthContext, "target-a")],
    ["issueLocalUserCredential", auth => service.issueLocalUserCredential(auth as AuthContext, "target-a", { purpose: "reset" })],
  ];
  it.each(mutations)("rejects %s for any actor with a standard 403 before any work", async (_name, mutate) => {
    for (const auth of [localAuth, agentAuth, root]) {
      await expect(mutate(auth)).rejects.toMatchObject(LOCKOUT);
    }
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(publishAccess).not.toHaveBeenCalled();
    const { tx } = fixture;
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.userCredentialToken.create).not.toHaveBeenCalled();
    expect(tx.localUserAudit.create).not.toHaveBeenCalled();
  });
  it.each(mutations)("rejects %s with invalid or malformed input without parsing or transactions", async (_name, mutate) => {
    await expect(mutate(localAuth)).rejects.toMatchObject(LOCKOUT);
    await expect(mutate(root)).rejects.toMatchObject(LOCKOUT);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(publishAccess).not.toHaveBeenCalled();
  });
  it("rejects invalid create input the same way as valid input", async () => {
    for (const input of [{}, { ...account, password }, { ...account, username: "bad@user" }, { ...account, workspaceAdmin: "true" }]) {
      await expect(service.createLocalUser(localAuth, input)).rejects.toMatchObject(LOCKOUT);
    }
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("committed lifecycle access-change publication", () => {
  it("publishes credential acceptance only after the transaction commits", async () => {
    let committed = false;
    db.$transaction.mockImplementation(async (fn: (tx: typeof fixture.tx) => Promise<unknown>) => {
      const result = await fn(fixture.tx);
      expect(publishAccess).not.toHaveBeenCalled();
      committed = true;
      return result;
    });
    publishAccess.mockImplementation(() => { expect(committed).toBe(true); });
    await accept();
    expect(publishAccess).toHaveBeenCalledExactlyOnceWith({ companyUuid: "tenant-a", userUuid: "target-a" });
  });
  it("never publishes a rolled-back acceptance", async () => {
    fixture.tx.localUserAudit.create.mockRejectedValue(new Error("audit failed"));
    await expectStatus(accept(), 500);
    expect(publishAccess).not.toHaveBeenCalled();
  });
});

describe("local identity and password contracts", () => {
  it("normalizes username/email and returns only an explicit public DTO", () => {
    expect(service.normalizeLocalUsername(account.username)).toBe("alice");
    expect(service.normalizeLocalEmail(account.email)).toBe("alice@example.com");
    const dto = service.publicLocalUser(makeLocalUser());
    expect(dto).toEqual({ uuid: "target-a", companyUuid: "tenant-a", username: "alice", email: "alice@example.com", name: "Alice", workspaceAdmin: false, status: "active", createdAt: "2026-10-15T00:00:00.000Z" });
    expectNoSecrets(dto);
  });
  it.each([null, "ab", "@alice", "alice@example.com", "汉字用户", "a".repeat(65), "-alice", "ali ce"])("rejects invalid username %j", value => {
    expect(() => service.normalizeLocalUsername(value)).toThrow();
  });
  it.each([null, "not-email", "a@", `${"a".repeat(250)}@example.com`])("rejects invalid email %j", value => {
    expect(() => service.normalizeLocalEmail(value)).toThrow();
  });
  it.each([null, "a".repeat(7), "a".repeat(73), "界".repeat(25), "😀".repeat(19), "😀".repeat(7)])("rejects unsafe password %j", value => {
    expect(() => service.validateLocalPassword(value)).toThrow();
  });
  it.each(["a".repeat(8), "a".repeat(72), "界".repeat(8), "界".repeat(24), "😀".repeat(8), "😀".repeat(18)])("allows safe UTF-8 password boundaries %j", value => {
    expect(() => service.validateLocalPassword(value)).not.toThrow();
  });
});

describe("eight-character credential acceptance", () => {
  it.each(["invite", "reset"])("accepts an eight-character password for %s without weakening token checks", async purpose => {
    fixture.token.purpose = purpose;
    if (purpose === "invite") Object.assign(fixture.target, { status: "invited", passwordHash: null });
    await expect(service.acceptLocalCredential({ token: rawToken, password: "aaaaaaaa" })).resolves.toEqual({ accepted: true });
    expect(fixture.tx.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "active", passwordHash: expect.any(String) }) }));
    const hash = fixture.tx.user.update.mock.calls[0][0].data.passwordHash;
    expect(bcrypt.getRounds(hash)).toBe(12);
    expect(await bcrypt.compare("aaaaaaaa", hash)).toBe(true);
  });
});

describe("bootstrap and initial-admin flows", () => {
  it.each([undefined, "", "   "])("accepts omitted/blank invitation name %j for bootstrap", async name => {
    const initialAdmin = { username: account.username, email: account.email, ...(name === undefined ? {} : { name }) };
    await service.bootstrapLocalCompany(root, { name: bootstrap.name, initialAdmin });
    for (const [args] of fixture.tx.user.create.mock.calls) expect(args.data.name).toBeUndefined();
  });
  it.each([undefined, "", "not a URL", "https://user:secret@example.com", "ftp://example.com"])("issues credential links independently of APP_URL %j", async origin => {
    if (origin === undefined) delete process.env.APP_URL;
    else vi.stubEnv("APP_URL", origin);
    const result = await service.bootstrapLocalCompany(root, bootstrap);
    expect(result.credentialLink!.url).toMatch(/^\/login\/local\/accept\?token=[A-Za-z0-9_-]{43}$/);
  });
  it("atomically bootstraps invited first admin with explicit local-only flags and hashed relative link", async () => {
    const result = await service.bootstrapLocalCompany(root, bootstrap);
    const { tx } = fixture;
    expect(tx.company.create).toHaveBeenCalledWith({ data: { name: bootstrap.name, localAuthEnabled: true, oidcEnabled: false } });
    expect(tx.user.create).toHaveBeenCalledWith({ data: expect.objectContaining({ companyUuid: "tenant-new", authType: "local", username: "alice", email: "alice@example.com", localEmail: "alice@example.com", workspaceAdmin: true, status: "invited" }) });
    const url = new URL(result.credentialLink.url, "https://browser.example");
    const raw = url.searchParams.get("token")!;
    expect(result.credentialLink.url).toMatch(/^\/login\/local\/accept\?token=/);
    expect(url.origin).toBe("https://browser.example");
    expect(url.pathname).toBe("/login/local/accept");
    expect(raw).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tx.userCredentialToken.create).toHaveBeenCalledWith({ data: {
      companyUuid: "tenant-new", userUuid: "target-a", tokenHash: createHash("sha256").update(raw).digest("hex"),
      purpose: "invite", sessionVersion: 3, expiresAt: new Date(result.credentialLink.expiresAt),
    } });
    expect(new Date(result.credentialLink.expiresAt).getTime() - Date.now()).toBeGreaterThan(service.CREDENTIAL_LINK_TTL_MS - 5000);
    expect(tx.localUserAudit.create).toHaveBeenCalledWith({ data: { companyUuid: "tenant-new", actorType: "super_admin", actorUuid: root.email, targetUuid: "target-a", action: "local_workspace_bootstrapped" } });
    expect(JSON.stringify(tx.localUserAudit.create.mock.calls)).not.toContain(raw);
    expectNoSecrets(result.user);
  });
  it("rejects non-superadmin and invalid bootstrap before writes", async () => {
    await expectStatus(service.bootstrapLocalCompany({ ...root, type: "user" } as unknown as SuperAdminAuthContext, bootstrap), 403);
    await expectStatus(service.bootstrapLocalCompany(root, { ...bootstrap, initialAdmin: { username: "@bad", email: "bad" } }), 400);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it.each(["user", "token", "audit"])("%s failure rejects whole bootstrap transaction without a committed orphan or leaking error secrets", async stage => {
    const pending: string[] = [];
    const committed: string[] = [];
    fixture.tx.company.create.mockImplementation(async () => { pending.push("company"); return { uuid: "tenant-new", name: "New workspace" }; });
    const failure = new Error(`database query leaked ${password} and ${rawToken}`);
    if (stage === "user") fixture.tx.user.create.mockRejectedValue(failure);
    if (stage === "token") fixture.tx.userCredentialToken.create.mockRejectedValue(failure);
    if (stage === "audit") fixture.tx.localUserAudit.create.mockRejectedValue(failure);
    // Model commit/rollback, not database correctness: all bootstrap writes must
    // occur in the same callback, and a late failure must escape that callback.
    db.$transaction.mockImplementation(async (fn: (tx: typeof fixture.tx) => Promise<unknown>) => {
      try { const result = await fn(fixture.tx); committed.push(...pending); return result; }
      catch (error) { pending.length = 0; throw error; }
    });
    await expect(service.bootstrapLocalCompany(root, bootstrap)).rejects.toMatchObject({ status: 500, message: "Local account operation failed" });
    expect(committed).toEqual([]);
    expect(pending).toEqual([]);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.user.findFirst).not.toHaveBeenCalled();
  });
});

describe("local user list access guards", () => {
  it.each(["agent", "super_admin"] as const)("rejects %s without even opening management transaction", async type => {
    await expectStatus(service.listLocalUsers({ ...localAuth, type }), 403);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it.each([{ workspaceAdmin: false }, { authType: "oidc", localCredentialEnabled: false }, { status: "invited" }, { status: "disabled" }, { status: "deleted" }, { deletedAt: new Date() }, { passwordHash: null }])("revalidates actor inside lock and rejects ineligible admin %j", async patch => {
    Object.assign(fixture.actor, patch);
    await expectStatus(service.listLocalUsers(localAuth), 403);
    expectLocked();
    expect(fixture.tx.user.findMany).not.toHaveBeenCalled();
  });
  it.each([null, { localAuthEnabled: false, oidcEnabled: false }, { localAuthEnabled: false, oidcEnabled: true }])("rejects missing/nonlocal/OIDC-only company %j", async company => {
    fixture.tx.company.findUnique.mockResolvedValue(company);
    await expectStatus(service.listLocalUsers(localAuth), 403);
    expect(fixture.tx.user.findFirst).not.toHaveBeenCalled();
  });
  it("permits mixed company (localAuthEnabled=true, oidcEnabled=true)", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ localAuthEnabled: true, oidcEnabled: true });
    await expect(service.listLocalUsers(localAuth)).resolves.toEqual({ users: [service.publicLocalUser(fixture.target)], total: 1 });
  });
  it("rejects missing actor and scopes admin lookup to current tenant", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(null);
    await expectStatus(service.listLocalUsers(localAuth), 403);
    expect(fixture.tx.user.findFirst).toHaveBeenCalledWith({ where: { uuid: "admin-a", companyUuid: "tenant-a" } });
  });
  it("lists only nondeleted local users with safe DTO and pagination", async () => {
    expect(await service.listLocalUsers(localAuth, 2, 10)).toEqual({ users: [service.publicLocalUser(fixture.target)], total: 1 });
    expect(fixture.tx.user.findMany).toHaveBeenCalledWith({ where: { companyUuid: "tenant-a", OR: [{ authType: "local" }, { localCredentialEnabled: true }], deletedAt: null, status: { not: "deleted" } }, skip: 10, take: 10, orderBy: [{ createdAt: "desc" }, { uuid: "asc" }] });
  });
  it.each([[0, 20], [1.5, 20], [1, 101], [1, 0], [NaN, 20], [Number.MAX_SAFE_INTEGER, 100]])("rejects invalid pagination %j %j", async (page, size) => {
    await expectStatus(service.listLocalUsers(localAuth, page, size), 400);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("credential acceptance", () => {
  it.each(["missing", "expired", "used", "disabled", "stale"])("rejects %s credentials before expensive password hashing", async reason => {
    const hash = vi.spyOn(bcrypt, "hash");
    try {
      if (reason === "missing") fixture.tx.userCredentialToken.findUnique.mockResolvedValue(null);
      if (reason === "expired") fixture.token.expiresAt = new Date(0);
      if (reason === "used") Object.assign(fixture.token, { usedAt: new Date() });
      if (reason === "disabled") fixture.target.status = "disabled";
      if (reason === "stale") fixture.target.sessionVersion++;
      await expectStatus(accept(), 400);
      expect(hash).not.toHaveBeenCalled();
      expect(fixture.tx.user.update).not.toHaveBeenCalled();
    } finally { hash.mockRestore(); }
  });
  it.each(["short", "a".repeat(73), "界".repeat(25)])("invalid password never consumes token or opens transaction %j", async unsafe => {
    await expectStatus(service.acceptLocalCredential({ token: rawToken, password: unsafe }), 400);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(fixture.tx.userCredentialToken.updateMany).not.toHaveBeenCalled();
  });
  it.each([{}, { token: "bad", password }, { token: rawToken, password, companyUuid: "foreign" }])("rejects malformed/extra acceptance fields %j", async input => {
    await expectStatus(service.acceptLocalCredential(input), 400);
    expect(db.$transaction).not.toHaveBeenCalled();
  });
  it.each(["missing", "expired", "used", "purpose", "vanished-after-lock"])("rejects %s link without changing account", async reason => {
    if (reason === "missing") fixture.tx.userCredentialToken.findUnique.mockResolvedValue(null);
    if (reason === "expired") fixture.token.expiresAt = new Date(0);
    if (reason === "used") Object.assign(fixture.token, { usedAt: new Date() });
    if (reason === "purpose") fixture.token.purpose = "unexpected";
    if (reason === "vanished-after-lock") fixture.tx.userCredentialToken.findUnique.mockResolvedValueOnce(fixture.token).mockResolvedValueOnce(null);
    await expectStatus(accept(), 400);
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
    expect(fixture.tx.userCredentialToken.updateMany).not.toHaveBeenCalled();
  });
  it.each([{ status: "disabled" }, { status: "deleted" }, { deletedAt: new Date() }, { sessionVersion: 4 }, { passwordHash: null }])("reset cannot revive ineligible/stale account %j", async patch => {
    Object.assign(fixture.target, patch);
    await expectStatus(accept(), 400);
    expect(fixture.tx.userCredentialToken.updateMany).not.toHaveBeenCalled();
  });
  it.each([{ status: "active" }, { status: "invited", passwordHash: "already-set" }])("invite rejects already activated/credentialed account %j", async patch => {
    fixture.token.purpose = "invite";
    Object.assign(fixture.target, patch);
    await expectStatus(accept(), 400);
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
  });
  it("accepts invite for an active mixed OIDC user enrolling a local credential in a mixed company", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ uuid: "tenant-a", localAuthEnabled: true, oidcEnabled: true });
    fixture.token.purpose = "invite";
    Object.assign(fixture.target, { authType: "oidc", localCredentialEnabled: true, status: "active", passwordHash: null, oidcSub: "real-idp-sub" });
    await expect(accept()).resolves.toEqual({ accepted: true });
    expect(fixture.tx.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "active", passwordChangeRequiredAt: null, sessionVersion: { increment: 1 } }),
    }));
  });
  it("clears passwordChangeRequiredAt when accepting a reset link", async () => {
    fixture.target.passwordChangeRequiredAt = new Date("2026-12-20T00:00:00Z");
    await expect(accept()).resolves.toEqual({ accepted: true });
    expect(fixture.tx.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ passwordChangeRequiredAt: null, status: "active", sessionVersion: { increment: 1 } }),
    }));
  });
  it("nonlocal company fails as generic invalid link", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ localAuthEnabled: false, oidcEnabled: true });
    await expect(service.acceptLocalCredential({ token: rawToken, password })).rejects.toMatchObject({ status: 400, message: "Invalid or expired credential link" });
  });
  it("atomic compare-and-consume failure prevents replay account mutation", async () => {
    fixture.tx.userCredentialToken.updateMany.mockResolvedValue({ count: 0 });
    await expectStatus(accept(), 400);
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
    expect(fixture.tx.localUserAudit.create).not.toHaveBeenCalled();
  });
  it.each(["invite", "reset"])("accepts %s with bcrypt, hashed lookup, locked re-read, version binding and no implicit login", async purpose => {
    fixture.token.purpose = purpose;
    if (purpose === "invite") Object.assign(fixture.target, { status: "invited", passwordHash: null });
    expect(await accept()).toEqual({ accepted: true });
    expectLocked();
    const hash = createHash("sha256").update(rawToken).digest("hex");
    expect(fixture.tx.userCredentialToken.findUnique).toHaveBeenCalledTimes(2);
    expect(fixture.tx.userCredentialToken.findUnique).toHaveBeenNthCalledWith(2, { where: { tokenHash: hash } });
    expect(fixture.tx.userCredentialToken.findUnique.mock.invocationCallOrder[0]).toBeLessThan(fixture.tx.$queryRaw.mock.invocationCallOrder[0]);
    expect(fixture.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(fixture.tx.userCredentialToken.findUnique.mock.invocationCallOrder[1]);
    expect(fixture.tx.user.findFirst).toHaveBeenCalledWith({ where: { uuid: "target-a", companyUuid: "tenant-a" } });
    expect(fixture.tx.userCredentialToken.updateMany).toHaveBeenCalledWith({ where: { uuid: "token-a", tokenHash: hash, companyUuid: "tenant-a", userUuid: "target-a", sessionVersion: 3, usedAt: null, expiresAt: { gt: expect.any(Date) } }, data: { usedAt: expect.any(Date) } });
    const data = fixture.tx.user.update.mock.calls[0][0].data;
    expect(data).toMatchObject({ status: "active", sessionVersion: { increment: 1 } });
    expect(data.passwordHash).toMatch(/^\$2[ab]\$12\$/);
    expect(bcrypt.getRounds(data.passwordHash)).toBe(12);
    expect(await bcrypt.compare(password, data.passwordHash)).toBe(true);
    expect(fixture.tx.userCredentialToken.deleteMany).toHaveBeenCalledWith({ where: { companyUuid: "tenant-a", userUuid: "target-a", uuid: { not: "token-a" } } });
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith({ data: { companyUuid: "tenant-a", actorType: "user", actorUuid: "target-a", targetUuid: "target-a", action: `local_${purpose}_accepted` } });
    expectNoSecrets(fixture.tx.localUserAudit.create.mock.calls);
    Object.assign(fixture.token, { usedAt: new Date() });
    await expectStatus(accept(), 400);
    expect(fixture.tx.user.update).toHaveBeenCalledTimes(1);
  });
});

describe("local credential verification", () => {
  it.each(legacyLocalFixtures)("verifies legacy $name without rewriting credentials and rejects a wrong password", async legacy => {
    const user = makeLocalUser({ passwordHash: legacy.hash });
    db.user.findFirst.mockResolvedValue(user);

    const result = await service.verifyLocalLoginCredentials("tenant-a", "alice", legacy.password);
    expect(result).toMatchObject({ uuid: user.uuid, authType: "local", sessionVersion: 3 });
    expect(result).not.toHaveProperty("passwordHash");
    expect(await service.verifyLocalLoginCredentials("tenant-a", "alice", "wrong-password-123")).toBeNull();
    expect(user.passwordHash).toBe(legacy.hash);
    expect(user.sessionVersion).toBe(3);
    expect(db.user.update).not.toHaveBeenCalled();
    expect(db.user.updateMany).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
  });
  it("rejects a 73-byte extension of a valid legacy 72-byte password before lookup", async () => {
    const legacy = legacyBcryptFixtures.localUtf8Boundary;
    const tooLong = `${legacy.password}a`;
    db.user.findFirst.mockResolvedValue(makeLocalUser({ passwordHash: legacy.hash }));

    expect(Buffer.byteLength(legacy.password, "utf8")).toBe(72);
    expect(Buffer.byteLength(tooLong, "utf8")).toBe(73);
    expect(await service.verifyLocalLoginCredentials("tenant-a", "alice", tooLong)).toBeNull();
    expect(db.user.findFirst).not.toHaveBeenCalled();
  });
  it("uses tenant/normalized identity and returns safe version-bound identity only for valid eligible user", async () => {
    const hash = await bcrypt.hash(password, 4);
    db.user.findFirst.mockResolvedValue(makeLocalUser({ passwordHash: hash }));
    const result = await service.verifyLocalLoginCredentials("tenant-a", " ALICE@EXAMPLE.COM ", password);
    expect(result).toMatchObject({ uuid: "target-a", authType: "local", sessionVersion: 3, passwordChangeRequired: false });
    expect(result).not.toHaveProperty("passwordHash");
    expect(db.user.findFirst).toHaveBeenCalledWith({ where: { companyUuid: "tenant-a", OR: [{ authType: "local" }, { localCredentialEnabled: true }], localEmail: "alice@example.com", company: { localAuthEnabled: true } } });
    expect(await service.verifyLocalLoginCredentials("tenant-a", "alice", "wrong-password-123")).toBeNull();
  });
  it("verifies mixed OIDC+local user and reports passwordChangeRequired when forced rotation is active", async () => {
    const hash = await bcrypt.hash(password, 4);
    db.user.findFirst.mockResolvedValue(makeLocalUser({
      authType: "oidc",
      localCredentialEnabled: true,
      passwordHash: hash,
      passwordChangeRequiredAt: new Date("2026-12-21T00:00:00Z"),
    }));
    const result = await service.verifyLocalLoginCredentials("tenant-a", "alice", password);
    expect(result).toMatchObject({ uuid: "target-a", authType: "local", sessionVersion: 3, passwordChangeRequired: true });
    expect(result).not.toHaveProperty("passwordHash");
  });
  it.each([null, makeLocalUser({ status: "disabled" }), makeLocalUser({ status: "invited" }), makeLocalUser({ deletedAt: new Date() }), makeLocalUser({ passwordHash: null })])("rejects missing/ineligible user without exposing credentials", async user => {
    db.user.findFirst.mockResolvedValue(user);
    expect(await service.verifyLocalLoginCredentials("tenant-a", "alice", password)).toBeNull();
  });
  it("unsafe passwords bypass identity lookup while still returning generic failure", async () => {
    expect(await service.verifyLocalLoginCredentials("tenant-a", "alice", "short")).toBeNull();
    expect(db.user.findFirst).not.toHaveBeenCalled();
  });
});