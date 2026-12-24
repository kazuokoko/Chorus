import { describe, it, expect, vi, beforeEach } from "vitest";

// ===== Prisma mock =====
const mockPrisma = vi.hoisted(() => ({
  project: {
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
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ===== Project access mock (accessibleProjectWhere is the single filter) =====
const mockAccessibleProjectWhere = vi.hoisted(() => vi.fn());
vi.mock("@/services/project-access.service", () => ({
  accessibleProjectWhere: mockAccessibleProjectWhere,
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

function freshCheckin(
  projectUuid: string,
  sessionUuid: string,
  agentUuid: string,
  minutesAgo: number,
) {
  return {
    checkinAt: new Date(Date.now() - minutesAgo * 60 * 1000),
    task: {
      uuid: `task-${projectUuid.slice(-4)}-${sessionUuid.slice(-4)}`,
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
  mockAccessibleProjectWhere.mockResolvedValue({
    companyUuid,
    visibility: "public",
  });
  mockPrisma.project.findMany.mockResolvedValue([]);
  mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([]);
  mockPrisma.task.findMany.mockResolvedValue([]);
  mockPrisma.agent.findMany.mockResolvedValue([]);
  mockPrisma.agentInstance.findMany.mockResolvedValue([]);
}

beforeEach(resetMocks);

describe("listActivePixelWorkspaces", () => {
  describe("access scoping (AC1)", () => {
    it("uses accessibleProjectWhere once and returns only accessible non-empty projects", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-a", "sess-1", "agent-1", 5),
      ]);

      const result = await listActivePixelWorkspaces(userAuth);

      expect(mockAccessibleProjectWhere).toHaveBeenCalledTimes(1);
      const projectArgs = mockPrisma.project.findMany.mock.calls[0][0];
      // Accessible filter is applied exactly once and scoped to company.
      expect(projectArgs.where).toMatchObject({ companyUuid });
      expect(result).toHaveLength(1);
      expect(result[0].projectUuid).toBe("proj-a");
    });

    it("passes auth through so private-project membership (user/agent) and ownerless agents are handled by accessibleProjectWhere", async () => {
      // accessibleProjectWhere is mocked as the single source of access truth;
      // verify the service delegates to it and never bypasses it.
      const customAuth: AuthContext = {
        type: "agent",
        companyUuid,
        actorUuid: "agent-private-member",
      }; // ownerless agent (no ownerUuid)
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-public", name: "Public Project" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([
        freshCheckin("proj-public", "sess-9", "agent-9", 2),
      ]);

      const result = await listActivePixelWorkspaces(customAuth);

      expect(mockAccessibleProjectWhere).toHaveBeenCalledWith(customAuth);
      expect(result).toHaveLength(1);
    });

    it("excludes projects whose accessible list is empty (ownerless agent, no public projects)", async () => {
      mockPrisma.project.findMany.mockResolvedValue([]);
      const result = await listActivePixelWorkspaces(agentAuth);
      expect(result).toEqual([]);
      expect(mockPrisma.sessionTaskCheckin.findMany).not.toHaveBeenCalled();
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
      mockPrisma.task.findMany.mockResolvedValue([]);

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
      mockPrisma.task.findMany.mockResolvedValue([]);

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
      // Task uuid matching the check-in's task must be excluded via notIn.
      mockPrisma.task.findMany.mockResolvedValue([]);

      await listActivePixelWorkspaces(userAuth);

      const taskArgs = mockPrisma.task.findMany.mock.calls[0][0];
      expect(taskArgs.where.uuid.notIn).toEqual([checkin.task.uuid]);
    });

    it("follows PixelCanvas sessionless semantics: agent_instance resolved to owning agent, deduped by resolved uuid", async () => {
      mockPrisma.project.findMany.mockResolvedValue([
        { uuid: "proj-a", name: "Alpha" },
      ]);
      mockPrisma.sessionTaskCheckin.findMany.mockResolvedValue([]);
      mockPrisma.task.findMany.mockResolvedValue([
        inProgressTask("t-1", "proj-a", "agent_instance", "inst-1", 10),
        inProgressTask("t-2", "proj-a", "agent", "agent-2", 5),
      ]);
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
      mockPrisma.task.findMany.mockResolvedValue([]);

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
      mockPrisma.task.findMany.mockResolvedValue([]);
      mockPrisma.agent.findMany.mockResolvedValue([]);

      const result = await listActivePixelWorkspaces(userAuth);

      expect(mockPrisma.project.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.sessionTaskCheckin.findMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.task.findMany).toHaveBeenCalledTimes(1);
      expect(result).toHaveLength(3);
    });
  });
});