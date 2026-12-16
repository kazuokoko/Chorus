import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { AgentAuthContext, UserAuthContext } from "@/types/auth";

const mockGetAuthContext = vi.fn();
const mockListAssignedAgentTeams = vi.fn();
const mockAssignAgentTeam = vi.fn();

vi.mock("@/lib/auth", async () => ({
  ...await vi.importActual<typeof import("@/lib/auth")>("@/lib/auth"),
  getAuthContext: (...args: unknown[]) => mockGetAuthContext(...args),
}));
vi.mock("@/services/project-assigned-agent-team.service", () => ({
  listAssignedAgentTeams: (...args: unknown[]) => mockListAssignedAgentTeams(...args),
  assignAgentTeam: (...args: unknown[]) => mockAssignAgentTeam(...args),
}));

import { GET } from "@/app/api/projects/[uuid]/agent-team-assignments/route";

function get() {
  return GET(new NextRequest("http://localhost/api/projects/project-one/agent-team-assignments"), {
    params: Promise.resolve({ uuid: "project-one" }),
  });
}

describe("project agent-team assignments route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListAssignedAgentTeams.mockResolvedValue([]);
  });

  it("rejects unauthenticated reads", async () => {
    mockGetAuthContext.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
    expect(mockListAssignedAgentTeams).not.toHaveBeenCalled();
  });

  it("rejects agents without project:read before loading assignment rosters", async () => {
    mockGetAuthContext.mockResolvedValue({
      type: "agent",
      companyUuid: "company-one",
      actorUuid: "agent-one",
      ownerUuid: "user-one",
      roles: [],
      permissions: [],
      agentName: "Agent One",
    } satisfies AgentAuthContext);
    const response = await get();
    expect(response.status).toBe(403);
    expect(mockListAssignedAgentTeams).not.toHaveBeenCalled();
  });

  it("allows agents with project:read to load assignments through the service gate", async () => {
    mockGetAuthContext.mockResolvedValue({
      type: "agent",
      companyUuid: "company-one",
      actorUuid: "agent-one",
      ownerUuid: "user-one",
      roles: [],
      permissions: ["project:read"],
      agentName: "Agent One",
    } satisfies AgentAuthContext);
    const response = await get();
    expect(response.status).toBe(200);
    expect(mockListAssignedAgentTeams).toHaveBeenCalledWith(expect.objectContaining({ actorUuid: "agent-one" }), "project-one");
  });

  it("keeps ordinary user reads governed by project membership rather than agent permission bits", async () => {
    mockGetAuthContext.mockResolvedValue({
      type: "user",
      companyUuid: "company-one",
      actorUuid: "user-one",
    } satisfies UserAuthContext);
    const response = await get();
    expect(response.status).toBe(200);
    expect(mockListAssignedAgentTeams).toHaveBeenCalledWith(expect.objectContaining({ type: "user" }), "project-one");
  });
});
