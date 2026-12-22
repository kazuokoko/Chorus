// Superadmin human-account administration route tests (task 6d624008).
//
// Route-level coverage: Superadmin-only gating (401 for everyone else),
// envelope shape, pagination/filter query passthrough, header policy
// (no-store everywhere; no-referrer on credential-issuing mutations) and
// ApiError passthrough. The service layer itself is covered by
// src/services/__tests__/admin-account.service.test.ts, so the service
// module is mocked here and the real api-handler/api-response modules are
// used to exercise envelope + error mapping end-to-end.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api-handler";
import type { SuperAdminAuthContext } from "@/types/auth";

const mocks = vi.hoisted(() => ({
  superAdmin: vi.fn(),
  session: vi.fn(),
  listAdminAccounts: vi.fn(),
  createAdminAccount: vi.fn(),
  updateAdminAccount: vi.fn(),
  removeAdminAccount: vi.fn(),
  issueAdminAccountCredential: vi.fn(),
  forceAdminPasswordChange: vi.fn(),
  publicAdminAccount: vi.fn(),
  userFindFirst: vi.fn(),
}));

vi.mock("@/lib/super-admin", () => ({
  getSuperAdminFromRequest: mocks.superAdmin,
}));
vi.mock("@/services/admin-account.service", () => ({
  listAdminAccounts: (...args: unknown[]) => mocks.listAdminAccounts(...args),
  createAdminAccount: (...args: unknown[]) => mocks.createAdminAccount(...args),
  updateAdminAccount: (...args: unknown[]) => mocks.updateAdminAccount(...args),
  removeAdminAccount: (...args: unknown[]) => mocks.removeAdminAccount(...args),
  issueAdminAccountCredential: (...args: unknown[]) =>
    mocks.issueAdminAccountCredential(...args),
  forceAdminPasswordChange: (...args: unknown[]) =>
    mocks.forceAdminPasswordChange(...args),
  publicAdminAccount: (...args: unknown[]) => mocks.publicAdminAccount(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { user: { findFirst: mocks.userFindFirst } },
}));
vi.mock("@/lib/user-session", () => ({
  getUserSessionFromRequest: mocks.session,
}));
vi.mock("@/lib/oidc-auth", () => ({
  isOidcToken: () => false,
  verifyOidcAccessToken: vi.fn(),
}));

import {
  GET as GETList,
  POST as POSTCreate,
} from "@/app/api/admin/companies/[uuid]/accounts/users/route";
import {
  DELETE as DELETEUser,
  GET as GETUser,
  PATCH as PATCHUser,
} from "@/app/api/admin/companies/[uuid]/accounts/users/[userUuid]/route";
import { POST as POSTCredential } from "@/app/api/admin/companies/[uuid]/accounts/users/[userUuid]/credentials/route";
import { POST as POSTForce } from "@/app/api/admin/companies/[uuid]/accounts/users/[userUuid]/force-password-change/route";

const root = { type: "super_admin", email: "root@example.com" } satisfies SuperAdminAuthContext;

const listContext = { params: Promise.resolve({ uuid: "tenant-a" }) };
const userContext = {
  params: Promise.resolve({ uuid: "tenant-a", userUuid: "user-a" }),
};

function jsonRequest(path: string, body?: unknown): NextRequest {
  return new NextRequest(`https://example.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.superAdmin.mockResolvedValue(root);
});

describe("Superadmin gating (AC 039a696e)", () => {
  // Each entry captures its own route context so the invoke closures stay
  // type-safe against the ApiHandler signatures (request + { params }).
  const routes: Array<[string, () => Promise<Response>]> = [
    ["GET list", () => GETList(new NextRequest("https://example.test/api/admin/companies/tenant-a/accounts/users"), listContext)],
    ["POST create", () => POSTCreate(jsonRequest("/api/admin/companies/tenant-a/accounts/users", {}), listContext)],
    ["GET user", () => GETUser(new NextRequest("https://example.test/api/admin/companies/tenant-a/accounts/users/user-a"), userContext)],
    ["PATCH user", () => PATCHUser(jsonRequest("/api/admin/companies/tenant-a/accounts/users/user-a", {}), userContext)],
    ["DELETE user", () => DELETEUser(new NextRequest("https://example.test/api/admin/companies/tenant-a/accounts/users/user-a", { method: "DELETE" }), userContext)],
    ["POST credentials", () => POSTCredential(jsonRequest("/api/admin/companies/tenant-a/accounts/users/user-a/credentials", { purpose: "reset" }), userContext)],
    ["POST force-password-change", () => POSTForce(new NextRequest("https://example.test/api/admin/companies/tenant-a/accounts/users/user-a/force-password-change", { method: "POST" }), userContext)],
  ];

  it.each(routes)("%s rejects unauthenticated callers with 401", async (_name, invoke) => {
    mocks.superAdmin.mockResolvedValue(null);
    const response = await invoke();
    expect(response.status).toBe(401);
    // The auth guard short-circuits before the route's header policy runs, so
    // 401 envelopes are asserted without Cache-Control (same convention as the
    // auth-mode route tests); success paths below carry no-store.
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "UNAUTHORIZED", message: "Super Admin authentication required" },
    });
    expect(mocks.listAdminAccounts).not.toHaveBeenCalled();
    expect(mocks.createAdminAccount).not.toHaveBeenCalled();
    expect(mocks.updateAdminAccount).not.toHaveBeenCalled();
    expect(mocks.removeAdminAccount).not.toHaveBeenCalled();
    expect(mocks.issueAdminAccountCredential).not.toHaveBeenCalled();
    expect(mocks.forceAdminPasswordChange).not.toHaveBeenCalled();
    expect(mocks.userFindFirst).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/companies/[uuid]/accounts/users", () => {
  it("returns the paginated envelope with no-store and query passthrough", async () => {
    const users = [{ uuid: "user-a", kind: "local" }];
    mocks.listAdminAccounts.mockResolvedValue({ users, total: 42 });

    const response = await GETList(
      new NextRequest(
        "https://example.test/api/admin/companies/tenant-a/accounts/users?page=2&pageSize=10&kind=local&status=active",
      ),
      listContext,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.listAdminAccounts).toHaveBeenCalledWith(root, "tenant-a", 2, 10, {
      kind: "local",
      status: "active",
    });
    await expect(response.json()).resolves.toEqual({
      success: true,
      data: users,
      meta: { page: 2, pageSize: 10, total: 42 },
    });
  });

  it("defaults page/pageSize to 1/20 and passes no filters when absent", async () => {
    mocks.listAdminAccounts.mockResolvedValue({ users: [], total: 0 });
    const response = await GETList(
      new NextRequest("https://example.test/api/admin/companies/tenant-a/accounts/users"),
      listContext,
    );
    expect(mocks.listAdminAccounts).toHaveBeenCalledWith(root, "tenant-a", 1, 20, {});
    expect(response.status).toBe(200);
  });
});

describe("POST /api/admin/companies/[uuid]/accounts/users", () => {
  it("creates with body passthrough and no-store + no-referrer", async () => {
    const body = { authType: "local", username: "bob", email: "bob@example.com" };
    const result = {
      user: { uuid: "user-b", kind: "local" },
      credentialLink: { url: "/login/local/accept?token=x", expiresAt: "2026-12-22T00:00:00.000Z", purpose: "invite" },
    };
    mocks.createAdminAccount.mockResolvedValue(result);

    const response = await POSTCreate(jsonRequest("/api/admin/companies/tenant-a/accounts/users", body), listContext);

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(mocks.createAdminAccount).toHaveBeenCalledWith(root, "tenant-a", body);
    await expect(response.json()).resolves.toEqual({ success: true, data: result });
  });

  it("propagates service ApiErrors with their status (tenant/auth-mode gates)", async () => {
    mocks.createAdminAccount.mockRejectedValue(
      new ApiError("FORBIDDEN", "Workspace local authentication is disabled", 403),
    );
    const response = await POSTCreate(
      jsonRequest("/api/admin/companies/tenant-a/accounts/users", { authType: "local" }),
      listContext,
    );
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "FORBIDDEN", message: "Workspace local authentication is disabled" },
    });
  });
});

describe("GET/PATCH/DELETE /api/admin/companies/[uuid]/accounts/users/[userUuid]", () => {
  it("GET returns the redacted DTO via publicAdminAccount with no-store", async () => {
    const dto = { uuid: "user-a", kind: "local" };
    mocks.userFindFirst.mockResolvedValue({ uuid: "user-a", companyUuid: "tenant-a" });
    mocks.publicAdminAccount.mockReturnValue(dto);

    const response = await GETUser(
      new NextRequest("https://example.test/api/admin/companies/tenant-a/accounts/users/user-a"),
      userContext,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.userFindFirst).toHaveBeenCalledWith({
      where: { companyUuid: "tenant-a", uuid: "user-a", deletedAt: null, status: { not: "deleted" } },
    });
    expect(mocks.publicAdminAccount).toHaveBeenCalledWith({ uuid: "user-a", companyUuid: "tenant-a" });
    await expect(response.json()).resolves.toEqual({ success: true, data: dto });
  });

  it("GET 404s when the account is missing or belongs to another company", async () => {
    mocks.userFindFirst.mockResolvedValue(null);
    const response = await GETUser(
      new NextRequest("https://example.test/api/admin/companies/tenant-a/accounts/users/user-a"),
      userContext,
    );
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "NOT_FOUND", message: "Account not found" },
    });
  });

  it("PATCH passes through and carries no-store + no-referrer", async () => {
    const body = { workspaceAdmin: true };
    const result = { user: { uuid: "user-a", kind: "local" } };
    mocks.updateAdminAccount.mockResolvedValue(result);

    const response = await PATCHUser(
      jsonRequest("/api/admin/companies/tenant-a/accounts/users/user-a", body),
      userContext,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(mocks.updateAdminAccount).toHaveBeenCalledWith(root, "tenant-a", "user-a", body);
  });

  it("DELETE tombstones via removeAdminAccount with no-store + no-referrer", async () => {
    mocks.removeAdminAccount.mockResolvedValue({ success: true });
    const response = await DELETEUser(
      new NextRequest("https://example.test/api/admin/companies/tenant-a/accounts/users/user-a", { method: "DELETE" }),
      userContext,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(mocks.removeAdminAccount).toHaveBeenCalledWith(root, "tenant-a", "user-a");
  });

  it("PATCH propagates last-effective-admin conflicts as 409", async () => {
    mocks.updateAdminAccount.mockRejectedValue(
      new ApiError("CONFLICT", "Cannot remove the last effective Workspace Admin", 409),
    );
    const response = await PATCHUser(
      jsonRequest("/api/admin/companies/tenant-a/accounts/users/user-a", { workspaceAdmin: false }),
      userContext,
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "CONFLICT", message: "Cannot remove the last effective Workspace Admin" },
    });
  });
});

describe("POST /api/admin/companies/[uuid]/accounts/users/[userUuid]/credentials", () => {
  it("issues a credential link with no-store + no-referrer", async () => {
    const body = { purpose: "reset" };
    const result = {
      user: { uuid: "user-a", kind: "local" },
      credentialLink: { url: "/login/local/accept?token=y", expiresAt: "2026-12-22T00:00:00.000Z", purpose: "reset" },
    };
    mocks.issueAdminAccountCredential.mockResolvedValue(result);

    const response = await POSTCredential(
      jsonRequest("/api/admin/companies/tenant-a/accounts/users/user-a/credentials", body),
      userContext,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(mocks.issueAdminAccountCredential).toHaveBeenCalledWith(root, "tenant-a", "user-a", body);
    await expect(response.json()).resolves.toEqual({ success: true, data: result });
  });

  /**
   * B3: route chuyển nguyên vẹn purpose `first-credential` xuống service;
   * service cấp credential local đầu tiên cho tài khoản OIDC đủ điều kiện và
   * trả liên kết purpose `invite`.
   * B3: the route forwards the `first-credential` purpose verbatim to the
   * service; the service issues the first local credential for an eligible
   * OIDC account and returns an `invite`-purpose link.
   */
  it("passes the first-credential purpose through to the service (B3)", async () => {
    const body = { purpose: "first-credential" };
    const result = {
      user: { uuid: "user-a", kind: "oidc", localCredentialEnabled: true },
      credentialLink: {
        url: "/login/local/accept?token=y",
        expiresAt: "2026-12-22T00:00:00.000Z",
        purpose: "invite",
      },
    };
    mocks.issueAdminAccountCredential.mockResolvedValue(result);

    const response = await POSTCredential(
      jsonRequest("/api/admin/companies/tenant-a/accounts/users/user-a/credentials", body),
      userContext,
    );

    expect(response.status).toBe(200);
    expect(mocks.issueAdminAccountCredential).toHaveBeenCalledWith(root, "tenant-a", "user-a", body);
    await expect(response.json()).resolves.toEqual({ success: true, data: result });
  });

  /**
   * B3: khi service từ chối mục tiêu first-credential không đủ điều kiện
   * (ví dụ tài khoản OIDC không active), route truyền nguyên trạng 400.
   * B3: when the service rejects an ineligible first-credential target
   * (e.g. a non-active OIDC account), the route propagates the 400 as-is.
   */
  it("propagates a 400 for an ineligible first-credential target (B3)", async () => {
    mocks.issueAdminAccountCredential.mockRejectedValue(
      new ApiError("BAD_REQUEST", "First local credential requires an active OIDC account", 400),
    );
    const response = await POSTCredential(
      jsonRequest("/api/admin/companies/tenant-a/accounts/users/user-a/credentials", {
        purpose: "first-credential",
      }),
      userContext,
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "BAD_REQUEST", message: "First local credential requires an active OIDC account" },
    });
  });
});

describe("POST /api/admin/companies/[uuid]/accounts/users/[userUuid]/force-password-change", () => {
  it("forces rotation with no-store + no-referrer and publishes via the service", async () => {
    mocks.forceAdminPasswordChange.mockResolvedValue({ user: { uuid: "user-a" } });
    const response = await POSTForce(
      new NextRequest(
        "https://example.test/api/admin/companies/tenant-a/accounts/users/user-a/force-password-change",
        { method: "POST" },
      ),
      userContext,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(mocks.forceAdminPasswordChange).toHaveBeenCalledWith(root, "tenant-a", "user-a");
  });

  it("409s for accounts that cannot hold forced rotation", async () => {
    mocks.forceAdminPasswordChange.mockRejectedValue(
      new ApiError("CONFLICT", "Forced password rotation requires an active user with a Chorus password", 409),
    );
    const response = await POSTForce(
      new NextRequest(
        "https://example.test/api/admin/companies/tenant-a/accounts/users/user-a/force-password-change",
        { method: "POST" },
      ),
      userContext,
    );
    expect(response.status).toBe(409);
  });
});