import { describe, it, expect, vi, beforeEach } from "vitest";

// ===== Prisma mock =====
// Covers every prisma surface reachable from pixel-workspace.service AND from
// the REAL accessibleProjectWhere (projectMember, projectAssignedAgentTeam,
// agentTeamMember), so AC1 tests exercise the real access filter.
const mockPrisma = vi.hoisted(() => ({
  project: {
    findMany: vi.fn(),
  },
  projectMember: {
    findMany: vi.fn(),
  },
  sessionTaskCheckin: {
    findMany: vi.fn(),
  },
  task: {
    findMany: vi.fn(),
  },
  agent: {
    findMany: vi.fn(),
  },
  agentInstance: {
    findMany: vi.fn(),
  },
  projectAssignedAgentTeam: {
    findMany: vi.fn(),
  },
  agentTeamMember: {
    findFirst: vi.fn(),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ===== Implicit-admin dependency of the REAL project-access.service =====
// accessibleProjectWhere itself is NOT mocked — its only external collaborator
// (project-group-implicit-admin.service) is stubbed here.
const mockImplicitAdmin = vi.hoisted(() => ({
  firstCompanyUser: vi.fn(),
  implicitProjectAdminUuids: vi.fn(),
}));
vi.mock("@/services/project-group-implicit-admin.service", () => ({
  firstCompanyUser: mockImplicitAdmin.firstCompanyUser,
  implicitProjectAdminUuids: mockImplicitAdmin.implicitProjectAdminUuids,
  implicitGroupAdmin: vi.fn(),
  implicitProjectAdmin: vi.fn(),
  invalidateImplicitGroupAdminCache: vi.fn(),
}));

import {
  listActivePixelWorkspaces,
  MAX_WORKERS_PER_PROJECT,
} from "@/services/pixel-workspace.service";
import type { AuthContext } from "@/types/auth";

// ===== Helpers =====
const companyUuid = "company-0000-0000-0000-000000000001";

const userAuth: AuthContext = {
  type: "user",
  companyUuid,
  actorUuid: "user-0000-0000-0000-000000000001",
};

const agentAuth: AuthContext = {
  type: "agent",
  companyUuid,
  actorUuid: "agent-0000-0000-0000-000000000002",
  ownerUuid: "user-0000-0000-0000-000000000003",
};

/** The first user of the company — never equals a test principal, so
 * automaticAdmin stays false unless a test overrides it. */
const FIRST_COMPANY_USER = "user-first-company-0000-0000-0000-0000000000ff";

function freshCheckin(
  projectUuid: string,
  sessionUuid: string,
  agentUuid: string,
  minutesAgo: number,
  taskUuid?: string,
) {
  return {
    checkinAt: new Date(Date.now() - minutesAgo * 60 * 1000),
    task: {
      uuid:
        taskUuid ?? `task-${projectUuid.slice(-4)}-${sessionUuid.slice(-4)}`,
      projectUuid,
    },
    session: {
      uuid: sessionUuid,
      name: `session-${sessionUuid.slice(-4)}`,
      agentUuid,
      agent: { name: `Agent ${agentUuid.slice(-4)}` },
    },
  };
}

function inProgressTask(
  uuid: string,
  projectUuid: string,
  assigneeType: "agent" | "agent_instance",
  assigneeUuid: string,
  minutesAgo: number,
) {
  return {
    uuid,
    projectUuid,
    assigneeType,
    assigneeUuid,
    updatedAt: new Date(Date.now() - minutesAgo * 60 * 1000),
  };
}

function resetMocks() {
  vi.clearAllMocks();
  mockImplicitAdmin.firstCompanyUser.mockResolvedValue(FIRST_COMPANY_USER);
  mockImplicitAdmin.implicitProjectAdminUuids.mockResolvedValue([]);
  mockPrisma.project.findMany.mockResolvedValue([]);
  mockPrisma.projectMember.findMany.mockResolvedValue([]);
  mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([]);
  mockPrisma.task.findMany.mockResolvedValue([]);
  mockPrisma.agent.findMany.mockResolvedValue([]);
  mockPrisma.agentInstance.findMany.mockResolvedValue([]);
  mockPrisma.projectAssignedAgentTeam.findMany.mockResolvedValue([]);
  mockPrisma.agentTeamMember.findFirst.mockResolvedValue(null);
}

beforeEach(resetMocks);

describe("listActivePixelWorkspaces", () => {
  describe("access scoping (AC1)", () => {
    it("member user: real accessibleProjectWhere emits the membership filter and it reaches project.findMany intact", async () => {
      const memberAuth: AuthContext = {
        type: "user",
        companyUuid,
        actorUuid: "user-member-0000-0000-0000-0000000000m1",
      };
      mockPrisma.projectMember.findMany.mockResolvedValue([
        { projectUuid: "proj-private" },
      ]);
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-private", name: "Private Project" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-private", "sess-1", "agent-1", 5),
      ]);

      const result = await listActivePixelWorkspaces(memberAuth);

      // The membership lookup is the real one, driven by mocked DB rows.
      expect(mockPrisma.projectMember.findMany).toHaveBeenCalledWith({
        where: { companyUuid, userUuid: memberAuth.actorUuid },
        select: { projectUuid: true },
      });
      // The FULL access filter (visibility OR membership-uuid OR group clause)
      // reaches project.findMany — not a stripped-down copy.
      const where = mockPrisma.project.findMany.mock.calls[0][0].where;
      expect(where).toEqual({
        companyUuid,
        OR: [
          { visibility: { not: "private" } },
          { uuid: { in: ["proj-private"] } },
          {
            group: {
              companyUuid,
              members: {
                some: {
                  companyUuid,
                  userUuid: memberAuth.actorUuid,
                  role: { in: ["viewer", "editor", "admin"] },
                },
              },
            },
          },
        ],
      });
      expect(result).toHaveLength(1);
      expect(result[0].projectUuid).toBe("proj-private");
    });

    it("non-member user: no membership-uuid clause is emitted, so a private project is not in the access filter", async () => {
      const nonMemberAuth: AuthContext = {
        type: "user",
        companyUuid,
        actorUuid: "user-nonmember-0000-0000-0000-0000n1",
      };
      mockPrisma.projectMember.findMany.mockResolvedValue([]);
      // The DB (behind the real filter) returns only public projects.
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-public", name: "Public Project" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-public", "sess-9", "agent-9", 2),
      ]);

      const result = await listActivePixelWorkspaces(nonMemberAuth);

      const where = mockPrisma.project.findMany.mock.calls[0][0].where;
      // No uuid-in clause: membership grants nothing for a non-member.
      expect(
        where.OR.some(
          (entry: Record<string, unknown>) => "uuid" in entry,
        ),
      ).toBe(false);
      // Still scoped: visibility + group-membership clauses only.
      expect(where).toEqual({
        companyUuid,
        OR: [
          { visibility: { not: "private" } },
          {
            group: {
              companyUuid,
              members: {
                some: {
                  companyUuid,
                  userUuid: nonMemberAuth.actorUuid,
                  role: { in: ["viewer", "editor", "admin"] },
                },
              },
            },
          },
        ],
      });
      expect(result.map((s) => s.projectUuid)).toEqual(["proj-public"]);
    });

    it("agent whose owner is a project member: principal is the OWNER and the owner's membership lands in the filter", async () => {
      mockPrisma.projectMember.findMany.mockResolvedValue([
        { projectUuid: "proj-private" },
      ]);
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-private", name: "Private Project" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-private", "sess-2", "agent-2", 4),
      ]);

      const result = await listActivePixelWorkspaces(agentAuth);

      // Agent inherits the owner's membership.
      expect(mockPrisma.projectMember.findMany).toHaveBeenCalledWith({
        where: { companyUuid, userUuid: agentAuth.ownerUuid },
        select: { projectUuid: true },
      });
      const where = mockPrisma.project.findMany.mock.calls[0][0].where;
      expect(where.OR).toContainEqual({ uuid: { in: ["proj-private"] } });
      expect(where.OR).toContainEqual({
        group: {
          companyUuid,
          members: {
            some: {
              companyUuid,
              userUuid: agentAuth.ownerUuid,
              role: { in: ["viewer", "editor", "admin"] },
            },
          },
        },
      });
      expect(result.map((s) => s.projectUuid)).toEqual(["proj-private"]);
    });

    it("ownerless agent: no principal, no membership lookup, only public visibility in the filter (private project never surfaces)", async () => {
      const ownerlessAgentAuth: AuthContext = {
        type: "agent",
        companyUuid,
        actorUuid: "agent-ownerless-0000-0000-0000-0000o1",
      }; // no ownerUuid
      mockPrisma.project.findMany.mockResolvedValue([]);

      const result = await listActivePixelWorkspaces(ownerlessAgentAuth);

      // memberProjectUuids short-circuits: no membership query at all.
      expect(mockPrisma.projectMember.findMany).not.toHaveBeenCalled();
      const where = mockPrisma.project.findMany.mock.calls[0][0].where;
      expect(where).toEqual({
        companyUuid,
        OR: [{ visibility: { not: "private" } }],
      });
      expect(result).toEqual([]);
      // No accessible projects → no checkin query issued.
      expect(mockPrisma.sessionTaskCheckin.findMany).not.toHaveBeenCalled();
    });

    it("applies the access filter exactly once across the whole batch", async () => {
      mockPrisma.projectMember.findMany.mockResolvedValue([
        { projectUuid: "proj-a" },
        { projectUuid: "proj-b" },
      ]);
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
        { uuid: "proj-b", name: "Beta" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-a", "sess-1", "agent-1", 5),
        freshCheckin("proj-b", "sess-2", "agent-2", 4),
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      expect(mockPrisma.projectMember.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.project.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.sessionTaskCheckin.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.task.findMany).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(2);
    });

    it("drops accessible projects that end up with zero workers", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
        { uuid: "proj-b", name: "Beta" },
      ]);
      // Only proj-a has a session worker; proj-b has nothing.
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-a", "sess-1", "agent-1", 5),
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      expect(result.map((s) => s.projectUuid)).toEqual(["proj-a"]);
    });

    it("scopes check-in and task queries to accessible project uuids and company", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-a", "sess-1", "agent-1", 5),
      ]);

      await listActivePixelWorkspaces(userAuth);

      const checkinArgs =
        mockPrisma.sessionTaskCheckin.findMany.mock.calls[0][0];
      expect(checkinArgs.where.task.projectUuid.in).toEqual(["proj-a"]);
      expect(checkinArgs.where.session.companyUuid).toBe(companyUuid);
      expect(checkinArgs.where.session.status).toBe("active");
      expect(checkinArgs.where.checkoutAt).toBeNull();

      const taskArgs = mockPrisma.task.findMany.mock.calls[0][0];
      expect(taskArgs.where.projectUuid.in).toEqual(["proj-a"]);
      expect(taskArgs.where.companyUuid).toBe(companyUuid);
      expect(taskArgs.where.status).toBe("in_progress");
      expect(taskArgs.where.assigneeType.in).toEqual([
        "agent",
        "agent_instance",
      ]);
    });
  });

  describe("worker semantics (AC2)", () => {
    it("deduplicates session workers by session uuid, keeping earliest check-in order", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      // Two check-ins from the SAME session (same uuid) — dedupe to one slot.
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-a", "sess-same", "agent-1", 10),
        freshCheckin("proj-a", "sess-same", "agent-1", 3),
        freshCheckin("proj-a", "sess-other", "agent-2", 1),
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      expect(result[0].workers).toHaveLength(2);
      expect(result[0].workerCount).toBe(2);
    });

    it("excludes tasks that already have session check-ins from sessionless candidates", async () => {
      const checkin = freshCheckin("proj-a", "sess-1", "agent-1", 5);
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([checkin]);

      await listActivePixelWorkspaces(userAuth);

      const taskArgs = mockPrisma.task.findMany.mock.calls[0][0];
      expect(taskArgs.where.uuid.notIn).toEqual([checkin.task.uuid]);
    });

    it("follows PixelCanvas sessionless semantics: agent_instance resolved to owning agent, deduped by resolved uuid", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      const taskT1 = inProgressTask("t-1", "proj-a", "agent_instance", "inst-1", 10);
      const taskT2 = inProgressTask("t-2", "proj-a", "agent", "agent-2", 5);
      mockPrisma.task.findMany.mockResolvedValue([taskT1, taskT2]);
      mockPrisma.agentInstance.findMany.mockResolvedValue([
        { uuid: "inst-1", agentUuid: "agent-1" },
      ]);
      mockPrisma.agent.findMany.mockResolvedValue([
        { uuid: "agent-1", name: "Alpha Agent" },
        { uuid: "agent-2", name: "Beta Agent" },
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      const workers = result[0].workers;
      expect(workers).toHaveLength(2);
      // Sessionless entries have empty sessionUuid and agent name as display name.
      expect(workers[0].sessionUuid).toBe("");
      expect(workers[0].sessionName).toBe("Alpha Agent");
      expect(workers[1].sessionUuid).toBe("");
      expect(workers[1].sessionName).toBe("Beta Agent");
      // Sessionless workers carry their task's updatedAt as checkinAt.
      expect(workers[0].checkinAt).toBe(taskT1.updatedAt.toISOString());
      expect(workers[1].checkinAt).toBe(taskT2.updatedAt.toISOString());
      // agentInstance batch resolve is company-scoped.
      const instArgs = mockPrisma.agentInstance.findMany.mock.calls[0][0];
      expect(instArgs.where.companyUuid).toBe(companyUuid);
      expect(instArgs.where.uuid.in).toEqual(["inst-1"]);
    });

    it("caps displayed workers at seven but reports accurate total workerCount", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      // 5 session workers + 4 sessionless = 9 unique, cap display at 7.
      const checkins = [1, 2, 3, 4, 5].map((i) =>
        freshCheckin("proj-a", `sess-${i}`, `agent-${i}`, 10 - i),
      );
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue(checkins);
      mockPrisma.task.findMany.mockResolvedValue([
        inProgressTask("t-1", "proj-a", "agent", "agent-6", 4),
        inProgressTask("t-2", "proj-a", "agent", "agent-7", 3),
        inProgressTask("t-3", "proj-a", "agent", "agent-8", 2),
        inProgressTask("t-4", "proj-a", "agent", "agent-9", 1),
      ]);
      mockPrisma.agent.findMany.mockResolvedValue(
        Array.from({ length: 9 }, (_, i) => ({
          uuid: `agent-${i + 1}`,
          name: `Agent ${i + 1}`,
        })),
      );

      const result = await listActivePixelWorkspaces(userAuth);

      expect(result[0].workers).toHaveLength(MAX_WORKERS_PER_PROJECT);
      expect(result[0].workerCount).toBe(9);
    });

    it("orders projects deterministically by name then uuid", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-z", name: "Zeta" },
        { uuid: "proj-b", name: "Beta" },
        { uuid: "proj-a", name: "Alpha" },
        { uuid: "proj-a2", name: "Alpha" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-z", "sess-z", "agent-z", 5),
        freshCheckin("proj-b", "sess-b", "agent-b", 4),
        freshCheckin("proj-a", "sess-a", "agent-a", 3),
        freshCheckin("proj-a2", "sess-a2", "agent-a2", 2),
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      expect(result.map((s) => s.projectUuid)).toEqual([
        "proj-a",
        "proj-a2",
        "proj-b",
        "proj-z",
      ]);
    });

    it("issues batched queries: one project query, one checkin query, one task query regardless of project count", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-1", name: "One" },
        { uuid: "proj-2", name: "Two" },
        { uuid: "proj-3", name: "Three" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-1", "sess-1", "agent-1", 5),
        freshCheckin("proj-2", "sess-2", "agent-2", 4),
        freshCheckin("proj-3", "sess-3", "agent-3", 3),
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      expect(mockPrisma.project.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.sessionTaskCheckin.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.task.findMany).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(3);
    });
  });

  describe("AC2 regression fixtures (Chorus-Review)", () => {
    it("REG-1: an agent working directly is NOT dropped when it also has a session (2 workers)", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      // Agent A holds session s1 checked in to task t1...
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-a", "sess-1", "agent-A", 10, "t1"),
      ]);
      // ...and is ALSO assigned in-progress task t2 with no session.
      mockPrisma.task.findMany.mockResolvedValue([
        inProgressTask("t2", "proj-a", "agent", "agent-A", 5),
      ]);
      mockPrisma.agent.findMany.mockResolvedValue([
        { uuid: "agent-A", name: "Agent A" },
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      expect(result).toHaveLength(1);
      expect(result[0].workerCount).toBe(2);
      expect(result[0].workers).toHaveLength(2);
      expect(result[0].workers[0]).toMatchObject({
        sessionUuid: "sess-1",
        agentUuid: "agent-A",
      });
      expect(result[0].workers[1]).toMatchObject({
        sessionUuid: "",
        sessionName: "Agent A",
        agentUuid: "agent-A",
        agentName: "Agent A",
      });
    });

    it("REG-2: a session checked in to several tasks creates NO phantom sessionless worker", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      // Session s1 (agent A) checked in to BOTH t1 and t2.
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-a", "sess-1", "agent-A", 10, "t1"),
        freshCheckin("proj-a", "sess-1", "agent-A", 8, "t2"),
      ]);
      // t2 is assigned to agent B with no session — but it already has a
      // check-in, so the sessionless query must exclude it via notIn.
      const result = await listActivePixelWorkspaces(userAuth);

      const taskArgs = mockPrisma.task.findMany.mock.calls[0][0];
      expect(taskArgs.where.uuid.notIn).toEqual(["t1", "t2"]);
      // Even if the DB were to return t2 anyway, the service must not treat it
      // as a sessionless candidate for the already-checkin'd session.
      expect(result).toHaveLength(1);
      expect(result[0].workers).toEqual([
        expect.objectContaining({ sessionUuid: "sess-1", agentUuid: "agent-A" }),
      ]);
      expect(result[0].workerCount).toBe(1);
    });

    it("REG-3: workerCount counts unique sessions without duplicates beyond the 7-worker cap", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      // 8 sessions; the 8th is checked in to TWO tasks (duplicate session row).
      const checkins = [1, 2, 3, 4, 5, 6, 7].map((i) =>
        freshCheckin("proj-a", `sess-${i}`, `agent-${i}`, 20 - i),
      );
      checkins.push(
        freshCheckin("proj-a", "sess-8", "agent-8", 11, "t-8a"),
        freshCheckin("proj-a", "sess-8", "agent-8", 12, "t-8b"),
      );
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue(checkins);

      const result = await listActivePixelWorkspaces(userAuth);

      // Display capped at 7, but the true unique-session total is 8.
      expect(result[0].workers).toHaveLength(MAX_WORKERS_PER_PROJECT);
      expect(result[0].workerCount).toBe(8);
      // Both of session 8's tasks are excluded from sessionless candidates.
      const taskArgs = mockPrisma.task.findMany.mock.calls[0][0];
      expect(taskArgs.where.uuid.notIn).toEqual(
        expect.arrayContaining(["t-8a", "t-8b"]),
      );
    });

    it("REG-4: a task assigned to an agent whose name cannot be resolved yields no worker (no blank worker, empty project excluded)", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
        { uuid: "proj-b", name: "Beta" },
      ]);
      // proj-a has a real session worker; proj-b only has a task assigned to
      // a DELETED agent (agent.findMany returns no row for agent-deleted).
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-a", "sess-1", "agent-1", 5),
      ]);
      mockPrisma.task.findMany.mockResolvedValue([
        inProgressTask("t-del", "proj-b", "agent", "agent-deleted", 2),
      ]);
      mockPrisma.agent.findMany.mockResolvedValue([
        { uuid: "agent-1", name: "Agent 1" },
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      // proj-b has no resolvable worker → excluded entirely.
      expect(result.map((s) => s.projectUuid)).toEqual(["proj-a"]);
      expect(result[0].workers).toHaveLength(1);
      expect(result[0].workerCount).toBe(1);
      // No blank-named worker anywhere.
      for (const summary of result) {
        for (const w of summary.workers) {
          expect(w.agentName).not.toBe("");
          expect(w.sessionName).not.toBe("");
        }
      }
    });

    it("REG-4b: an unresolvable sessionless agent does not inflate workerCount alongside real workers", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      mockPrisma.task.findMany.mockResolvedValue([
        inProgressTask("t-ok", "proj-a", "agent", "agent-ok", 3),
        inProgressTask("t-dead", "proj-a", "agent", "agent-dead", 2),
      ]);
      mockPrisma.agent.findMany.mockResolvedValue([
        { uuid: "agent-ok", name: "Ok Agent" },
        // agent-dead is missing → unresolvable.
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      expect(result).toHaveLength(1);
      expect(result[0].workers).toHaveLength(1);
      expect(result[0].workerCount).toBe(1);
    });
  });
});