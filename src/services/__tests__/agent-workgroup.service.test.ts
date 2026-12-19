// Unit tests for the agent workgroups aggregate (listAgentWorkgroups).
//
// The service is the ONLY composer of "Nhóm làm việc" for the presence roster.
// These tests lock in that roster workgroups come from the owner's Settings →
// Teams templates (AgentTeamMember), not from active project executions or
// per-project team overrides. They also cover multi-role dedup, multi-team
// membership, deterministic ordering, owner/self scoping, and the bounded
// one-query shape.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    agentTeamMember: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { listAgentWorkgroups } from "@/services/agent-workgroup.service";

const COMPANY = "company-1111-1111-1111-111111111111";
const OWNER = "owner-2222-2222-2222-222222222222";
const AGENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TEAM_1 = "11111111-1111-4111-8111-111111111111";
const TEAM_2 = "22222222-2222-4222-8222-222222222222";

const userAuth = { type: "user" as const, companyUuid: COMPANY, actorUuid: OWNER };
const agentAuth = {
  type: "agent" as const,
  companyUuid: COMPANY,
  actorUuid: AGENT_A,
  ownerUuid: OWNER,
};

function membership(agentUuid: string, teamUuid: string, teamName: string) {
  return { agentUuid, team: { uuid: teamUuid, name: teamName } };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.agentTeamMember.findMany.mockResolvedValue([]);
});

describe("listAgentWorkgroups — owner (user) scope", () => {
  it("groups agents by Settings agent teams, dedups roles in one team, and sorts teams by name", async () => {
    mockPrisma.agentTeamMember.findMany.mockResolvedValue([
      // Agent A is both lead and developer in Team 2: one output entry only.
      membership(AGENT_A, TEAM_2, "Zeta team"),
      membership(AGENT_A, TEAM_2, "Zeta team"),
      membership(AGENT_A, TEAM_1, "Alpha team"),
      membership(AGENT_B, TEAM_2, "Zeta team"),
    ]);

    const result = await listAgentWorkgroups(userAuth);

    expect(result).toEqual({
      [AGENT_A]: [
        { teamUuid: TEAM_1, teamName: "Alpha team" },
        { teamUuid: TEAM_2, teamName: "Zeta team" },
      ],
      [AGENT_B]: [{ teamUuid: TEAM_2, teamName: "Zeta team" }],
    });
    expect(mockPrisma.agentTeamMember.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.agentTeamMember.findMany).toHaveBeenCalledWith({
      where: {
        team: { companyUuid: COMPANY, ownerUuid: OWNER },
        agent: { companyUuid: COMPANY, ownerUuid: OWNER },
      },
      select: {
        agentUuid: true,
        team: { select: { uuid: true, name: true } },
      },
    });
  });

  it("returns an empty map when no visible agent belongs to a Settings team", async () => {
    const result = await listAgentWorkgroups(userAuth);
    expect(result).toEqual({});
  });
});

describe("listAgentWorkgroups — agent self scope", () => {
  it("reads only the calling agent's memberships in the owner's teams", async () => {
    mockPrisma.agentTeamMember.findMany.mockResolvedValue([
      membership(AGENT_A, TEAM_1, "Alpha team"),
    ]);

    const result = await listAgentWorkgroups(agentAuth);

    expect(result).toEqual({
      [AGENT_A]: [{ teamUuid: TEAM_1, teamName: "Alpha team" }],
    });
    expect(mockPrisma.agentTeamMember.findMany).toHaveBeenCalledWith({
      where: {
        team: { companyUuid: COMPANY, ownerUuid: OWNER },
        agentUuid: AGENT_A,
      },
      select: {
        agentUuid: true,
        team: { select: { uuid: true, name: true } },
      },
    });
  });

  it("returns empty without querying when the agent owner is unresolved", async () => {
    const result = await listAgentWorkgroups({ ...agentAuth, ownerUuid: undefined });
    expect(result).toEqual({});
    expect(mockPrisma.agentTeamMember.findMany).not.toHaveBeenCalled();
  });
});
