import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api-handler";

const mocks = vi.hoisted(() => ({
  getCompanyByUuid: vi.fn(),
  findOrCreateUserByOidc: vi.fn(),
}));

vi.mock("@/services/user.service", () => ({
  getCompanyByUuid: mocks.getCompanyByUuid,
  findOrCreateUserByOidc: mocks.findOrCreateUserByOidc,
}));

vi.mock("@/lib/logger", () => ({
  default: {
    child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
    error: vi.fn(),
  },
}));

import { POST } from "@/app/api/auth/callback/route";

const companyUuid = "00000000-0000-4000-8000-000000000020";

function makeJwt(expOffsetSeconds = 3600): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expOffsetSeconds }),
  ).toString("base64url");
  return `${header}.${payload}.sig`;
}

function makeRequest(body: Record<string, unknown>) {
  return new NextRequest("http://localhost/api/auth/callback", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getCompanyByUuid.mockResolvedValue({
    id: 1,
    uuid: companyUuid,
    name: "Mixed Corp",
    oidcIssuer: "https://idp.mixed.example",
    oidcClientId: "mixed-client",
    oidcEnabled: true,
    localAuthEnabled: true,
  });
  mocks.findOrCreateUserByOidc.mockResolvedValue({
    uuid: "user-1",
    email: "alice@mixed.example",
    name: "Alice",
  });
});

describe("POST /api/auth/callback mixed-mode and eligibility handling", () => {
  it("succeeds in a mixed company (oidcEnabled=true, localAuthEnabled=true), sets OIDC cookies, and clears stale local session cookies", async () => {
    const accessToken = makeJwt(3600);
    const res = await POST(
      makeRequest({
        companyUuid,
        oidcSub: "idp-sub-1",
        email: "alice@mixed.example",
        name: "Alice",
        accessToken,
        refreshToken: "rt-123",
      }),
    );

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      success: true,
      data: {
        user: { uuid: "user-1", email: "alice@mixed.example", name: "Alice" },
        company: { uuid: companyUuid, name: "Mixed Corp" },
      },
    });
    expect(res.cookies.get("oidc_access_token")?.value).toBe(accessToken);
    expect(res.cookies.get("oidc_refresh_token")?.value).toBe("rt-123");
    expect(res.cookies.get("oidc_client_id")?.value).toBe("mixed-client");
    expect(res.cookies.get("oidc_issuer")?.value).toBe("https://idp.mixed.example");
    // Stale local user_session cookie must be expired so OIDC takes precedence.
    expect(res.cookies.get("user_session")?.maxAge).toBe(0);
    expect(res.cookies.get("user_refresh")?.maxAge).toBe(0);
  });

  it.each([
    { localAuthEnabled: true, oidcEnabled: false },
    { localAuthEnabled: false, oidcEnabled: false },
  ])("rejects callback when oidcEnabled is false: %j", async flags => {
    mocks.getCompanyByUuid.mockResolvedValue({
      id: 1,
      uuid: companyUuid,
      name: "Local Only",
      oidcIssuer: null,
      oidcClientId: null,
      ...flags,
    });
    const res = await POST(
      makeRequest({
        companyUuid,
        oidcSub: "idp-sub-1",
        email: "alice@local.example",
        accessToken: makeJwt(),
      }),
    );
    expect(res.status).toBe(400);
    expect(mocks.findOrCreateUserByOidc).not.toHaveBeenCalled();
  });

  it("returns 401 without setting cookies when findOrCreateUserByOidc rejects a disabled/deleted/ineligible user", async () => {
    mocks.findOrCreateUserByOidc.mockRejectedValue(
      new ApiError("UNAUTHORIZED", "Invalid credentials", 401),
    );
    const res = await POST(
      makeRequest({
        companyUuid,
        oidcSub: "idp-sub-disabled",
        email: "disabled@mixed.example",
        accessToken: makeJwt(),
        refreshToken: "rt-123",
      }),
    );
    expect(res.status).toBe(401);
    expect(res.cookies.get("oidc_access_token")).toBeUndefined();
    expect(res.cookies.get("oidc_refresh_token")).toBeUndefined();
  });
});
