// Unit tests for the agent workgroups aggregate (listAgentWorkgroups).
//
// The service is the ONLY composer of "Nhóm làm việc" for the presence roster, so
// these tests lock in: the union of active-execution projects and ProjectAgentTeam
// membership, per-agent dedup by projectUuid, owner/self scoping, the bounded
// (non-N+1) query budget, and the tolerant degradation rules (deleted project,
// malformed team JSON, agent transferred out of the owner's roster).

import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    daemonExecution: { findMany: vi.fn() },
    task: { findMany: vi.fn() },
    idea: { findMany: vi.fn() },
    proposal: { findMany: vi.fn() },
    document: { findMany: vi.fn() },
    projectAgentTeam: { findMany: vi.fn() },
    project: { findMany: vi.fn() },
    agent: { findMany: vi.fn() },
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import { listAgentWorkgroups } from "@/services/agent-workgroup.service";

const COMPANY = "company-1111-1111-1111-111111111111";
const OWNER = "owner-2222-2222-2222-222222222222";
const AGENT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AGENT_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PROJECT_1 = "11111111-1111-4111-8111-111111111111";
const PROJECT_2 = "22222222-2222-4222-8222-222222222222";
const PROJECT_3 = "33333333-3333-4333-8333-333333333333";

const userAuth = { type: "user" as const, companyUuid: COMPANY, actorUuid: OWNER };
const agentAuth = {
  type: "agent" as const,
  companyUuid: COMPANY,
  actorUuid: AGENT_A,
  ownerUuid: OWNER,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.daemonExecution.findMany.mockResolvedValue([]);
  mockPrisma.task.findMany.mockResolvedValue([]);
  mockPrisma.idea.findMany.mockResolvedValue([]);
  mockPrisma.proposal.findMany.mockResolvedValue([]);
  mockPrisma.document.findMany.mockResolvedValue([]);
  mockPrisma.projectAgentTeam.findMany.mockResolvedValue([]);
  mockPrisma.project.findMany.mockResolvedValue([]);
  mockPrisma.agent.findMany.mockResolvedValue([]);
});

