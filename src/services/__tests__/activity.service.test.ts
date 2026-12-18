import { describe, it, expect, vi, beforeEach } from "vitest";

// ===== Prisma mock =====
const mockPrisma = vi.hoisted(() => ({
  activity: {
    create: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
  },
  project: { findFirst: vi.fn() },
  idea: { findMany: vi.fn() },
  task: { findMany: vi.fn() },
  proposal: { findMany: vi.fn() },
  document: { findMany: vi.fn() },
  documentWorkflowRun: { findMany: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

// ===== Event bus mock =====
const mockEventBus = vi.hoisted(() => ({
  emit: vi.fn(),
}));
vi.mock("@/lib/event-bus", () => ({ eventBus: mockEventBus }));

// ===== UUID resolver mock =====
const mockGetActorName = vi.fn();
vi.mock("@/lib/uuid-resolver", () => ({
  batchResolveActorIdentities: async (_companyUuid: string, actors: Array<{ type: string; uuid: string }>) => new Map(await Promise.all(actors.map(async actor => [`${actor.type}:${actor.uuid}`, { ...actor, name: await mockGetActorName(actor.type, actor.uuid) }] as const))),
  getActorName: (...args: unknown[]) => mockGetActorName(...args),
}));

import {
  listActivities,
  listActivitiesWithActorNames,
  createActivity,
  buildActivityWhere,
  getActivityFilterOptions,
} from "@/services/activity.service";

// ===== Helpers =====
const now = new Date("2026-03-13T00:00:00Z");
const companyUuid = "company-0000-0000-0000-000000000001";
const projectUuid = "project-0000-0000-0000-000000000001";
const targetUuid = "task-0000-0000-0000-000000000001";
const actorUuid = "user-0000-0000-0000-000000000001";
const activityUuid = "activity-0000-0000-0000-000000000001";

function makeActivity(overrides: Record<string, unknown> = {}) {
  return {
    uuid: activityUuid,
    companyUuid,
    projectUuid,
    targetType: "task",
    targetUuid,
    actorType: "user",
    actorUuid,
    action: "task_created",
    value: null,
    sessionUuid: null,
    sessionName: null,
    createdAt: now,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockGetActorName.mockResolvedValue("Test User");
});

// ===== listActivities =====
describe("listActivities", () => {
  it("should return paginated activities", async () => {
    const activity = makeActivity();
    mockPrisma.activity.findMany.mockResolvedValue([activity]);
    mockPrisma.activity.count.mockResolvedValue(1);

    const result = await listActivities({
      companyUuid,
      projectUuid,
      skip: 0,
      take: 20,
    });

    expect(result.activities).toHaveLength(1);
    expect(result.total).toBe(1);
    expect(result.activities[0].uuid).toBe(activityUuid);
    expect(result.activities[0].action).toBe("task_created");
  });

  it("should filter by targetType when provided", async () => {
    mockPrisma.activity.findMany.mockResolvedValue([]);
    mockPrisma.activity.count.mockResolvedValue(0);

    await listActivities({
      companyUuid,
      projectUuid,
      skip: 0,
      take: 20,
      targetType: "idea",
    });

    expect(mockPrisma.activity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ targetType: "idea" }),
      })
    );
  });

  it("should filter by targetUuid when provided", async () => {
    mockPrisma.activity.findMany.mockResolvedValue([]);
    mockPrisma.activity.count.mockResolvedValue(0);

    await listActivities({
      companyUuid,
      projectUuid,
      skip: 0,
      take: 20,
      targetUuid: "specific-uuid",
    });

    expect(mockPrisma.activity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ targetUuid: "specific-uuid" }),
      })
    );
  });

  it("should order by createdAt desc", async () => {
    mockPrisma.activity.findMany.mockResolvedValue([]);
    mockPrisma.activity.count.mockResolvedValue(0);

    await listActivities({
      companyUuid,
      projectUuid,
      skip: 0,
      take: 20,
    });

    expect(mockPrisma.activity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: { createdAt: "desc" },
      })
    );
  });

  it("should pass skip and take to prisma", async () => {
    mockPrisma.activity.findMany.mockResolvedValue([]);
    mockPrisma.activity.count.mockResolvedValue(0);

    await listActivities({
      companyUuid,
      projectUuid,
      skip: 10,
      take: 5,
    });

    expect(mockPrisma.activity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ skip: 10, take: 5 })
    );
  });
});

