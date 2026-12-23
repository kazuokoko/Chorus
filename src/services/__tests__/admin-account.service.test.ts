// Superadmin human-account administration service tests (task 6d624008).
//
// Covers the cross-tenant Superadmin lifecycle (list/create/update/remove,
// credential issuance, forced rotation) plus self-service password change
// and own security state. Reuses the shared local-user fixtures so the
// transaction mocks mirror local-user.service.test.ts conventions.
import { beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { ApiError } from "@/lib/api-handler";
import type { SuperAdminAuthContext, UserAuthContext } from "@/types/auth";
import { makeLocalTx, makeLocalUser, password } from "./local-user.fixture";

const mocks = vi.hoisted(() => ({
  db: {
    $transaction: vi.fn(),
    user: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn() },
  },
  publishAccess: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: mocks.db }));
vi.mock("@/lib/account-access-events", () => ({ publishAccountAccessChanged: mocks.publishAccess }));

import {
  changeOwnPassword,
  createAdminAccount,
  forceAdminPasswordChange,
  getOwnSecurityState,
  issueAdminAccountCredential,
  listAdminAccounts,
  publicAdminAccount,
  removeAdminAccount,
  updateAdminAccount,
} from "@/services/admin-account.service";

const root = { type: "super_admin", email: "root@example.com" } satisfies SuperAdminAuthContext;
const userAuth = {
  type: "user", companyUuid: "tenant-a", actorUuid: "target-a",
  authType: "local", workspaceAdmin: false, sessionScope: "full",
} satisfies UserAuthContext;

const COMPANY_UUID = "tenant-a";

// Real bcrypt comparison needs a real hash: the fixture's placeholder
// 'existing-secret-hash' would make bcrypt.compare throw, so tests that reach
// the comparison override the target with a genuinely hashed password.
const hashedKnown = bcrypt.hashSync(password, 4);
const hashedOther = bcrypt.hashSync("a-completely-different-password-9", 4);

async function expectError(promise: Promise<unknown>, code: string, status: number, message?: string) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ApiError);
  const apiError = error as ApiError;
  expect(apiError.code).toBe(code);
  expect(apiError.status).toBe(status);
  if (message !== undefined) expect(apiError.message).toBe(message);
}

let fixture: ReturnType<typeof makeLocalTx>;

beforeEach(() => {
  vi.resetAllMocks();
  fixture = makeLocalTx();
  mocks.db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(fixture.tx));
});

describe("Superadmin guard", () => {
  it.each([
    ["list", () => listAdminAccounts(userAuth as unknown as SuperAdminAuthContext, COMPANY_UUID)],
    ["create", () => createAdminAccount(userAuth as unknown as SuperAdminAuthContext, COMPANY_UUID, { authType: "local", username: "alice", email: "a@b.com" })],
    ["update", () => updateAdminAccount(userAuth as unknown as SuperAdminAuthContext, COMPANY_UUID, "target-a", { name: "X" })],
    ["remove", () => removeAdminAccount(userAuth as unknown as SuperAdminAuthContext, COMPANY_UUID, "target-a")],
    ["credential", () => issueAdminAccountCredential(userAuth as unknown as SuperAdminAuthContext, COMPANY_UUID, "target-a", { purpose: "reset" })],
    ["force-rotation", () => forceAdminPasswordChange(userAuth as unknown as SuperAdminAuthContext, COMPANY_UUID, "target-a")],
  ])("%s rejects a non-Superadmin caller with 403 before touching the database", async (_name, call) => {
    await expectError(call(), "FORBIDDEN", 403, "Super Admin required");
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });

  it("rejects a missing auth context with 403", async () => {
    await expectError(listAdminAccounts(undefined as unknown as SuperAdminAuthContext, COMPANY_UUID), "FORBIDDEN", 403, "Super Admin required");
    expect(mocks.db.$transaction).not.toHaveBeenCalled();
  });
});

