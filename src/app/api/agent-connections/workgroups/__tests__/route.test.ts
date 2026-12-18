// Route tests for GET /api/agent-connections/workgroups.
//
// The route is a thin auth + pass-through envelope; the aggregation rules live in
// the service (agent-workgroup.service.test.ts). These tests lock the contract the
// roster UI depends on: 401 without auth, owner/self scoping forwarded verbatim,
// and the `{ success, data: { workgroups } }` envelope with the map untouched.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockGetAuthContext = vi.fn();
const mockListAgentWorkgroups = vi.fn();

vi.mock("@/lib/auth", () => ({
  getAuthContext: (...args: unknown[]) => mockGetAuthContext(...args),
}));

vi.mock("@/services/agent-workgroup.service", () => ({
  listAgentWorkgroups: (...args: unknown[]) => mockListAgentWorkgroups(...args),
}));

import { GET } from "@/app/api/agent-connections/workgroups/route";

const companyUuid = "company-0000-0000-0000-000000000001";
const actorUuid = "actor-0000-0000-0000-000000000001";
const ownerUuid = "owner-0000-0000-0000-000000000001";

const userAuth = { type: "user", companyUuid, actorUuid };
const agentAuth = { type: "agent", companyUuid, actorUuid, ownerUuid, permissions: [] };

const sampleWorkgroups = {
  "agent-aaaa-aaaa-aaaa-aaaaaaaaaaaa": [
    { projectUuid: "project-1111-1111-1111-111111111111", projectName: "Alpha project" },
    { projectUuid: "project-2222-2222-2222-222222222222", projectName: "Zeta" },
  ],
  "agent-bbbb-bbbb-bbbb-bbbbbbbbbbbb": [
    { projectUuid: "project-1111-1111-1111-111111111111", projectName: "Alpha project" },
  ],
};

function makeRequest(): NextRequest {
  return new NextRequest(new URL("http://localhost:3000/api/agent-connections/workgroups"));
}

// withErrorHandler-wrapped handlers take (request, context); this route has no
// path params, so an empty params context satisfies the signature.
const emptyCtx = { params: Promise.resolve({}) };

beforeEach(() => {
  vi.clearAllMocks();
  mockListAgentWorkgroups.mockResolvedValue(sampleWorkgroups);
});

describe("GET /api/agent-connections/workgroups", () => {
  it("returns 401 and never calls the service when unauthenticated", async () => {
    mockGetAuthContext.mockResolvedValue(null);

    const res = await GET(makeRequest(), emptyCtx);

    expect(res.status).toBe(401);
    expect(mockListAgentWorkgroups).not.toHaveBeenCalled();
  });

  it("forwards a user caller as owner scope (actorUuid, no ownerUuid)", async () => {
    mockGetAuthContext.mockResolvedValue(userAuth);

    const res = await GET(makeRequest(), emptyCtx);

    expect(res.status).toBe(200);
    expect(mockListAgentWorkgroups).toHaveBeenCalledTimes(1);
    expect(mockListAgentWorkgroups).toHaveBeenCalledWith({
      type: "user",
      companyUuid,
      actorUuid,
      ownerUuid: undefined,
    });
  });

  it("forwards an agent caller with its ownerUuid so team membership can resolve", async () => {
    mockGetAuthContext.mockResolvedValue(agentAuth);

    const res = await GET(makeRequest(), emptyCtx);

    expect(res.status).toBe(200);
    expect(mockListAgentWorkgroups).toHaveBeenCalledWith({
      type: "agent",
      companyUuid,
      actorUuid,
      ownerUuid,
    });
  });

  it("returns the standard envelope { success: true, data: { workgroups } } untouched", async () => {
    mockGetAuthContext.mockResolvedValue(userAuth);

    const res = await GET(makeRequest(), emptyCtx);
    const body = await res.json();

    expect(body).toEqual({
      success: true,
      data: { workgroups: sampleWorkgroups },
      meta: undefined,
    });
  });

  it("surfaces a service failure as a 500 envelope (never a silent empty map)", async () => {
    mockGetAuthContext.mockResolvedValue(userAuth);
    mockListAgentWorkgroups.mockRejectedValue(new Error("db down"));

    const res = await GET(makeRequest(), emptyCtx);
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body.success).toBe(false);
  });
});
