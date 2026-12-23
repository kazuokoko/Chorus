import bcrypt from "bcryptjs";
import { describe, expect, it, vi } from "vitest";
import {
  CREDENTIAL_LINK_TTL_MS,
  LOCAL_PASSWORD_WORK_FACTOR,
  generateCredentialToken,
  generateLocalSyntheticOidcSub,
  guardLastEffectiveAdmin,
  hasLocalCredential,
  hashCredentialToken,
  hashLocalPassword,
  incrementUserSessionVersion,
  isSyntheticOidcSub,
  issueCredentialToken,
  normalizeLocalEmail,
  normalizeLocalIdentifier,
  normalizeLocalUsername,
  revokeUserCredentialTokens,
  validateLocalPassword,
  writeCredentialAudit,
} from "@/services/credential-primitives";
import { makeLocalUser } from "./local-user.fixture";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

describe("identifier normalization", () => {
  it("trims and lowercases identifiers", () => {
    expect(normalizeLocalIdentifier("  Alice@Example.COM  ")).toBe("alice@example.com");
  });
  it("accepts valid usernames and rejects invalid ones", () => {
    expect(normalizeLocalUsername(" Alice_1 ")).toBe("alice_1");
    for (const bad of ["", "ab", "a@b.com", "A".repeat(65), "-lead", undefined, 42]) {
      expect(() => normalizeLocalUsername(bad)).toThrowError(expect.objectContaining({ status: 400 }));
    }
  });
  it("accepts valid emails and rejects invalid ones", () => {
    expect(normalizeLocalEmail(" Alice@Example.com ")).toBe("alice@example.com");
    for (const bad of ["", "not-an-email", "a@b".repeat(200), undefined, null]) {
      expect(() => normalizeLocalEmail(bad)).toThrowError(expect.objectContaining({ status: 400 }));
    }
  });
});

describe("password policy", () => {
  it("enforces minimum 8 Unicode characters and maximum 72 UTF-8 bytes", () => {
    expect(() => validateLocalPassword("1234567")).toThrowError(expect.objectContaining({ status: 400 }));
    expect(() => validateLocalPassword("12345678")).not.toThrow();
    expect(() => validateLocalPassword("é".repeat(8))).not.toThrow();
    expect(() => validateLocalPassword("x".repeat(73))).toThrowError(expect.objectContaining({ status: 400 }));
    expect(() => validateLocalPassword("é".repeat(18) + "x".repeat(1))).not.toThrow();
    expect(() => validateLocalPassword(undefined)).toThrowError(expect.objectContaining({ status: 400 }));
  });
  it("hashes with bcrypt work factor 12 and never returns the plaintext", async () => {
    const password = "a-valid-password-123";
    const hash = await hashLocalPassword(password);
    expect(bcrypt.getRounds(hash)).toBe(LOCAL_PASSWORD_WORK_FACTOR);
    expect(hash).not.toContain(password);
    expect(await bcrypt.compare(password, hash)).toBe(true);
  });
});