describe("listAdminAccounts", () => {
  it("maps pagination and returns redacted DTOs", async () => {
    mocks.db.user.findMany.mockResolvedValue([makeLocalUser()]);
    mocks.db.user.count.mockResolvedValue(1);
    const result = await listAdminAccounts(root, COMPANY_UUID, 2, 10);
    expect(mocks.db.user.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { companyUuid: COMPANY_UUID, deletedAt: null },
      skip: 10, take: 10,
      orderBy: [{ createdAt: "desc" }, { uuid: "asc" }],
    }));
    expect(result.total).toBe(1);
    expect(result.users[0].username).toBe("alice");
  });

  it.each([
    [0, 20], [1, 0], [1, 101], [-1, 20],
  ])("rejects invalid pagination (page=%s pageSize=%s) with 400", async (page, pageSize) => {
    await expectError(listAdminAccounts(root, COMPANY_UUID, page, pageSize), "BAD_REQUEST", 400, "Invalid pagination");
  });

  it("filters by local credential when kind=local", async () => {
    mocks.db.user.findMany.mockResolvedValue([]);
    mocks.db.user.count.mockResolvedValue(0);
    await listAdminAccounts(root, COMPANY_UUID, 1, 20, { kind: "local" });
    expect(mocks.db.user.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      where: expect.objectContaining({ OR: [{ authType: "local" }, { localCredentialEnabled: true }] }),
    }));
  });

  it("filters out local accounts when kind=oidc", async () => {
    mocks.db.user.findMany.mockResolvedValue([]);
    mocks.db.user.count.mockResolvedValue(0);
    await listAdminAccounts(root, COMPANY_UUID, 1, 20, { kind: "oidc" });
    expect(mocks.db.user.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      where: expect.objectContaining({ authType: { not: "local" } }),
    }));
  });

  it("maps status filter", async () => {
    mocks.db.user.findMany.mockResolvedValue([]);
    mocks.db.user.count.mockResolvedValue(0);
    await listAdminAccounts(root, COMPANY_UUID, 1, 20, { status: "invited" });
    expect(mocks.db.user.findMany.mock.calls[0][0]).toEqual(expect.objectContaining({
      where: expect.objectContaining({ status: "invited" }),
    }));
  });

  it("rejects unknown filter values with strict validation", async () => {
    await expectError(listAdminAccounts(root, COMPANY_UUID, 1, 20, { kind: "agent" }), "BAD_REQUEST", 400, "Invalid account input");
    await expectError(listAdminAccounts(root, COMPANY_UUID, 1, 20, { extra: true }), "BAD_REQUEST", 400, "Invalid account input");
  });

  it("never exposes secrets in the DTO payload", async () => {
    mocks.db.user.findMany.mockResolvedValue([makeLocalUser()]);
    mocks.db.user.count.mockResolvedValue(1);
    const result = await listAdminAccounts(root, COMPANY_UUID);
    const json = JSON.stringify(result.users[0]);
    expect(json).not.toContain("existing-secret-hash");
    expect(json).not.toContain("oidcSub");
    expect(json).not.toContain("sessionVersion");
    expect(json).not.toContain("passwordHash");
  });
});

describe("publicAdminAccount mapping", () => {
  it("classifies local accounts and strips secrets", () => {
    const dto = publicAdminAccount(makeLocalUser());
    expect(dto.kind).toBe("local");
    expect(dto.preprovisioned).toBe(false);
    expect(dto.localCredentialEnabled).toBe(true);
    expect(dto.passwordChangeRequired).toBe(false);
  });

  it("flags pre-provisioned OIDC placeholders", () => {
    const dto = publicAdminAccount(makeLocalUser({
      authType: "oidc", oidcSub: "preprovision_1234", localCredentialEnabled: false,
      passwordHash: null, username: null, localEmail: null,
    }));
    expect(dto.kind).toBe("oidc");
    expect(dto.preprovisioned).toBe(true);
    expect(dto.localCredentialEnabled).toBe(false);
  });

  it("does not flag trusted IdP subjects as pre-provisioned", () => {
    const dto = publicAdminAccount(makeLocalUser({
      authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: false, passwordHash: null,
    }));
    expect(dto.kind).toBe("oidc");
    expect(dto.preprovisioned).toBe(false);
  });

  it("reports forced rotation state", () => {
    const dto = publicAdminAccount(makeLocalUser({ passwordChangeRequiredAt: new Date() }));
    expect(dto.passwordChangeRequired).toBe(true);
  });
});