// ===== listActivities extended filters =====
describe("listActivities filters and scoping", () => {
  it("keeps legacy behavior (only company/project scope) when no new filters are passed", async () => {
    mockPrisma.activity.findMany.mockResolvedValue([]);
    mockPrisma.activity.count.mockResolvedValue(0);

    await listActivities({ companyUuid, projectUuid, skip: 0, take: 20 });

    expect(mockPrisma.activity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { companyUuid, projectUuid },
      })
    );
    expect(mockPrisma.activity.count).toHaveBeenCalledWith({
      where: { companyUuid, projectUuid },
    });
  });

  it("applies actor, action, target and date filters to both list and count", async () => {
    const fromDate = new Date("2026-12-01T00:00:00.000Z");
    const toDateExclusive = new Date("2026-12-18T00:00:00.000Z");
    mockPrisma.activity.findMany.mockResolvedValue([]);
    mockPrisma.activity.count.mockResolvedValue(7);

    const result = await listActivities({
      companyUuid,
      projectUuid,
      skip: 20,
      take: 10,
      targetType: "task",
      targetUuid,
      actorType: "agent",
      actorUuid: "agent-1",
      action: "task_status_changed",
      fromDate,
      toDateExclusive,
    });

    const expectedWhere = {
      companyUuid,
      projectUuid,
      targetType: "task",
      targetUuid,
      actorType: "agent",
      actorUuid: "agent-1",
      action: "task_status_changed",
      createdAt: { gte: fromDate, lt: toDateExclusive },
    };
    expect(mockPrisma.activity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expectedWhere,
        skip: 20,
        take: 10,
      })
    );
    expect(mockPrisma.activity.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(result.total).toBe(7);
  });

  it("supports each date boundary independently (inclusive from / exclusive to)", async () => {
    const fromDate = new Date("2026-12-01T00:00:00.000Z");
    const toDateExclusive = new Date("2026-12-18T00:00:00.000Z");
    mockPrisma.activity.findMany.mockResolvedValue([]);
    mockPrisma.activity.count.mockResolvedValue(0);

    await listActivities({ companyUuid, projectUuid, skip: 0, take: 20, fromDate });
    expect(mockPrisma.activity.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { companyUuid, projectUuid, createdAt: { gte: fromDate } } })
    );

    await listActivities({ companyUuid, projectUuid, skip: 0, take: 20, toDateExclusive });
    expect(mockPrisma.activity.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { companyUuid, projectUuid, createdAt: { lt: toDateExclusive } } })
    );
  });

  it("buildActivityWhere always keeps company + project scoping", () => {
    expect(
      buildActivityWhere({
        companyUuid,
        projectUuid,
        skip: 0,
        take: 20,
        actorType: "user",
        actorUuid: "user-1",
      })
    ).toEqual({
      companyUuid,
      projectUuid,
      actorType: "user",
      actorUuid: "user-1",
    });
  });
});