describe("listAgentWorkgroups — owner (user) scope", () => {
  it("unions active-execution projects with team membership, dedups per agent, and scopes to owned agents", async () => {
    // Agent A runs a task in P1 + an idea in P2 (so P1/P2 from "đang làm"),
    // Agent B runs a proposal in P3, Agent C only has an ended execution (not
    // returned by the query in the first place).
    mockPrisma.daemonExecution.findMany.mockResolvedValue([
      { agentUuid: AGENT_A, entityType: "task", entityUuid: "task-1" },
      { agentUuid: AGENT_A, entityType: "idea", entityUuid: "idea-1" },
      { agentUuid: AGENT_B, entityType: "proposal", entityUuid: "proposal-1" },
    ]);
    mockPrisma.task.findMany.mockResolvedValue([{ uuid: "task-1", projectUuid: PROJECT_1 }]);
    mockPrisma.idea.findMany.mockResolvedValue([{ uuid: "idea-1", projectUuid: PROJECT_2 }]);
    mockPrisma.proposal.findMany.mockResolvedValue([
      { uuid: "proposal-1", projectUuid: PROJECT_3 },
    ]);
    // Teams: A is also a team member of P1 (dedup with the P1 execution), and a
    // stale team references an agent the owner no longer owns (must be dropped).
    mockPrisma.projectAgentTeam.findMany.mockResolvedValue([
      {
        projectUuid: PROJECT_1,
        snapshot: { lead: [AGENT_A], development: [] },
        overrides: {},
      },
      {
        projectUuid: PROJECT_3,
        snapshot: { development: ["agent-not-owned"] },
        overrides: {},
      },
    ]);
    mockPrisma.project.findMany.mockResolvedValue([
      { uuid: PROJECT_1, name: "Alpha project" },
      { uuid: PROJECT_2, name: "Zeta" },
      { uuid: PROJECT_3, name: "Mid" },
    ]);
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: AGENT_A }, { uuid: AGENT_B }]);

    const result = await listAgentWorkgroups(userAuth);

    expect(result).toEqual({
      [AGENT_A]: [
        { projectUuid: PROJECT_1, projectName: "Alpha project" },
        { projectUuid: PROJECT_2, projectName: "Zeta" },
      ],
      [AGENT_B]: [{ projectUuid: PROJECT_3, projectName: "Mid" }],
    });
    // Owner scope: executions are filtered through the owning agent relation.
    expect(mockPrisma.daemonExecution.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          companyUuid: COMPANY,
          status: { in: ["running", "queued"] },
          agent: { ownerUuid: OWNER },
        }),
      }),
    );
    // active/session rows are never trusted to carry a project.
    expect(mockPrisma.daemonExecution.findMany.mock.calls[0][0].where.entityType).toEqual({
      in: ["task", "idea", "proposal", "document"],
    });
    // Owner scope sees the caller's own team configs.
    expect(mockPrisma.projectAgentTeam.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { companyUuid: COMPANY, ownerUuid: OWNER } }),
    );
  });

  it("applies per-role overrides over the snapshot when reading team membership", async () => {
    // The snapshot says A is lead; the project overrides emptied that role, so A
    // is NOT a member of P1 anymore (overrides win per role key).
    mockPrisma.projectAgentTeam.findMany.mockResolvedValue([
      {
        projectUuid: PROJECT_1,
        snapshot: { lead: [AGENT_A], development: [AGENT_B] },
        overrides: { lead: [] },
      },
    ]);
    mockPrisma.project.findMany.mockResolvedValue([
      { uuid: PROJECT_1, name: "Alpha project" },
    ]);
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: AGENT_A }, { uuid: AGENT_B }]);

    const result = await listAgentWorkgroups(userAuth);

    expect(result).toEqual({ [AGENT_B]: [{ projectUuid: PROJECT_1, projectName: "Alpha project" }] });
  });

  it("degrades a malformed team row to no membership instead of failing the aggregate", async () => {
    mockPrisma.projectAgentTeam.findMany.mockResolvedValue([
      { projectUuid: PROJECT_1, snapshot: "not-an-object", overrides: 42 },
      // Unknown role key → strict schema rejects the row; the tolerant read keeps
      // the readable roles, replaces an overridden role, and ignores a non-array.
      {
        projectUuid: PROJECT_2,
        snapshot: { lead: [AGENT_A], development: [AGENT_B], bogus: "nope" },
        overrides: { lead: [], review: [] },
      },
    ]);
    mockPrisma.project.findMany.mockResolvedValue([
      { uuid: PROJECT_1, name: "Broken" },
      { uuid: PROJECT_2, name: "Zeta" },
    ]);
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: AGENT_A }, { uuid: AGENT_B }]);

    const result = await listAgentWorkgroups(userAuth);

    // The broken row contributes nothing; the tolerant row keeps only B
    // (lead emptied by the override, the non-array role ignored).
    expect(result).toEqual({ [AGENT_B]: [{ projectUuid: PROJECT_2, projectName: "Zeta" }] });
  });

  it("drops a project that no longer resolves (deleted) and agents outside the roster", async () => {
    mockPrisma.daemonExecution.findMany.mockResolvedValue([
      { agentUuid: AGENT_A, entityType: "task", entityUuid: "task-1" },
      { agentUuid: AGENT_C, entityType: "task", entityUuid: "task-2" },
    ]);
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "task-1", projectUuid: PROJECT_1 },
      { uuid: "task-2", projectUuid: PROJECT_2 },
    ]);
    // P1 resolves a name, P2 (agent C's project) does not; agent C is not in the
    // owned-agents list (transferred away).
    mockPrisma.project.findMany.mockResolvedValue([{ uuid: PROJECT_1, name: "Alpha" }]);
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: AGENT_A }]);

    const result = await listAgentWorkgroups(userAuth);

    expect(result).toEqual({ [AGENT_A]: [{ projectUuid: PROJECT_1, projectName: "Alpha" }] });
  });

  it("returns an empty map without querying projects when no agent has a workgroup", async () => {
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: AGENT_A }]);

    const result = await listAgentWorkgroups(userAuth);

    expect(result).toEqual({});
    expect(mockPrisma.project.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.task.findMany).not.toHaveBeenCalled();
  });

  it("ignores unresolvable execution rows and drops an agent whose only project is deleted", async () => {
    mockPrisma.daemonExecution.findMany.mockResolvedValue([
      // Unknown entity kind (should never happen, but a future kind must not crash).
      { agentUuid: AGENT_A, entityType: "widget", entityUuid: "widget-1" },
      // Entity deleted from under the execution row → no project uuid.
      { agentUuid: AGENT_A, entityType: "task", entityUuid: "task-gone" },
      // Entity whose projectUuid column is empty → also skipped.
      { agentUuid: AGENT_B, entityType: "idea", entityUuid: "idea-1" },
      // Resolvable → P1.
      { agentUuid: AGENT_C, entityType: "document", entityUuid: "doc-1" },
    ]);
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.idea.findMany.mockResolvedValue([{ uuid: "idea-1", projectUuid: "" }]);
    mockPrisma.document.findMany.mockResolvedValue([
      { uuid: "doc-1", projectUuid: PROJECT_1 },
    ]);
    // AGENT_C's project still exists; the others have nothing left by now.
    mockPrisma.project.findMany.mockResolvedValue([{ uuid: PROJECT_1, name: "Alpha" }]);
    mockPrisma.agent.findMany.mockResolvedValue([
      { uuid: AGENT_A },
      { uuid: AGENT_B },
      { uuid: AGENT_C },
    ]);

    const result = await listAgentWorkgroups(userAuth);

    expect(result).toEqual({ [AGENT_C]: [{ projectUuid: PROJECT_1, projectName: "Alpha" }] });
  });

  it("omits a visible agent whose every project no longer resolves (no phantom section)", async () => {
    mockPrisma.daemonExecution.findMany.mockResolvedValue([
      { agentUuid: AGENT_A, entityType: "task", entityUuid: "task-1" },
    ]);
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "task-1", projectUuid: PROJECT_1 },
    ]);
    // The project row is gone → the name map is empty.
    mockPrisma.project.findMany.mockResolvedValue([]);
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: AGENT_A }]);

    const result = await listAgentWorkgroups(userAuth);

    expect(result).toEqual({});
  });

  it("orders an agent's workgroups case-insensitively by name, tie-breaking on projectUuid", async () => {
    mockPrisma.daemonExecution.findMany.mockResolvedValue([
      { agentUuid: AGENT_C, entityType: "task", entityUuid: "task-1" },
    ]);
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "task-1", projectUuid: PROJECT_1 },
    ]);
    mockPrisma.projectAgentTeam.findMany.mockResolvedValue([
      { projectUuid: PROJECT_2, snapshot: { lead: [AGENT_C] }, overrides: {} },
      { projectUuid: PROJECT_3, snapshot: { lead: [AGENT_C] }, overrides: {} },
    ]);
    mockPrisma.project.findMany.mockResolvedValue([
      { uuid: PROJECT_1, name: "Zeta" },
      { uuid: PROJECT_2, name: "Alpha" },
      { uuid: PROJECT_3, name: "alpha" },
    ]);
    mockPrisma.agent.findMany.mockResolvedValue([{ uuid: AGENT_C }]);

    const result = await listAgentWorkgroups(userAuth);

    // "Alpha" and "alpha" tie on the lowercased name → uuid order (P2 < P3).
    expect(result[AGENT_C].map((workgroup) => workgroup.projectUuid)).toEqual([
      PROJECT_2,
      PROJECT_3,
      PROJECT_1,
    ]);
  });

  it("uses a bounded query budget independent of the number of agents (no N+1)", async () => {
    const agents = Array.from({ length: 25 }, (_, i) => `agent-${i}`);
    mockPrisma.daemonExecution.findMany.mockResolvedValue(
      agents.map((agentUuid, i) => ({
        agentUuid,
        entityType: "task",
        entityUuid: `task-${i}`,
      })),
    );
    mockPrisma.task.findMany.mockResolvedValue(
      agents.map((_, i) => ({ uuid: `task-${i}`, projectUuid: `project-${i}` })),
    );
    mockPrisma.project.findMany.mockResolvedValue(
      agents.map((_, i) => ({ uuid: `project-${i}`, name: `Project ${i}` })),
    );
    mockPrisma.agent.findMany.mockResolvedValue(agents.map((uuid) => ({ uuid })));

    const result = await listAgentWorkgroups(userAuth);

    expect(Object.keys(result)).toHaveLength(25);
    // One execution query, one task batch, one project batch, one owned-agents
    // read, one team read — regardless of 25 agents.
    expect(mockPrisma.daemonExecution.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.task.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.project.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.agent.findMany).toHaveBeenCalledTimes(1);
    expect(mockPrisma.projectAgentTeam.findMany).toHaveBeenCalledTimes(1);
    // The task lookup is a single `uuid IN (…)` batch, not one call per agent.
    expect(mockPrisma.task.findMany.mock.calls[0][0].where.uuid.in).toHaveLength(25);
    expect(mockPrisma.project.findMany.mock.calls[0][0].where.uuid.in).toHaveLength(25);
  });
});