describe("createAdminAccount", () => {
  const localInput = { authType: "local", username: "bob.new", email: "Bob@Example.com", name: "Bob" };

  it("creates an invited local account with a synthetic subject and invite link", async () => {
    // The BLOCKER-2 duplicate-live-row check must find no live owner for a
    // fresh address; the fixture's default findFirst would return a row.
    fixture.tx.user.findFirst.mockResolvedValue(null);
    const result = await createAdminAccount(root, COMPANY_UUID, localInput);
    const createCall = fixture.tx.user.create.mock.calls[0][0];
    expect(createCall.data).toEqual(expect.objectContaining({
      companyUuid: COMPANY_UUID, authType: "local",
      username: "bob.new", email: "bob@example.com", localEmail: "bob@example.com",
      name: "Bob", workspaceAdmin: false, status: "invited", localCredentialEnabled: true,
    }));
    expect(createCall.data.oidcSub).toMatch(/^local_/);
    expect(result.user.status).toBe("invited");
    expect(result.credentialLink?.url).toMatch(/^\/login\/local\/accept\?token=[A-Za-z0-9_-]{43}$/);
    expect(result.credentialLink?.purpose).toBe("invite");
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ companyUuid: COMPANY_UUID, actorType: "super_admin", actorUuid: root.email, targetUuid: "target-a", action: "admin_local_account_created" }),
    }));
    // Creation issues no access-change event for an existing session holder.
    expect(mocks.publishAccess).not.toHaveBeenCalled();
  });

  it("rejects a local account whose email already belongs to a live row (BLOCKER-2 regression)", async () => {
    // A pre-provisioned OIDC row already carries this address. Creating a
    // local twin would let findOrCreateUserByOidc select the local row and
    // reject the OIDC user's first login with 401 (rejectEmailLinkTarget),
    // so creation conflicts instead of duplicating live rows.
    fixture.tx.user.findFirst.mockResolvedValue({ uuid: "existing-oidc-row" });
    await expectError(
      createAdminAccount(root, COMPANY_UUID, localInput),
      "CONFLICT", 409, "An account with this email already exists in this workspace",
    );
    expect(fixture.tx.user.create).not.toHaveBeenCalled();
    expect(fixture.tx.localUserAudit.create).not.toHaveBeenCalled();
  });

  it("rejects when the workspace local auth mode is disabled", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ uuid: COMPANY_UUID, localAuthEnabled: false, oidcEnabled: true });
    await expectError(createAdminAccount(root, COMPANY_UUID, localInput), "FORBIDDEN", 403, "Workspace local authentication is disabled");
    expect(fixture.tx.user.create).not.toHaveBeenCalled();
  });

  it("rejects invalid usernames and emails", async () => {
    await expectError(
      createAdminAccount(root, COMPANY_UUID, { authType: "local", username: "x", email: "bob@example.com" }),
      "BAD_REQUEST", 400,
      "Username must be 3-64 ASCII letters, numbers, dots, underscores or hyphens, without @",
    );
    await expectError(
      createAdminAccount(root, COMPANY_UUID, { authType: "local", username: "bob.new", email: "not-an-email" }),
      "BAD_REQUEST", 400, "Valid email is required",
    );
  });

  it("rejects malformed create payloads", async () => {
    await expectError(createAdminAccount(root, COMPANY_UUID, { authType: "local", username: "bob", email: "b@b.com", surprise: 1 }), "BAD_REQUEST", 400, "Invalid account input");
    await expectError(createAdminAccount(root, COMPANY_UUID, { authType: "agent" }), "BAD_REQUEST", 400, "Invalid account input");
  });

  it("pre-provisions an OIDC account without any credential material", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ uuid: COMPANY_UUID, localAuthEnabled: true, oidcEnabled: true });
    // The duplicate check is OR-based (no uuid), so the fixture's default
    // target would wrongly look like a duplicate: mock "no live row".
    fixture.tx.user.findFirst.mockResolvedValue(null);
    const result = await createAdminAccount(root, COMPANY_UUID, { authType: "oidc", email: "carol@example.com", name: "Carol" });
    const createCall = fixture.tx.user.create.mock.calls[0][0];
    expect(createCall.data).toEqual(expect.objectContaining({
      companyUuid: COMPANY_UUID, authType: "oidc", email: "carol@example.com",
      name: "Carol", status: "active", localCredentialEnabled: false,
    }));
    expect(createCall.data.oidcSub).toMatch(/^preprovision_/);
    expect(result.credentialLink).toBeUndefined();
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "admin_oidc_account_provisioned" }),
    }));
  });

  it("rejects OIDC pre-provisioning for an email that already has a live account", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ uuid: COMPANY_UUID, localAuthEnabled: true, oidcEnabled: true });
    fixture.tx.user.findFirst.mockResolvedValue({ uuid: "existing" });
    await expectError(
      createAdminAccount(root, COMPANY_UUID, { authType: "oidc", email: "carol@example.com" }),
      "CONFLICT", 409, "An account with this email already exists in this workspace",
    );
    expect(fixture.tx.user.create).not.toHaveBeenCalled();
  });

  it("rejects OIDC pre-provisioning when OIDC auth mode is disabled", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ uuid: COMPANY_UUID, localAuthEnabled: true, oidcEnabled: false });
    await expectError(
      createAdminAccount(root, COMPANY_UUID, { authType: "oidc", email: "carol@example.com" }),
      "FORBIDDEN", 403, "Workspace OIDC authentication is disabled",
    );
  });

  it("maps unique-constraint violations to 409 CONFLICT", async () => {
    mocks.db.$transaction.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    await expectError(createAdminAccount(root, COMPANY_UUID, localInput), "CONFLICT", 409, "Username or email already exists in this workspace");
  });

  it("maps unknown failures to 500 INTERNAL_ERROR without leaking details", async () => {
    mocks.db.$transaction.mockRejectedValue(new Error("connection reset by peer"));
    await expectError(createAdminAccount(root, COMPANY_UUID, localInput), "INTERNAL_ERROR", 500, "Admin account operation failed");
  });
});