// ===== getActivityFilterOptions =====
describe("getActivityFilterOptions", () => {
  beforeEach(() => {
    mockPrisma.project.findFirst.mockResolvedValue(null);
    mockPrisma.idea.findMany.mockResolvedValue([]);
    mockPrisma.task.findMany.mockResolvedValue([]);
    mockPrisma.proposal.findMany.mockResolvedValue([]);
    mockPrisma.document.findMany.mockResolvedValue([]);
    mockPrisma.documentWorkflowRun.findMany.mockResolvedValue([]);
  });

  it("returns scoped distinct actors/actions and entities for the targetType", async () => {
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([
        { actorType: "user", actorUuid: "user-1" },
        { actorType: "agent", actorUuid: "agent-1" },
      ])
      .mockResolvedValueOnce([{ action: "task_created" }, { action: "task_status_changed" }]);
    mockGetActorName.mockImplementation(async (type: string, uuid: string) => `task-${type}-${uuid}`);
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "task-1", title: "Alpha task" },
      { uuid: "task-2", title: "Beta task" },
    ]);

    const result = await getActivityFilterOptions({
      companyUuid,
      projectUuid,
      targetType: "task",
      search: "task",
      actorLimit: 10,
      actionLimit: 10,
      entityLimit: 5,
    });

    // Actor distinct query is always scoped to company + project.
    expect(mockPrisma.activity.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: { companyUuid, projectUuid },
        distinct: ["actorType", "actorUuid"],
        take: 500,
      })
    );
    // Action distinct query scopes by company/project and applies search.
    expect(mockPrisma.activity.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          companyUuid,
          projectUuid,
          action: { contains: "task", mode: "insensitive" },
        },
        distinct: ["action"],
        take: 10,
      })
    );
    expect(mockPrisma.task.findMany).toHaveBeenCalledWith({
      where: {
        companyUuid,
        projectUuid,
        OR: [
          { title: { contains: "task", mode: "insensitive" } },
          { uuid: { contains: "task", mode: "insensitive" } },
        ],
      },
      select: { uuid: true, title: true },
      orderBy: { title: "asc" },
      take: 5,
    });
    expect(result.actors).toEqual([
      { actorType: "agent", actorUuid: "agent-1", name: "task-agent-agent-1" },
      { actorType: "user", actorUuid: "user-1", name: "task-user-user-1", avatarSeed: null },
    ]);
    expect(result.actions).toEqual(["task_created", "task_status_changed"]);
    expect(result.entities).toEqual([
      { uuid: "task-1", title: "Alpha task" },
      { uuid: "task-2", title: "Beta task" },
    ]);
  });

  it("matches entity options by UUID as well as title (PRD §8)", async () => {
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "6f1c2a9e-0000-4000-8000-000000000001", title: "Alpha task" },
    ]);

    const result = await getActivityFilterOptions({
      companyUuid,
      projectUuid,
      targetType: "task",
      search: "6f1c2a9e",
    });

    expect(mockPrisma.task.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { title: { contains: "6f1c2a9e", mode: "insensitive" } },
            { uuid: { contains: "6f1c2a9e", mode: "insensitive" } },
          ],
        }),
      }),
    );
    expect(result.entities).toEqual([
      { uuid: "6f1c2a9e-0000-4000-8000-000000000001", title: "Alpha task" },
    ]);
  });

  it("matches the current project by name or UUID", async () => {
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mockPrisma.project.findFirst.mockResolvedValue({ uuid: projectUuid, name: "Chorus" });

    const result = await getActivityFilterOptions({
      companyUuid,
      projectUuid,
      targetType: "project",
      search: projectUuid.slice(0, 7),
    });

    expect(mockPrisma.project.findFirst).toHaveBeenCalledWith({
      where: {
        uuid: projectUuid,
        companyUuid,
        OR: [
          { name: { contains: projectUuid.slice(0, 7), mode: "insensitive" } },
          { uuid: { contains: projectUuid.slice(0, 7), mode: "insensitive" } },
        ],
      },
      select: { uuid: true, name: true },
    });
    expect(result.entities).toEqual([{ uuid: projectUuid, title: "Chorus" }]);
  });

  it("keeps the documented shared-search contract across all three slices", async () => {
    // One term must narrow entities (title/UUID), actions (contains) and
    // resolved actor names — callers that only care about entities read just
    // the `entities` slice. See getActivityFilterOptions JSDoc.
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([
        { actorType: "user", actorUuid: "u-1" },
        { actorType: "agent", actorUuid: "a-1" },
      ])
      .mockResolvedValueOnce([{ action: "task_created" }]);
    mockGetActorName.mockImplementation(async (_type: string, uuid: string) =>
      ({ "u-1": "Alice", "a-1": "Bob" }[uuid] ?? "Unknown")
    );
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "task-1", title: "ali follow-up" },
    ]);

    const result = await getActivityFilterOptions({
      companyUuid,
      projectUuid,
      targetType: "task",
      search: "ali",
    });

    expect(result.actors).toEqual([
      { actorType: "user", actorUuid: "u-1", name: "Alice", avatarSeed: null },
    ]);
    expect(result.actions).toEqual(["task_created"]);
    expect(result.entities).toEqual([{ uuid: "task-1", title: "ali follow-up" }]);
  });

  it("filters actors by resolved name search and caps results", async () => {
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([
        { actorType: "user", actorUuid: "u-1" },
        { actorType: "user", actorUuid: "u-2" },
        { actorType: "agent", actorUuid: "a-1" },
      ])
      .mockResolvedValueOnce([]);
    mockGetActorName.mockImplementation(async (_type: string, uuid: string) =>
      ({ "u-1": "Alice", "u-2": "Alicia", "a-1": "Bob" }[uuid] ?? "Unknown")
    );

    const result = await getActivityFilterOptions({
      companyUuid,
      projectUuid,
      search: "ali",
      actorLimit: 1,
    });

    expect(result.actors).toEqual([
      { actorType: "user", actorUuid: "u-1", name: "Alice", avatarSeed: null },
    ]);
    expect(result.entities).toEqual([]);
  });

  it("clamps limits and only queries entity models for valid target types", async () => {
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mockPrisma.idea.findMany.mockResolvedValue([]);

    await getActivityFilterOptions({
      companyUuid,
      projectUuid,
      targetType: "idea",
      actorLimit: 0,
      actionLimit: 999,
      entityLimit: -5,
    });

    expect(mockPrisma.activity.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ take: 100 })
    );
    expect(mockPrisma.idea.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 1 })
    );
    expect(mockPrisma.task.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ["proposal", () => mockPrisma.proposal.findMany],
    ["document", () => mockPrisma.document.findMany],
  ] as const)("queries scoped entity options for targetType=%s", async (targetType, getModel) => {
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    getModel().mockResolvedValue([{ uuid: `${targetType}-1`, title: "Title" }]);

    const result = await getActivityFilterOptions({ companyUuid, projectUuid, targetType });

    expect(getModel()).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { companyUuid, projectUuid },
        take: 100,
      })
    );
    expect(result.entities).toEqual([{ uuid: `${targetType}-1`, title: "Title" }]);
  });

  it("returns the current project only for targetType=project", async () => {
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mockPrisma.project.findFirst.mockResolvedValue({ uuid: projectUuid, name: "Chorus" });

    const result = await getActivityFilterOptions({
      companyUuid,
      projectUuid,
      targetType: "project",
      search: "cho",
    });

    expect(mockPrisma.project.findFirst).toHaveBeenCalledWith({
      where: {
        uuid: projectUuid,
        companyUuid,
        OR: [
          { name: { contains: "cho", mode: "insensitive" } },
          { uuid: { contains: "cho", mode: "insensitive" } },
        ],
      },
      select: { uuid: true, name: true },
    });
    expect(result.entities).toEqual([{ uuid: projectUuid, title: "Chorus" }]);
  });

  it("does not query entity models when targetType is omitted or invalid", async () => {
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    const result = await getActivityFilterOptions({
      companyUuid,
      projectUuid,
      targetType: "bogus" as never,
    });

    expect(result).toEqual({ actors: [], actions: [], entities: [] });
    expect(mockPrisma.idea.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.task.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.proposal.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.document.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.documentWorkflowRun.findMany).not.toHaveBeenCalled();
    expect(mockPrisma.project.findFirst).not.toHaveBeenCalled();
  });

  it("returns document workflow run options titled by the linked document", async () => {
    mockPrisma.activity.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);
    mockPrisma.documentWorkflowRun.findMany.mockResolvedValue([
      { uuid: "run-1", documentUuid: "doc-1" },
      { uuid: "run-2", documentUuid: "doc-missing" },
    ]);
    mockPrisma.document.findMany.mockResolvedValue([
      { uuid: "doc-1", title: "Tech design spec" },
    ]);

    const result = await getActivityFilterOptions({
      companyUuid,
      projectUuid,
      targetType: "document_workflow_run",
    });

    expect(mockPrisma.documentWorkflowRun.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { companyUuid, projectUuid },
        take: 100,
      })
    );
    expect(result.entities).toEqual([
      { uuid: "run-1", title: "Tech design spec" },
      { uuid: "run-2", title: "Workflow run run-2" },
    ]);
  });
});