describe("credential tokens", () => {
  it("generates opaque urlsafe tokens and hashes them with SHA-256", () => {
    const token = generateCredentialToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashCredentialToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashCredentialToken(token)).not.toContain(token);
  });

  function makeTx() {
    return {
      userCredentialToken: {
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockResolvedValue({}),
      },
      user: {
        count: vi.fn().mockResolvedValue(1),
        update: vi.fn().mockImplementation(async ({ data }) => ({ ...makeLocalUser(), ...data })),
      },
      localUserAudit: { create: vi.fn().mockResolvedValue({}) },
    };
  }

  it("issues a single-use bound link after revoking outstanding tokens, exposing only a relative path", async () => {
    const tx = makeTx();
    const user = makeLocalUser({ sessionVersion: 7 });
    const link = await issueCredentialToken(tx as never, user, "invite");
    expect(tx.userCredentialToken.deleteMany).toHaveBeenCalledWith({ where: { companyUuid: user.companyUuid, userUuid: user.uuid } });
    expect(tx.userCredentialToken.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(tx.userCredentialToken.create.mock.invocationCallOrder[0]);
    const createData = tx.userCredentialToken.create.mock.calls[0][0].data;
    expect(createData.purpose).toBe("invite");
    expect(createData.sessionVersion).toBe(7);
    expect(createData.expiresAt.getTime() - Date.now()).toBeGreaterThan(CREDENTIAL_LINK_TTL_MS - 60_000);
    expect(createData.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(CREDENTIAL_LINK_TTL_MS);
    // Only the hash is persisted; the raw token appears only in the returned relative path.
    expect(link.url.startsWith("/login/local/accept?token=")).toBe(true);
    expect(link.url).not.toMatch(/^https?:/);
    const rawToken = new URL(link.url, "https://browser.example").searchParams.get("token")!;
    expect(createData.tokenHash).toBe(hashCredentialToken(rawToken));
    expect(createData.tokenHash).not.toBe(rawToken);
    expect(JSON.stringify({ ...createData, tokenHash: undefined })).not.toContain(rawToken);
    expect(link.purpose).toBe("invite");
  });

  it("increments the session generation and revokes tokens", async () => {
    const tx = makeTx();
    await incrementUserSessionVersion(tx as never, "user-1");
    expect(tx.user.update).toHaveBeenCalledWith({ where: { uuid: "user-1" }, data: { sessionVersion: { increment: 1 } } });
    await revokeUserCredentialTokens(tx as never, "tenant-a", "user-1");
    expect(tx.userCredentialToken.deleteMany).toHaveBeenCalledWith({ where: { companyUuid: "tenant-a", userUuid: "user-1" } });
  });
});

describe("credential-free audit", () => {
  it("writes actor/target identity and action only", async () => {
    const create = vi.fn().mockResolvedValue({});
    const tx = { localUserAudit: { create } };
    await writeCredentialAudit(tx as never, "tenant-a", "super_admin", "root@example.com", "user-1", "local_user_created");
    const data = create.mock.calls[0][0].data;
    expect(data).toEqual({ companyUuid: "tenant-a", actorType: "super_admin", actorUuid: "root@example.com", targetUuid: "user-1", action: "local_user_created" });
    expect(Object.keys(data)).toHaveLength(5);
  });
});

describe("last-effective-admin guard", () => {
  function txWithOtherAdmins(count: number) {
    return { user: { count: vi.fn().mockResolvedValue(count) } };
  }
  it("allows mutations that do not remove the last effective admin", async () => {
    const tx = txWithOtherAdmins(0);
    const user = makeLocalUser({ workspaceAdmin: true });
    await guardLastEffectiveAdmin(tx as never, user, { workspaceAdmin: true, status: "active" });
    expect(tx.user.count).not.toHaveBeenCalled();
  });
  it("rejects removing the last effective admin and allows it when another admin exists", async () => {
    const user = makeLocalUser({ workspaceAdmin: true });
    await expect(guardLastEffectiveAdmin(txWithOtherAdmins(0) as never, user, { workspaceAdmin: false, status: "active" }))
      .rejects.toMatchObject({ status: 409 });
    await expect(guardLastEffectiveAdmin(txWithOtherAdmins(1) as never, user, { workspaceAdmin: false, status: "active" }))
      .resolves.toBeUndefined();
  });
  it("protects invited admins from losing admin or invited status", async () => {
    const user = makeLocalUser({ workspaceAdmin: true, status: "invited", passwordHash: null });
    await expect(guardLastEffectiveAdmin(txWithOtherAdmins(0) as never, user, { workspaceAdmin: false, status: "invited" }))
      .rejects.toMatchObject({ status: 409 });
    await expect(guardLastEffectiveAdmin(txWithOtherAdmins(0) as never, user, { workspaceAdmin: true, status: "invited" }))
      .resolves.toBeUndefined();
  });
});

describe("mixed-credential helpers", () => {
  it("reads both old authType semantics and the new explicit flag defensively", () => {
    expect(hasLocalCredential({ authType: "local", localCredentialEnabled: false })).toBe(true);
    expect(hasLocalCredential({ authType: "oidc", localCredentialEnabled: true })).toBe(true);
    expect(hasLocalCredential({ authType: "oidc", localCredentialEnabled: false })).toBe(false);
  });
  it("recognizes synthetic OIDC subjects", () => {
    expect(isSyntheticOidcSub(generateLocalSyntheticOidcSub())).toBe(true);
    expect(isSyntheticOidcSub("preprovision_abc")).toBe(true);
    expect(isSyntheticOidcSub("real-idp-subject")).toBe(false);
    expect(generateLocalSyntheticOidcSub()).toMatch(/^local_[0-9a-f-]{36}$/);
  });
});
