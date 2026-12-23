// Self-service security routes: POST /api/users/me/password and
// GET /api/users/me/security (task 6d624008).
//
// Route-level coverage: auth gating (including restricted password_change
// sessions for the read path), the Origin trust check on the mutation, JSON
// parse failures, ApiError passthrough and header policy. The service layer
// is covered by src/services/__tests__/admin-account.service.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api-handler";
import type { UserAuthContext } from "@/types/auth";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  changeOwnPassword: vi.fn(),
  getOwnSecurityState: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getPasswordChangeAuthContext: (...args: unknown[]) => mocks.auth(...args),
}));
vi.mock("@/services/admin-account.service", () => ({
  changeOwnPassword: (...args: unknown[]) => mocks.changeOwnPassword(...args),
  getOwnSecurityState: (...args: unknown[]) => mocks.getOwnSecurityState(...args),
}));

import { POST as POSTPassword } from "@/app/api/users/me/password/route";
import { GET as GETSecurity } from "@/app/api/users/me/security/route";

// The wrapped handlers expose the full ApiHandler signature (request +
// { params }); these routes have no dynamic params, so a dummy context is
// passed at every call site.
const dummyContext = { params: Promise.resolve({}) };

const fullSession = {
  type: "user",
  companyUuid: "tenant-a",
  actorUuid: "target-a",
  email: "alice@example.com",
  sessionScope: "full",
} satisfies UserAuthContext;

const restrictedSession = {
  type: "user",
  companyUuid: "tenant-a",
  actorUuid: "target-a",
  email: "alice@example.com",
  sessionScope: "password_change",
  passwordChangeRequired: true,
} satisfies UserAuthContext;

function passwordRequest(init?: { origin?: string; body?: string }): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init?.origin) headers.origin = init.origin;
  return new NextRequest("https://chorus.example.com/api/users/me/password", {
    method: "POST",
    headers,
    body: init?.body ?? JSON.stringify({ currentPassword: "old-secret", newPassword: "a-new-secret-123" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue(fullSession);
});

describe("POST /api/users/me/password", () => {
  it("401s when no user session/OIDC context is available", async () => {
    mocks.auth.mockResolvedValue(null);
    const response = await POSTPassword(passwordRequest({ origin: "https://chorus.example.com" }), dummyContext);
    expect(response.status).toBe(401);
    // Auth gating short-circuits before the route's header policy runs, so the
    // 401 envelope is asserted without Cache-Control (success paths below
    // carry no-store + no-referrer).
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "UNAUTHORIZED", message: "Authentication required" },
    });
    expect(mocks.changeOwnPassword).not.toHaveBeenCalled();
  });

  it("401s for agent API key contexts (never user contexts)", async () => {
    mocks.auth.mockResolvedValue({
      type: "agent", companyUuid: "tenant-a", actorUuid: "agent-a", roles: [],
    });
    const response = await POSTPassword(passwordRequest({ origin: "https://chorus.example.com" }), dummyContext);
    expect(response.status).toBe(401);
    expect(mocks.changeOwnPassword).not.toHaveBeenCalled();
  });

  it("403s when the Origin header is missing", async () => {
    const response = await POSTPassword(passwordRequest({ body: undefined, origin: undefined }), dummyContext);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "FORBIDDEN", message: "A trusted Origin is required" },
    });
    expect(mocks.changeOwnPassword).not.toHaveBeenCalled();
  });

  it("403s for an untrusted Origin", async () => {
    const response = await POSTPassword(passwordRequest({ origin: "https://evil.example" }), dummyContext);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "FORBIDDEN", message: "A trusted Origin is required" },
    });
  });

  it("accepts a trusted Origin matching the request host", async () => {
    mocks.changeOwnPassword.mockResolvedValue({ changed: true });
    const response = await POSTPassword(passwordRequest({ origin: "https://chorus.example.com" }), dummyContext);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(mocks.changeOwnPassword).toHaveBeenCalledWith(fullSession, {
      currentPassword: "old-secret",
      newPassword: "a-new-secret-123",
    });
    await expect(response.json()).resolves.toEqual({ success: true, data: { changed: true } });
  });

  it("accepts an Origin matching NEXTAUTH_URL when configured", async () => {
    const previous = process.env.NEXTAUTH_URL;
    process.env.NEXTAUTH_URL = "https://chorus.internal.example/base/path";
    try {
      mocks.changeOwnPassword.mockResolvedValue({ changed: true });
      const response = await POSTPassword(passwordRequest({ origin: "https://chorus.internal.example" }), dummyContext);
      expect(response.status).toBe(200);
      expect(mocks.changeOwnPassword).toHaveBeenCalledOnce();
    } finally {
      if (previous === undefined) delete process.env.NEXTAUTH_URL;
      else process.env.NEXTAUTH_URL = previous;
    }
  });

  it("400s on malformed JSON", async () => {
    const response = await POSTPassword(passwordRequest({ origin: "https://chorus.example.com", body: "not json" }), dummyContext);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "BAD_REQUEST", message: "Invalid JSON" },
    });
    expect(mocks.changeOwnPassword).not.toHaveBeenCalled();
  });

  it("propagates password policy errors from the service", async () => {
    mocks.changeOwnPassword.mockRejectedValue(
      new ApiError("BAD_REQUEST", "Current password is incorrect", 400),
    );
    const response = await POSTPassword(passwordRequest({ origin: "https://chorus.example.com" }), dummyContext);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      success: false,
      error: { code: "BAD_REQUEST", message: "Current password is incorrect" },
    });
  });

  it("works from a restricted password_change session too", async () => {
    mocks.auth.mockResolvedValue(restrictedSession);
    mocks.changeOwnPassword.mockResolvedValue({ changed: true });
    const response = await POSTPassword(passwordRequest({ origin: "https://chorus.example.com" }), dummyContext);
    expect(response.status).toBe(200);
    expect(mocks.changeOwnPassword).toHaveBeenCalledWith(restrictedSession, {
      currentPassword: "old-secret",
      newPassword: "a-new-secret-123",
    });
  });
});

describe("GET /api/users/me/security", () => {
  it("returns the own security DTO with no-store (read-only bootstrap)", async () => {
    const dto = {
      email: "alice@example.com",
      authType: "local",
      localAuthEnabled: true,
      oidcEnabled: false,
      localCredentialEnabled: true,
      passwordChangeRequired: true,
      sessionScope: "password_change",
      workspaceAdmin: false,
    };
    mocks.auth.mockResolvedValue(restrictedSession);
    mocks.getOwnSecurityState.mockResolvedValue(dto);

    const response = await GETSecurity(
      new NextRequest("https://chorus.example.com/api/users/me/security"),
      dummyContext,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(mocks.getOwnSecurityState).toHaveBeenCalledWith(restrictedSession);
    await expect(response.json()).resolves.toEqual({ success: true, data: dto });
  });

  it("401s when unauthenticated", async () => {
    mocks.auth.mockResolvedValue(null);
    const response = await GETSecurity(
      new NextRequest("https://chorus.example.com/api/users/me/security"),
      dummyContext,
    );
    expect(response.status).toBe(401);
    expect(mocks.getOwnSecurityState).not.toHaveBeenCalled();
  });

  it("401s for agent API key contexts", async () => {
    mocks.auth.mockResolvedValue({
      type: "agent", companyUuid: "tenant-a", actorUuid: "agent-a", roles: [],
    });
    const response = await GETSecurity(
      new NextRequest("https://chorus.example.com/api/users/me/security"),
      dummyContext,
    );
    expect(response.status).toBe(401);
  });
});