// ===== listActivitiesWithActorNames =====
describe("listActivitiesWithActorNames", () => {
  it("should resolve actor names and format response", async () => {
    const activity = makeActivity();
    mockPrisma.activity.findMany.mockResolvedValue([activity]);
    mockPrisma.activity.count.mockResolvedValue(1);
    mockGetActorName.mockResolvedValue("John Doe");

    const result = await listActivitiesWithActorNames({
      companyUuid,
      projectUuid,
      skip: 0,
      take: 20,
    });

    expect(result.activities).toHaveLength(1);
    expect(result.activities[0].actorName).toBe("John Doe");
    expect(result.activities[0].createdAt).toBe(now.toISOString());
    expect(mockGetActorName).toHaveBeenCalledWith("user", actorUuid);
  });

  it("should use 'Unknown' when actor name is null", async () => {
    const activity = makeActivity();
    mockPrisma.activity.findMany.mockResolvedValue([activity]);
    mockPrisma.activity.count.mockResolvedValue(1);
    mockGetActorName.mockResolvedValue(null);

    const result = await listActivitiesWithActorNames({
      companyUuid,
      projectUuid,
      skip: 0,
      take: 20,
    });

    expect(result.activities[0].actorName).toBe("Unknown");
  });

  it("should include session info when present", async () => {
    const activity = makeActivity({
      sessionUuid: "session-123",
      sessionName: "test-session",
    });
    mockPrisma.activity.findMany.mockResolvedValue([activity]);
    mockPrisma.activity.count.mockResolvedValue(1);

    const result = await listActivitiesWithActorNames({
      companyUuid,
      projectUuid,
      skip: 0,
      take: 20,
    });

    expect(result.activities[0].sessionUuid).toBe("session-123");
    expect(result.activities[0].sessionName).toBe("test-session");
  });

  it("should batch resolve multiple actor names", async () => {
    const activities = [
      makeActivity({ uuid: "act-1", actorUuid: "user-1" }),
      makeActivity({ uuid: "act-2", actorUuid: "user-2" }),
      makeActivity({ uuid: "act-3", actorUuid: "agent-1", actorType: "agent" }),
    ];
    mockPrisma.activity.findMany.mockResolvedValue(activities);
    mockPrisma.activity.count.mockResolvedValue(3);
    mockGetActorName.mockImplementation((type, uuid) =>
      Promise.resolve(`${type}-${uuid}`)
    );

    const result = await listActivitiesWithActorNames({
      companyUuid,
      projectUuid,
      skip: 0,
      take: 20,
    });

    expect(result.activities).toHaveLength(3);
    expect(mockGetActorName).toHaveBeenCalledTimes(3);
    expect(result.activities[0].actorName).toBe("user-user-1");
    expect(result.activities[2].actorName).toBe("agent-agent-1");
  });
});