describe("updateAdminAccount", () => {
  it("rejects login-identifier edits on OIDC accounts", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({
      authType: "oidc", oidcSub: "preprovision_x", localCredentialEnabled: false,
      passwordHash: null, username: null, localEmail: null, email: "carol@example.com",
    }));
    await expectError(
      updateAdminAccount(root, COMPANY_UUID, "target-a", { username: "new-name" }),
      "BAD_REQUEST", 400, "OIDC accounts do not support login identifier edits",
    );
  });

  it("re-enables a suspended passwordless invitation as invited (never active)", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ status: "disabled", passwordHash: null }));
    const result = await updateAdminAccount(root, COMPANY_UUID, "target-a", { status: "active" });
    expect(fixture.tx.user.update.mock.calls[0][0].data).toEqual(expect.objectContaining({ status: "invited" }));
    expect(result.user.status).toBe("invited");
    // Revocation on edit + fresh invite link issuance.
    expect(fixture.tx.userCredentialToken.deleteMany).toHaveBeenCalledTimes(2);
    expect(result.credentialLink?.purpose).toBe("invite");
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "admin_account_updated" }),
    }));
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });

  it("re-enables a disabled OIDC-only account straight to active, no invite link (B1a regression)", async () => {
    // B1 regression: OIDC-only accounts hold no password by design, so the
    // local "suspended passwordless invitation" rewrite must NOT apply to
    // them — re-enabling restores 'active' directly instead of rewriting to
    // 'invited' with an invite link that can never be accepted.
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({
      authType: "oidc", oidcSub: "real-idp-sub", localCredentialEnabled: false,
      passwordHash: null, username: null, localEmail: null, email: "carol@example.com", status: "disabled",
    }));
    const result = await updateAdminAccount(root, COMPANY_UUID, "target-a", { status: "active" });
    expect(fixture.tx.user.update.mock.calls[0][0].data).toEqual(expect.objectContaining({
      status: "active", sessionVersion: { increment: 1 },
    }));
    expect(result.user.status).toBe("active");
    expect(result.credentialLink).toBeUndefined();
    // Old sessions and stale links are still invalidated on re-enable.
    expect(fixture.tx.userCredentialToken.deleteMany).toHaveBeenCalledTimes(1);
    expect(fixture.tx.userCredentialToken.create).not.toHaveBeenCalled();
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "admin_account_updated" }),
    }));
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });

  it("still re-enables a passwordless local invitation as invited (B1a companion)", async () => {
    // The invited-rewrite must keep working for local-credential accounts.
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ status: "disabled", passwordHash: null }));
    const result = await updateAdminAccount(root, COMPANY_UUID, "target-a", { status: "active" });
    expect(result.user.status).toBe("invited");
    expect(result.credentialLink?.purpose).toBe("invite");
  });

  it("refuses to activate an invited user that has not accepted the invitation", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ status: "invited", passwordHash: null }));
    await expectError(
      updateAdminAccount(root, COMPANY_UUID, "target-a", { status: "active" }),
      "BAD_REQUEST", 400, "Accept an invitation before activating this user",
    );
  });

  it("protects the last effective Workspace Admin from demotion", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ workspaceAdmin: true, passwordHash: hashedKnown }));
    fixture.tx.user.count.mockResolvedValue(0);
    await expectError(
      updateAdminAccount(root, COMPANY_UUID, "target-a", { workspaceAdmin: false }),
      "CONFLICT", 409, "Cannot remove the last effective Workspace Admin",
    );
  });

  it("bumps the session generation, revokes links, audits and publishes on any edit", async () => {
    const result = await updateAdminAccount(root, COMPANY_UUID, "target-a", { name: "Renamed" });
    expect(fixture.tx.user.update.mock.calls[0][0].data).toEqual(expect.objectContaining({
      name: "Renamed", sessionVersion: { increment: 1 },
    }));
    expect(fixture.tx.user.update.mock.calls[0][0].data.sessionVersion.increment).toBe(1);
    expect(fixture.tx.userCredentialToken.deleteMany).toHaveBeenCalledTimes(1);
    // The returned DTO is presentation-safe: session generation never leaks.
    expect(result.user).not.toHaveProperty("sessionVersion");
    expect(result.user).not.toHaveProperty("passwordHash");
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });

  it("requires local auth mode enabled for local-account edits", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ uuid: COMPANY_UUID, localAuthEnabled: false, oidcEnabled: true });
    await expectError(
      updateAdminAccount(root, COMPANY_UUID, "target-a", { name: "Renamed" }),
      "FORBIDDEN", 403, "Workspace local authentication is disabled",
    );
  });

  it("404s when the target account does not exist", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(null);
    await expectError(updateAdminAccount(root, COMPANY_UUID, "ghost", { name: "X" }), "NOT_FOUND", 404, "Account not found");
  });

  it("rejects empty and unknown update payloads", async () => {
    await expectError(updateAdminAccount(root, COMPANY_UUID, "target-a", {}), "BAD_REQUEST", 400, "Invalid account input");
    await expectError(updateAdminAccount(root, COMPANY_UUID, "target-a", { status: "deleted" }), "BAD_REQUEST", 400, "Invalid account input");
  });

  it("normalizes identifiers before mutating", async () => {
    await expectError(
      updateAdminAccount(root, COMPANY_UUID, "target-a", { email: "not-an-email" }),
      "BAD_REQUEST", 400, "Valid email is required",
    );
  });
});