describe("listAgentWorkgroups — agent (API key) scope", () => {
  it("returns only the calling agent's own workgroups", async () => {
    mockPrisma.daemonExecution.findMany.mockResolvedValue([
      { agentUuid: AGENT_A, entityType: "document", entityUuid: "doc-1" },
    ]);
    mockPrisma.document.findMany.mockResolvedValue([
      { uuid: "doc-1", projectUuid: PROJECT_2 },
    ]);
    // The owner's team includes A and B — only A survives the self scope.
    mockPrisma.projectAgentTeam.findMany.mockResolvedValue([
      {
        projectUuid: PROJECT_1,
        snapshot: { lead: [AGENT_A], development: [AGENT_B] },
        overrides: {},
      },
    ]);
    mockPrisma.project.findMany.mockResolvedValue([
      { uuid: PROJECT_1, name: "Alpha" },
      { uuid: PROJECT_2, name: "Zeta" },
    ]);

    const result = await listAgentWorkgroups(agentAuth);

    expect(result).toEqual({
      [AGENT_A]: [
        { projectUuid: PROJECT_1, projectName: "Alpha" },
        { projectUuid: PROJECT_2, projectName: "Zeta" },
      ],
    });
    expect(mockPrisma.daemonExecution.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ companyUuid: COMPANY, agentUuid: AGENT_A }),
      }),
    );
    // Self scope never needs the owned-agents read.
    expect(mockPrisma.agent.findMany).not.toHaveBeenCalled();
  });

  it("skips the team lookup entirely when the agent key has no resolvable owner", async () => {
    mockPrisma.daemonExecution.findMany.mockResolvedValue([
      { agentUuid: AGENT_A, entityType: "task", entityUuid: "task-1" },
    ]);
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "task-1", projectUuid: PROJECT_1 },
    ]);
    mockPrisma.project.findMany.mockResolvedValue([{ uuid: PROJECT_1, name: "Alpha" }]);

    const result = await listAgentWorkgroups({ ...agentAuth, ownerUuid: undefined });

    expect(result).toEqual({ [AGENT_A]: [{ projectUuid: PROJECT_1, projectName: "Alpha" }] });
    expect(mockPrisma.projectAgentTeam.findMany).not.toHaveBeenCalled();
  });
});