// ===== createActivity =====
describe("createActivity", () => {
  it("should create activity and emit event", async () => {
    const activity = makeActivity();
    mockPrisma.activity.create.mockResolvedValue(activity);

    const result = await createActivity({
      companyUuid,
      projectUuid,
      targetType: "task",
      targetUuid,
      actorType: "user",
      actorUuid,
      action: "task_created",
    });

    expect(result.uuid).toBe(activityUuid);
    expect(mockPrisma.activity.create).toHaveBeenCalledWith({
      data: {
        companyUuid,
        projectUuid,
        targetType: "task",
        targetUuid,
        actorType: "user",
        actorUuid,
        action: "task_created",
        value: undefined,
        sessionUuid: undefined,
        sessionName: undefined,
      },
    });
    expect(mockEventBus.emit).toHaveBeenCalledWith(
      "activity",
      expect.objectContaining({
        companyUuid,
        projectUuid,
        targetType: "task",
        targetUuid,
        action: "task_created",
        uuid: activityUuid,
      })
    );
  });

  it("should handle value parameter", async () => {
    const activity = makeActivity({ value: { status: "done" } });
    mockPrisma.activity.create.mockResolvedValue(activity);

    await createActivity({
      companyUuid,
      projectUuid,
      targetType: "task",
      targetUuid,
      actorType: "user",
      actorUuid,
      action: "task_updated",
      value: { status: "done" },
    });

    expect(mockPrisma.activity.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          value: { status: "done" },
        }),
      })
    );
  });

  it("should handle session info", async () => {
    const activity = makeActivity({
      sessionUuid: "session-123",
      sessionName: "worker-1",
    });
    mockPrisma.activity.create.mockResolvedValue(activity);

    await createActivity({
      companyUuid,
      projectUuid,
      targetType: "task",
      targetUuid,
      actorType: "agent",
      actorUuid,
      action: "task_claimed",
      sessionUuid: "session-123",
      sessionName: "worker-1",
    });

    expect(mockPrisma.activity.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          sessionUuid: "session-123",
          sessionName: "worker-1",
        }),
      })
    );
  });

  it("should convert null value to undefined", async () => {
    const activity = makeActivity();
    mockPrisma.activity.create.mockResolvedValue(activity);

    await createActivity({
      companyUuid,
      projectUuid,
      targetType: "idea",
      targetUuid,
      actorType: "user",
      actorUuid,
      action: "idea_created",
      value: null,
    });

    expect(mockPrisma.activity.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          value: undefined,
        }),
      })
    );
  });

  it("should support different target types", async () => {
    const targetTypes = ["idea", "task", "proposal", "document"] as const;

    for (const targetType of targetTypes) {
      const activity = makeActivity({ targetType });
      mockPrisma.activity.create.mockResolvedValue(activity);

      await createActivity({
        companyUuid,
        projectUuid,
        targetType,
        targetUuid,
        actorType: "user",
        actorUuid,
        action: `${targetType}_created`,
      });

      expect(mockPrisma.activity.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ targetType }),
        })
      );
    }
  });
});