describe("removeAdminAccount", () => {
  it("tombstones the account, releases identifiers and publishes", async () => {
    const result = await removeAdminAccount(root, COMPANY_UUID, "target-a");
    const updateCall = fixture.tx.user.update.mock.calls[0][0];
    expect(updateCall.data).toEqual(expect.objectContaining({
      status: "deleted", username: null, localEmail: null, passwordHash: null, workspaceAdmin: false,
    }));
    expect(updateCall.data.deletedAt).toBeInstanceOf(Date);
    expect(updateCall.data.sessionVersion).toEqual({ increment: 1 });
    expect(fixture.tx.userCredentialToken.deleteMany).toHaveBeenCalledTimes(1);
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "admin_account_removed" }),
    }));
    expect(result.user.status).toBe("deleted");
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });

  it("namespaces the IdP subject into the tombstone so re-provisioning is not shadowed (B1b regression)", async () => {
    // B1 regression: a tombstoned row keeps its email for history but its real
    // oidcSub must be moved into a tombstone namespace, otherwise the subject
    // lookup in findOrCreateUserByOidc (no deletedAt filter) would find the
    // tombstone first and reject every future login with a permanent 401.
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({
      authType: "oidc", oidcSub: "real-idp-sub-42", localCredentialEnabled: false,
      passwordHash: null, username: null, localEmail: null, email: "carol@example.com",
    }));
    const result = await removeAdminAccount(root, COMPANY_UUID, "target-a");
    const updateCall = fixture.tx.user.update.mock.calls[0][0];
    expect(updateCall.data).toEqual(expect.objectContaining({
      status: "deleted",
      oidcSub: "tombstone_target-a:real-idp-sub-42",
    }));
    // uuid/email are deliberately untouched: they stay for history.
    expect(updateCall.data).not.toHaveProperty("email");
    expect(updateCall.data).not.toHaveProperty("uuid");
    expect(result.user.status).toBe("deleted");
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });

  it("protects the last effective Workspace Admin from removal", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ workspaceAdmin: true, passwordHash: hashedKnown }));
    fixture.tx.user.count.mockResolvedValue(0);
    await expectError(removeAdminAccount(root, COMPANY_UUID, "target-a"), "CONFLICT", 409, "Cannot remove the last effective Workspace Admin");
  });

  it("404s when the target account does not exist", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(null);
    await expectError(removeAdminAccount(root, COMPANY_UUID, "ghost"), "NOT_FOUND", 404, "Account not found");
  });
});

describe("issueAdminAccountCredential", () => {
  it("rejects unknown purposes with strict validation", async () => {
    await expectError(issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "delete" }), "BAD_REQUEST", 400, "Invalid account input");
    await expectError(issueAdminAccountCredential(root, COMPANY_UUID, "target-a", {}), "BAD_REQUEST", 400, "Invalid account input");
  });

  it("rejects OIDC-only accounts for invite/reset until a first credential is issued", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({
      authType: "oidc", oidcSub: "preprovision_x", localCredentialEnabled: false, passwordHash: null,
    }));
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "reset" }),
      "BAD_REQUEST", 400, "This account does not hold a Chorus credential",
    );
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "invite" }),
      "BAD_REQUEST", 400, "This account does not hold a Chorus credential",
    );
  });

  it("requires local auth mode enabled", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ uuid: COMPANY_UUID, localAuthEnabled: false, oidcEnabled: true });
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "reset" }),
      "FORBIDDEN", 403, "Workspace local authentication is disabled",
    );
  });

  // --- BLOCKER-3: first-credential path to a mixed account ----------------------

  it("issues the first local credential for an active OIDC account (BLOCKER-3)", async () => {
    // Conversion-shaped row: a genuine OIDC-only account with no username or
    // localEmail yet. The first mockResolvedValue call finds the target; the
    // second null answers the BLOCKER-1 identifier-conflict scan.
    fixture.tx.user.findFirst
      .mockResolvedValueOnce(makeLocalUser({
        authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: false, passwordHash: null,
        username: null, localEmail: null,
      }))
      .mockResolvedValueOnce(null);
    const result = await issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" });
    // BLOCKER-1: issuance binds the tenant-local identifier so local login and
    // identify can discover the converted row, and flips the credential flag
    // within the locked transaction; the session generation bumps so
    // pre-existing OIDC sessions cannot reuse stale tokens.
    expect(fixture.tx.user.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { uuid: "target-a" },
      data: expect.objectContaining({ localCredentialEnabled: true, localEmail: "alice@example.com", sessionVersion: { increment: 1 } }),
    }));
    expect(result.credentialLink?.url).toMatch(/^\/login\/local\/accept\?token=[A-Za-z0-9_-]{43}$/);
    expect(result.credentialLink?.purpose).toBe("invite");
    expect(result.user.localCredentialEnabled).toBe(true);
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ companyUuid: COMPANY_UUID, actorUuid: root.email, targetUuid: "target-a", action: "admin_first_credential_issued" }),
    }));
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });

  it("accepts preprovisioned placeholders as first-credential targets", async () => {
    fixture.tx.user.findFirst
      .mockResolvedValueOnce(makeLocalUser({
        authType: "oidc", oidcSub: "preprovision_1234", localCredentialEnabled: false, passwordHash: null,
        username: null, localEmail: null,
      }))
      .mockResolvedValueOnce(null);
    const result = await issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" });
    expect(result.credentialLink?.purpose).toBe("invite");
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "admin_first_credential_issued" }),
    }));
  });

  it.each(["local_subject", "default_alice@example.com", ""])(
    "rejects first-credential for an ineligible subject (%j): pure-local and default-auth rows are excluded",
    async (oidcSub) => {
      fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({
        authType: "oidc", oidcSub, localCredentialEnabled: false, passwordHash: null,
      }));
      await expectError(
        issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" }),
        "BAD_REQUEST", 400, "First local credential requires an active OIDC account",
      );
      expect(fixture.tx.user.update).not.toHaveBeenCalled();
    },
  );

  it("rejects first-credential for non-active accounts", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({
      authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: false, passwordHash: null, status: "disabled",
    }));
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" }),
      "BAD_REQUEST", 400, "First local credential requires an active OIDC account",
    );
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
  });

  it("rejects first-credential when the account already holds a Chorus credential", async () => {
    // Default fixture target: active local account that already has a password.
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" }),
      "BAD_REQUEST", 400, "This account already holds a Chorus credential",
    );
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
  });

  // B1-R1: converted-but-not-yet-accepted rows must be re-issuable (lost/expired link).
  // B1-R1: hàng đã chuyển đổi nhưng chưa chấp nhận phải phát lại được (liên kết mất/hết hạn).
  it("re-issues the credential link for a converted but not-yet-accepted account (B1-R1)", async () => {
    // Converted row: credential flag set, identifier already bound, no password accepted yet.
    // Hàng đã chuyển đổi: đã bật credential, đã gắn định danh, chưa chấp nhận mật khẩu.
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({
      authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: true,
      passwordHash: null, username: null, localEmail: "alice@example.com",
    }));
    const result = await issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" });
    // No identifier conflict scan on the re-issue path: only the target lookup ran.
    // Nhánh phát lại không quét trùng định danh: chỉ có một lần findFirst (tra mục tiêu).
    expect(fixture.tx.user.findFirst).toHaveBeenCalledTimes(1);
    // Session generation bumps (revoking stale/expired links) without re-binding localEmail.
    // Tăng thế hệ phiên (thu hồi liên kết cũ/hết hạn) mà không gắn lại localEmail.
    expect(fixture.tx.user.update).toHaveBeenCalledWith({
      where: { uuid: "target-a" },
      data: { sessionVersion: { increment: 1 } },
    });
    expect(result.credentialLink?.url).toMatch(/^\/login\/local\/accept\?token=[A-Za-z0-9_-]{43}$/);
    expect(result.credentialLink?.purpose).toBe("invite");
    expect(result.user.localCredentialEnabled).toBe(true);
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ companyUuid: COMPANY_UUID, actorUuid: root.email, targetUuid: "target-a", action: "admin_first_credential_issued" }),
    }));
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });

  it("keeps rejecting first-credential once a password has been accepted (B1-R1)", async () => {
    // Converted row WITH an accepted password: re-issue must not bypass reset.
    // Hàng đã chuyển đổi nhưng ĐÃ chấp nhận mật khẩu: phát lại không được thay thế reset.
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({
      authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: true,
      passwordHash: "accepted-secret-hash", username: null, localEmail: "alice@example.com",
    }));
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" }),
      "BAD_REQUEST", 400, "This account already holds a Chorus credential",
    );
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
  });

  it("requires workspace local auth before first-credential issuance", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ uuid: COMPANY_UUID, localAuthEnabled: false, oidcEnabled: true });
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({
      authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: false, passwordHash: null,
    }));
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" }),
      "FORBIDDEN", 403, "Workspace local authentication is disabled",
    );
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
  });

  it("scopes first-credential lookups to the target company (tenant isolation)", async () => {
    fixture.tx.user.findFirst
      .mockResolvedValueOnce(makeLocalUser({
        authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: false, passwordHash: null,
        username: null, localEmail: null,
      }))
      .mockResolvedValueOnce(null);
    await issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" });
    expect(fixture.tx.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyUuid: COMPANY_UUID, uuid: "target-a" }),
    }));
    // The BLOCKER-1 identifier-conflict scan must stay tenant-scoped too.
    expect(fixture.tx.user.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ companyUuid: COMPANY_UUID, deletedAt: null }),
    }));
  });

  // --- BLOCKER-1: tenant-bound local identifier at issuance ---------------------

  it("binds a normalized tenant localEmail for the converted row (BLOCKER-1)", async () => {
    // Mixed-case email proves normalization; the conflict scan answers null.
    fixture.tx.user.findFirst
      .mockResolvedValueOnce(makeLocalUser({
        authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: false, passwordHash: null,
        email: " Alice@Example.COM ", username: null, localEmail: null,
      }))
      .mockResolvedValueOnce(null);
    const result = await issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" });
    expect(fixture.tx.user.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ localEmail: "alice@example.com" }),
    }));
    expect(result.user.email).toBe("alice@example.com");
  });

  it("conflicts (409) when another live workspace row already carries the identifier (BLOCKER-1)", async () => {
    fixture.tx.user.findFirst
      .mockResolvedValueOnce(makeLocalUser({
        authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: false, passwordHash: null,
        username: null, localEmail: null,
      }))
      .mockResolvedValueOnce({ uuid: "existing-local-row" });
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" }),
      "CONFLICT", 409, "An account with this email already exists in this workspace",
    );
    expect(fixture.tx.user.update).not.toHaveBeenCalled();
    expect(fixture.tx.localUserAudit.create).not.toHaveBeenCalled();
  });

  it("rejects first-credential with 400 when the OIDC email is missing or invalid (BLOCKER-1)", async () => {
    for (const email of [null, "not-an-email"]) {
      fixture.tx.user.findFirst.mockResolvedValueOnce(makeLocalUser({
        authType: "oidc", oidcSub: "idp|real-subject", localCredentialEnabled: false, passwordHash: null,
        email, username: null, localEmail: null,
      }));
      await expectError(
        issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "first-credential" }),
        "BAD_REQUEST", 400, email === null ? "Email is required" : "Valid email is required",
      );
      expect(fixture.tx.user.update).not.toHaveBeenCalled();
    }
  });

  it("rejects invite for non-invited users and reset for users without a password", async () => {
    // Default fixture target is active with a password: invite is wrong.
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "invite" }),
      "BAD_REQUEST", 400, "Invitation requires an invited user; reset requires an active user",
    );
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ status: "active", passwordHash: null }));
    await expectError(
      issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "reset" }),
      "BAD_REQUEST", 400, "Invitation requires an invited user; reset requires an active user",
    );
  });

  it("issues a reset link for an active user with a password", async () => {
    const result = await issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "reset" });
    expect(result.credentialLink?.url).toMatch(/^\/login\/local\/accept\?token=[A-Za-z0-9_-]{43}$/);
    expect(result.credentialLink?.purpose).toBe("reset");
    expect(fixture.tx.userCredentialToken.create).toHaveBeenCalledTimes(1);
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "admin_reset_issued" }),
    }));
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });

  it("issues an invite link for an invited user", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ status: "invited", passwordHash: null }));
    const result = await issueAdminAccountCredential(root, COMPANY_UUID, "target-a", { purpose: "invite" });
    expect(result.credentialLink?.purpose).toBe("invite");
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "admin_invite_issued" }),
    }));
  });
});

describe("forceAdminPasswordChange", () => {
  it("conflicts for users without an active local password", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ status: "disabled" }));
    await expectError(
      forceAdminPasswordChange(root, COMPANY_UUID, "target-a"),
      "CONFLICT", 409, "Forced password rotation requires an active user with a Chorus password",
    );
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ status: "active", passwordHash: null }));
    await expectError(
      forceAdminPasswordChange(root, COMPANY_UUID, "target-a"),
      "CONFLICT", 409, "Forced password rotation requires an active user with a Chorus password",
    );
  });

  it("requires local auth mode enabled before eligibility", async () => {
    fixture.tx.company.findUnique.mockResolvedValue({ uuid: COMPANY_UUID, localAuthEnabled: false, oidcEnabled: true });
    await expectError(
      forceAdminPasswordChange(root, COMPANY_UUID, "target-a"),
      "FORBIDDEN", 403, "Workspace local authentication is disabled",
    );
  });

  it("flags forced rotation, revokes links, audits and publishes", async () => {
    const result = await forceAdminPasswordChange(root, COMPANY_UUID, "target-a");
    const updateCall = fixture.tx.user.update.mock.calls[0][0];
    expect(updateCall.data.passwordChangeRequiredAt).toBeInstanceOf(Date);
    expect(updateCall.data.sessionVersion).toEqual({ increment: 1 });
    expect(fixture.tx.userCredentialToken.deleteMany).toHaveBeenCalledTimes(1);
    expect(result.user.passwordChangeRequired).toBe(true);
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: "admin_forced_password_change" }),
    }));
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });
});

describe("changeOwnPassword", () => {
  it("conflicts when the account holds no Chorus password", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ passwordHash: null }));
    await expectError(
      changeOwnPassword(userAuth, { currentPassword: password, newPassword: "an-new-valid-password-456" }),
      "CONFLICT", 409, "No Chorus password is set for this account",
    );
  });

  it("conflicts when the account row is missing", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(null);
    await expectError(
      changeOwnPassword(userAuth, { currentPassword: password, newPassword: "an-new-valid-password-456" }),
      "CONFLICT", 409, "No Chorus password is set for this account",
    );
  });

  it("rejects an incorrect current password", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ passwordHash: hashedOther }));
    await expectError(
      changeOwnPassword(userAuth, { currentPassword: password, newPassword: "an-new-valid-password-456" }),
      "BAD_REQUEST", 400, "Current password is incorrect",
    );
  });

  it("rejects a non-string or too-short new password", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ passwordHash: hashedKnown }));
    await expectError(
      changeOwnPassword(userAuth, { currentPassword: password, newPassword: 123 }),
      "BAD_REQUEST", 400, "New password is required",
    );
    await expectError(
      changeOwnPassword(userAuth, { currentPassword: password, newPassword: "short" }),
      "BAD_REQUEST", 400, "Password must contain at least 8 characters and at most 72 UTF-8 bytes",
    );
  });

  it("rejects malformed request bodies", async () => {
    await expectError(changeOwnPassword(userAuth, {}), "BAD_REQUEST", 400, "Invalid account input");
    await expectError(changeOwnPassword(userAuth, { currentPassword: "", newPassword: password }), "BAD_REQUEST", 400, "Invalid account input");
    await expectError(changeOwnPassword(userAuth, { currentPassword: password, newPassword: password, extra: 1 }), "BAD_REQUEST", 400, "Invalid account input");
  });

  it("changes the password, clears forced state, revokes sessions and publishes", async () => {
    fixture.tx.user.findFirst.mockResolvedValue(makeLocalUser({ passwordHash: hashedKnown }));
    const result = await changeOwnPassword(userAuth, { currentPassword: password, newPassword: "an-new-valid-password-456" });
    expect(result).toEqual({ changed: true });
    const updateCall = fixture.tx.user.update.mock.calls[0][0];
    expect(updateCall.data.passwordHash).not.toBe(hashedKnown);
    expect(updateCall.data.passwordChangeRequiredAt).toBeNull();
    expect(updateCall.data.sessionVersion).toEqual({ increment: 1 });
    expect(fixture.tx.userCredentialToken.deleteMany).toHaveBeenCalledTimes(1);
    expect(fixture.tx.localUserAudit.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ companyUuid: COMPANY_UUID, actorType: "user", actorUuid: "target-a", targetUuid: "target-a", action: "self_password_changed" }),
    }));
    expect(mocks.publishAccess).toHaveBeenCalledWith({ companyUuid: COMPANY_UUID, userUuid: "target-a" });
  });
});

describe("getOwnSecurityState", () => {
  const selectedRow = {
    localEmail: "alice@example.com", email: "legacy@example.com", authType: "local",
    localCredentialEnabled: true, passwordChangeRequiredAt: null, workspaceAdmin: true,
    company: { localAuthEnabled: true, oidcEnabled: false },
  };

  it("returns the security posture for a local account", async () => {
    mocks.db.user.findFirst.mockResolvedValue(selectedRow);
    // workspaceAdmin reflects the session claim (auth.workspaceAdmin), not the row.
    const state = await getOwnSecurityState({ ...userAuth, workspaceAdmin: true });
    expect(state).toEqual({
      email: "alice@example.com", authType: "local",
      localAuthEnabled: true, oidcEnabled: false,
      localCredentialEnabled: true, passwordChangeRequired: false,
      sessionScope: "full", workspaceAdmin: true,
    });
  });

  it("reflects OIDC accounts and restricted password_change sessions", async () => {
    mocks.db.user.findFirst.mockResolvedValue({
      ...selectedRow, authType: "oidc", localCredentialEnabled: false,
      passwordChangeRequiredAt: new Date(), localEmail: null,
      company: { localAuthEnabled: false, oidcEnabled: true },
    });
    const state = await getOwnSecurityState({ ...userAuth, sessionScope: "password_change", workspaceAdmin: undefined });
    expect(state.authType).toBe("oidc");
    expect(state.email).toBe("legacy@example.com");
    expect(state.localCredentialEnabled).toBe(false);
    expect(state.passwordChangeRequired).toBe(true);
    expect(state.sessionScope).toBe("password_change");
    expect(state.workspaceAdmin).toBe(false);
  });

  it("falls back to an empty email when neither address exists", async () => {
    mocks.db.user.findFirst.mockResolvedValue({ ...selectedRow, localEmail: null, email: null });
    const state = await getOwnSecurityState(userAuth);
    expect(state.email).toBe("");
  });

  it("404s when the account row is missing", async () => {
    mocks.db.user.findFirst.mockResolvedValue(null);
    await expectError(getOwnSecurityState(userAuth), "NOT_FOUND", 404, "Account not found");
  });
});