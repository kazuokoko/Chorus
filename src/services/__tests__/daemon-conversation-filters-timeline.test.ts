// Tests cho bộ lọc danh sách hội thoại và timeline tìm kiếm/phân trang.
// Conversation-list filter and timeline search/pagination service tests.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mockPrisma = vi.hoisted(() => {
  const client = {
    daemonSession: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      upsert: vi.fn(),
    },
    daemonSessionTurn: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
    daemonTranscriptMessage: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
    },
    daemonToolEvent: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
      deleteMany: vi.fn(),
    },
    daemonConnection: { findFirst: vi.fn(), findMany: vi.fn() },
    daemonExecution: { findFirst: vi.fn(), findMany: vi.fn() },
    notification: { findFirst: vi.fn() },
    idea: { findMany: vi.fn() },
    task: { findMany: vi.fn() },
    proposal: { findMany: vi.fn() },
    document: { findMany: vi.fn() },
  } as Record<string, any>;
  client.$transaction = vi.fn(async (operation: unknown) =>
    typeof operation === "function"
      ? operation(client)
      : Promise.all(operation as Array<Promise<unknown>>),
  );
  return client;
});
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const mockLogger = vi.hoisted(() => ({
  error: vi.fn(),
  warn: vi.fn(),
  info: vi.fn(),
  debug: vi.fn(),
  child: vi.fn(),
}));
mockLogger.child = vi.fn(() => mockLogger);
vi.mock("@/lib/logger", () => ({ default: mockLogger }));

const mockEventBus = vi.hoisted(() => ({ emit: vi.fn() }));
vi.mock("@/lib/event-bus", () => ({ eventBus: mockEventBus }));

const mockResolveDirectIdeaUuid = vi.hoisted(() => vi.fn());
vi.mock("@/services/lineage.service", () => ({
  resolveDirectIdeaUuid: mockResolveDirectIdeaUuid,
}));

vi.mock("@/services/daemon-connection.service", () => ({
  STALE_THRESHOLD_MS: 90_000,
}));

const { mockCanAccessProject, mockEntityProject } = vi.hoisted(() => ({
  mockCanAccessProject: vi.fn(async () => true),
  mockEntityProject: vi.fn(async (): Promise<string | null> => "project-1"),
}));
vi.mock("@/services/project-access.service", () => ({
  canActorAccessProject: mockCanAccessProject,
  resolveEntityProjectUuid: mockEntityProject,
}));

import {
  getVisibleSessions,
  getSessionsPageForAgent,
  getSessionTimeline,
  DEFAULT_SESSION_PAGE,
  DEFAULT_TIMELINE_PAGE,
  MAX_TIMELINE_PAGE,
  TIMELINE_TYPES,
} from "@/services/daemon-session.service";

const companyUuid = "company-0000-0000-0000-000000000001";
const otherCompanyUuid = "company-0000-0000-0000-000000000002";
const agentUuid = "agent-0000-0000-0000-000000000001";
const ownerUuid = "owner-0000-0000-0000-000000000001";
const sessionUuid = "sess-0000-0000-0000-000000000001";
const userAuth = { type: "user", companyUuid, actorUuid: ownerUuid };
const agentAuth = { type: "agent", companyUuid, actorUuid: agentUuid };

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    uuid: sessionUuid,
    companyUuid,
    agentUuid,
    agent: { ownerUuid },
    sessionId: "idea-1",
    backendSessionId: null,
    directIdeaUuid: "idea-1",
    originConnectionUuid: "conn-1",
    cliLeaseHolder: null,
    cliLeaseExpiresAt: null,
    status: "active",
    title: null,
    lastTurnAt: new Date("2026-06-15T03:00:00.000Z"),
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheCreationTokens: 0,
    createdAt: new Date("2026-06-15T03:00:00.000Z"),
    updatedAt: new Date("2026-06-15T03:00:00.000Z"),
    ...overrides,
  };
}

function turnRow(overrides: Record<string, unknown> = {}) {
  return {
    uuid: "turn-1",
    sessionUuid,
    seq: 1,
    trigger: "task_assigned",
    promptText: null,
    status: "ended",
    interruptedReason: null,
    relayError: null,
    wakeError: null,
    startedAt: new Date("2026-06-15T03:00:01.000Z"),
    endedAt: new Date("2026-06-15T03:00:05.000Z"),
    createdAt: new Date("2026-06-15T03:00:00.000Z"),
    ...overrides,
  };
}

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    uuid: "msg-1",
    turnUuid: "turn-1",
    role: "user",
    text: "Run the tests",
    seq: 1,
    createdAt: new Date("2026-06-15T03:00:02.000Z"),
    ...overrides,
  };
}

function toolRow(overrides: Record<string, unknown> = {}) {
  return {
    uuid: "tool-1",
    turnUuid: "turn-1",
    callId: "call-1",
    name: "Bash",
    input: "npm test",
    output: "5 passed",
    status: "completed",
    seq: 3,
    createdAt: new Date("2026-06-15T03:00:04.000Z"),
    updatedAt: new Date("2026-06-15T03:00:04.000Z"),
    ...overrides,
  };
}

function resetMocks() {
  vi.clearAllMocks();
  mockPrisma.daemonSession.findFirst.mockResolvedValue(sessionRow());
  mockPrisma.daemonSession.findMany.mockResolvedValue([]);
  mockPrisma.daemonSessionTurn.findFirst.mockResolvedValue(null);
  mockPrisma.daemonSessionTurn.findMany.mockResolvedValue([]);
  mockPrisma.daemonSessionTurn.findUnique.mockResolvedValue(null);
  mockPrisma.daemonSessionTurn.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.daemonTranscriptMessage.findMany.mockResolvedValue([]);
  mockPrisma.daemonTranscriptMessage.findFirst.mockResolvedValue(null);
  mockPrisma.daemonTranscriptMessage.count.mockResolvedValue(0);
  mockPrisma.daemonToolEvent.findMany.mockResolvedValue([]);
  mockPrisma.daemonToolEvent.findFirst.mockResolvedValue(null);
  mockPrisma.daemonToolEvent.count.mockResolvedValue(0);
  mockPrisma.daemonConnection.findFirst.mockResolvedValue(null);
  mockPrisma.daemonConnection.findMany.mockResolvedValue([]);
  mockPrisma.notification.findFirst.mockResolvedValue(null);
  mockPrisma.idea.findMany.mockResolvedValue([]);
  mockPrisma.task.findMany.mockResolvedValue([]);
  mockPrisma.proposal.findMany.mockResolvedValue([]);
  mockPrisma.document.findMany.mockResolvedValue([]);
}

beforeEach(resetMocks);

describe("conversation list filters", () => {
  it("keeps the exact owner+company query when no filters are passed", async () => {
    await getVisibleSessions(userAuth);
    expect(mockPrisma.daemonSession.findMany.mock.calls[0][0]).toEqual({
      where: { companyUuid, agent: { ownerUuid } },
      orderBy: { lastTurnAt: "desc" },
      include: expect.any(Object),
    });
    expect(mockPrisma.idea.findMany).not.toHaveBeenCalled();
  });

  it("idea filter matches directIdeaUuid or idea anchors under owner scope", async () => {
    await getVisibleSessions(userAuth, { ideaUuid: "idea-9" });
    const where = mockPrisma.daemonSession.findMany.mock.calls[0][0].where;
    expect(where.companyUuid).toBe(companyUuid);
    expect(where.agent).toEqual({ ownerUuid });
    expect(where.AND).toEqual([
      {
        OR: [
          { directIdeaUuid: "idea-9" },
          { sessionId: { in: ["idea-9", "review:idea:idea-9"] } },
        ],
      },
    ]);
  });

  it("task filter matches bare/task/review:task anchors", async () => {
    await getVisibleSessions(agentAuth, { taskUuid: "task-7" });
    const where = mockPrisma.daemonSession.findMany.mock.calls[0][0].where;
    expect(where.agentUuid).toBe(agentUuid);
    expect(where.AND).toEqual([
      {
        sessionId: {
          in: ["task-7", "task:task-7", "review:task:task-7"],
        },
      },
    ]);
  });

  it("proposal filter includes proposal anchors and its task conversations", async () => {
    mockPrisma.task.findMany.mockResolvedValue([{ uuid: "task-1" }, { uuid: "task-2" }]);
    await getVisibleSessions(userAuth, { proposalUuid: "prop-1" });
    expect(mockPrisma.task.findMany).toHaveBeenCalledWith({
      where: { companyUuid, proposalUuid: "prop-1" },
      select: { uuid: true },
    });
    const where = mockPrisma.daemonSession.findMany.mock.calls[0][0].where;
    expect(where.AND).toEqual([
      {
        sessionId: {
          in: [
            "prop-1",
            "review:proposal:prop-1",
            "task-1",
            "task:task-1",
            "review:task:task-1",
            "task-2",
            "task:task-2",
            "review:task:task-2",
          ],
        },
      },
    ]);
  });

  it("project filter resolves project entities company-scoped and matches their session anchors", async () => {
    mockPrisma.idea.findMany.mockResolvedValue([{ uuid: "idea-1" }]);
    mockPrisma.task.findMany.mockResolvedValue([{ uuid: "task-1" }]);
    mockPrisma.proposal.findMany.mockResolvedValue([{ uuid: "prop-1" }]);
    mockPrisma.document.findMany.mockResolvedValue([{ uuid: "doc-1" }]);
    await getVisibleSessions(userAuth, { projectUuid: "proj-1" });
    expect(mockPrisma.idea.findMany).toHaveBeenCalledWith({
      where: { companyUuid, projectUuid: "proj-1" },
      select: { uuid: true },
    });
    expect(mockPrisma.task.findMany).toHaveBeenCalledWith({
      where: { companyUuid, projectUuid: "proj-1" },
      select: { uuid: true },
    });
    expect(mockPrisma.proposal.findMany).toHaveBeenCalledWith({
      where: { companyUuid, projectUuid: "proj-1" },
      select: { uuid: true },
    });
    expect(mockPrisma.document.findMany).toHaveBeenCalledWith({
      where: { companyUuid, projectUuid: "proj-1" },
      select: { uuid: true },
    });
    const condition = mockPrisma.daemonSession.findMany.mock.calls[0][0].where.AND[0];
    expect(condition.OR[0]).toEqual({ directIdeaUuid: { in: ["idea-1"] } });
    expect(condition.OR[1].sessionId.in).toEqual(
      expect.arrayContaining([
        "idea-1",
        "review:idea:idea-1",
        "task-1",
        "task:task-1",
        "review:task:task-1",
        "prop-1",
        "review:proposal:prop-1",
        "doc-1",
        "document:doc-1",
      ]),
    );
  });

  it("actor filter matches session agent or turns triggered by that actor", async () => {
    await getVisibleSessions(userAuth, { actorUuid: "user-9" });
    const condition = mockPrisma.daemonSession.findMany.mock.calls[0][0].where.AND[0];
    expect(condition.OR[0]).toEqual({ agentUuid: "user-9" });
    expect(condition.OR).toEqual(
      expect.arrayContaining([
        { turns: { some: { wakeNotification: { actorUuid: "user-9" } } } },
        {
          turns: {
            some: {
              wakeContext: {
                path: ["notification", "actorUuid"],
                equals: "user-9",
              },
            },
          },
        },
      ]),
    );
  });

  it("from/to filters lastTurnAt as [from, to) and composes with per-agent paging", async () => {
    const fromDate = new Date("2026-06-01T00:00:00.000Z");
    const toDateExclusive = new Date("2026-06-16T00:00:00.000Z");
    await getSessionsPageForAgent(userAuth, agentUuid, {
      limit: 5,
      before: "sess-old",
      fromDate,
      toDateExclusive,
    });
    const arg = mockPrisma.daemonSession.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({
      companyUuid,
      agent: { ownerUuid },
      agentUuid,
      AND: [{ lastTurnAt: { gte: fromDate, lt: toDateExclusive } }],
    });
    expect(arg.take).toBe(6);
    expect(arg.cursor).toEqual({ uuid: "sess-old" });
    expect(arg.skip).toBe(1);
  });

  it("defaults still work when paging with no filters", async () => {
    await getSessionsPageForAgent(userAuth, agentUuid);
    const arg = mockPrisma.daemonSession.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ companyUuid, agent: { ownerUuid }, agentUuid });
    expect(arg.take).toBe(DEFAULT_SESSION_PAGE + 1);
  });
});

describe("getSessionTimeline", () => {
  const baseTurns = () => [
    turnRow({
      uuid: "turn-1",
      seq: 1,
      trigger: "task_assigned",
      status: "ended",
      startedAt: new Date("2026-06-15T03:00:01.000Z"),
      endedAt: new Date("2026-06-15T03:00:05.000Z"),
      createdAt: new Date("2026-06-15T03:00:00.000Z"),
    }),
    turnRow({
      uuid: "turn-2",
      seq: 2,
      trigger: "human_instruction",
      promptText: "Fix the bug now",
      status: "running",
      startedAt: new Date("2026-06-15T03:01:01.000Z"),
      endedAt: null,
      createdAt: new Date("2026-06-15T03:01:00.000Z"),
    }),
  ];
  const baseMessages = () => [
    messageRow({
      uuid: "msg-1",
      turnUuid: "turn-1",
      role: "user",
      text: "Run the tests",
      seq: 1,
      createdAt: new Date("2026-06-15T03:00:02.000Z"),
    }),
    messageRow({
      uuid: "msg-2",
      turnUuid: "turn-1",
      role: "assistant",
      text: "Tests pass on bug",
      seq: 2,
      createdAt: new Date("2026-06-15T03:00:03.000Z"),
    }),
  ];
  const baseTools = () => [
    toolRow({
      uuid: "tool-1",
      turnUuid: "turn-1",
      callId: "call-1",
      name: "Bash",
      input: "npm test",
      output: "5 passed",
      seq: 3,
      createdAt: new Date("2026-06-15T03:00:04.000Z"),
      updatedAt: new Date("2026-06-15T03:00:04.000Z"),
    }),
  ];

  function setupTimeline(opts: {
    turns?: unknown[];
    messages?: unknown[];
    tools?: unknown[];
  } = {}) {
    const turns = opts.turns ?? baseTurns();
    const messages = opts.messages ?? baseMessages();
    const tools = opts.tools ?? baseTools();
    mockPrisma.daemonSessionTurn.findMany.mockImplementation(async (args: any) =>
      args?.where?.status === "running" ? [] : turns,
    );
    mockPrisma.daemonTranscriptMessage.findMany.mockResolvedValue(messages);
    mockPrisma.daemonToolEvent.findMany.mockResolvedValue(tools);
  }

  it("returns 404-equivalent null (non-disclosure) for a non-visible session", async () => {
    mockPrisma.daemonSession.findFirst.mockResolvedValue(null);
    expect(await getSessionTimeline(userAuth, sessionUuid)).toBeNull();
    expect(mockPrisma.daemonSessionTurn.findMany).not.toHaveBeenCalled();
  });

  it("applies the owner/company fence and builds a unified ordered timeline using the shared seq", async () => {
    setupTimeline();
    const page = await getSessionTimeline(userAuth, sessionUuid);
    expect(mockPrisma.daemonSession.findFirst.mock.calls[0][0].where).toEqual({
      uuid: sessionUuid,
      companyUuid,
      agent: { ownerUuid },
    });
    expect(page).not.toBeNull();
    expect(page!.events.map((e) => e.id)).toEqual([
      "status:turn-1:queued",
      "status:turn-1:started",
      "msg-1",
      "msg-2",
      "tool-1",
      "status:turn-1:terminal",
      "status:turn-2:queued",
      "synthetic:turn-2",
      "status:turn-2:started",
    ]);
    expect(page!.events.map((e) => e.type)).toEqual([
      "status",
      "status",
      "user",
      "assistant",
      "tool",
      "status",
      "status",
      "user",
      "status",
    ]);
    const toolEvent = page!.events.find((e) => e.id === "tool-1")!;
    expect(toolEvent.seq).toBe(3);
    expect(toolEvent.toolEvent).toMatchObject({
      callId: "call-1",
      name: "Bash",
      input: "npm test",
      output: "5 passed",
      status: "completed",
      seq: 3,
    });
    expect(page!.events.find((e) => e.id === "synthetic:turn-2")!.message).toMatchObject({
      role: "user",
      text: "Fix the bug now",
      seq: 0,
    });
    expect(page!.hasMore).toBe(false);
    expect(page!.hasNewer).toBe(false);
    expect(page!.totalEvents).toBe(9);
    expect(page!.types).toEqual([...TIMELINE_TYPES]);
  });

  it("AGENT-KEY caller gets self scope in the session lookup", async () => {
    setupTimeline();
    await getSessionTimeline(agentAuth, sessionUuid);
    expect(mockPrisma.daemonSession.findFirst.mock.calls[0][0].where).toEqual({
      uuid: sessionUuid,
      companyUuid,
      agentUuid,
    });
  });

  it("filters by type and only queries the matching sources", async () => {
    setupTimeline();
    const page = await getSessionTimeline(userAuth, sessionUuid, { types: ["tool"] });
    expect(page!.events.map((e) => e.id)).toEqual(["tool-1"]);
    expect(mockPrisma.daemonTranscriptMessage.findMany).not.toHaveBeenCalled();
    expect(page!.types).toEqual(["tool"]);

    mockPrisma.daemonTranscriptMessage.findMany.mockClear();
    mockPrisma.daemonToolEvent.findMany.mockClear();
    setupTimeline();
    const textOnly = await getSessionTimeline(userAuth, sessionUuid, {
      types: ["user", "assistant"],
    });
    expect(mockPrisma.daemonToolEvent.findMany).not.toHaveBeenCalled();
    expect(textOnly!.events.every((e) => e.type === "user" || e.type === "assistant")).toBe(true);
  });

  it("q search uses Prisma contains + mode insensitive, returns match offsets and event ids", async () => {
    setupTimeline();
    const page = await getSessionTimeline(userAuth, sessionUuid, { q: "  TEST  " });
    const messageQuery = mockPrisma.daemonTranscriptMessage.findMany.mock.calls[0][0];
    expect(messageQuery.where).toEqual({
      turn: { sessionUuid },
      text: { contains: "TEST", mode: "insensitive" },
    });
    const toolQuery = mockPrisma.daemonToolEvent.findMany.mock.calls[0][0];
    expect(toolQuery.where.turn).toEqual({ sessionUuid });
    expect(toolQuery.where.OR).toEqual([
      { name: { contains: "TEST", mode: "insensitive" } },
      { input: { contains: "TEST", mode: "insensitive" } },
      { output: { contains: "TEST", mode: "insensitive" } },
    ]);
    expect(page!.query).toBe("TEST");
    expect(page!.events.map((e) => e.id)).toEqual(["msg-1", "msg-2", "tool-1"]);
    expect(page!.events.find((e) => e.id === "msg-1")!.matches).toEqual([
      { field: "message.text", offset: 8, length: 4 },
    ]);
    expect(page!.events.find((e) => e.id === "msg-2")!.matches).toEqual([
      { field: "message.text", offset: 0, length: 4 },
    ]);
    expect(page!.events.find((e) => e.id === "tool-1")!.matches).toContainEqual({
      field: "toolEvent.input",
      offset: 4,
      length: 4,
    });
    expect(page!.matches).toContainEqual({
      eventId: "msg-1",
      field: "message.text",
      offset: 8,
      length: 4,
    });
    expect(page!.totalMatches).toBe(3);
  });

  it("q also searches synthesized prompt text and turn errors", async () => {
    const wakeError = {
      kind: "startup",
      source: "codex",
      message: "Executable missing",
      details: "Check local installation",
      exitCode: null,
      signal: null,
    };
    setupTimeline({
      turns: [
        turnRow({
          uuid: "turn-1",
          seq: 1,
          status: "interrupted",
          interruptedReason: "crash",
          wakeError,
          relayError: "relay upload failed",
          startedAt: new Date("2026-06-15T03:00:01.000Z"),
          endedAt: new Date("2026-06-15T03:00:05.000Z"),
          createdAt: new Date("2026-06-15T03:00:00.000Z"),
        }),
        turnRow({
          uuid: "turn-2",
          seq: 2,
          trigger: "human_instruction",
          promptText: "Fix the bug now",
          status: "running",
          startedAt: null,
          endedAt: null,
          createdAt: new Date("2026-06-15T03:01:00.000Z"),
        }),
      ],
      messages: [],
      tools: [],
    });
    const page = await getSessionTimeline(userAuth, sessionUuid, { q: "bug now" });
    expect(page!.events.map((e) => e.id)).toEqual(["synthetic:turn-2"]);
    expect(page!.events[0].matches).toEqual([
      { field: "message.text", offset: 8, length: 7 },
    ]);
    expect(page!.matches).toEqual([
      { eventId: "synthetic:turn-2", field: "message.text", offset: 8, length: 7 },
    ]);

    const errors = await getSessionTimeline(userAuth, sessionUuid, { q: "relay", types: ["error"] });
    expect(errors!.events.map((e) => e.id)).toEqual(["error:turn-1:relay"]);
    expect(errors!.events[0]).toMatchObject({
      type: "error",
      errorKind: "relay_error",
      text: "relay upload failed",
    });

    const allErrors = await getSessionTimeline(userAuth, sessionUuid, { types: ["error"] });
    expect(allErrors!.events.map((e) => e.id)).toEqual([
      "error:turn-1:interrupted",
      "error:turn-1:relay",
      "error:turn-1:wake",
    ]);
    expect(allErrors!.events[0].matches).toBeUndefined();
  });

  it("paginates newest page first and walks older/newer pages with cursors", async () => {
    setupTimeline();
    const latest = await getSessionTimeline(userAuth, sessionUuid, { limit: 2 });
    expect(latest!.events.map((e) => e.id)).toEqual([
      "synthetic:turn-2",
      "status:turn-2:started",
    ]);
    expect(latest!.hasMore).toBe(true);
    expect(latest!.hasNewer).toBe(false);
    expect(latest!.nextCursor).not.toBeNull();
    expect(latest!.prevCursor).toBeNull();

    const older = await getSessionTimeline(userAuth, sessionUuid, {
      limit: 2,
      before: latest!.nextCursor,
    });
    expect(older!.events.map((e) => e.id)).toEqual([
      "status:turn-1:terminal",
      "status:turn-2:queued",
    ]);
    expect(older!.hasMore).toBe(true);
    expect(older!.hasNewer).toBe(true);
    expect(older!.prevCursor).not.toBeNull();

    const newer = await getSessionTimeline(userAuth, sessionUuid, {
      limit: 2,
      after: older!.prevCursor,
    });
    expect(newer!.events.map((e) => e.id)).toEqual([
      "synthetic:turn-2",
      "status:turn-2:started",
    ]);
    expect(newer!.hasMore).toBe(true);
    expect(newer!.hasNewer).toBe(false);

    // Tampered cursors fall back to the newest page rather than throwing.
    const fallback = await getSessionTimeline(userAuth, sessionUuid, {
      limit: 2,
      before: "not-a-valid-cursor",
    });
    expect(fallback!.events.map((e) => e.id)).toEqual([
      "synthetic:turn-2",
      "status:turn-2:started",
    ]);
  });

  it("clamps limit to 1..MAX_TIMELINE_PAGE and defaults to DEFAULT_TIMELINE_PAGE", async () => {
    setupTimeline();
    expect(DEFAULT_TIMELINE_PAGE).toBe(50);
    expect(MAX_TIMELINE_PAGE).toBe(200);
    const clamped = await getSessionTimeline(userAuth, sessionUuid, { limit: 9999 });
    expect(clamped!.events).toHaveLength(9);
    const one = await getSessionTimeline(userAuth, sessionUuid, { limit: 0 });
    expect(one!.events).toHaveLength(1);
    expect(one!.events[0].id).toBe("status:turn-2:started");
  });

  it("filters events by createdAt with a half-open [from, to) range", async () => {
    setupTimeline();
    const page = await getSessionTimeline(userAuth, sessionUuid, {
      fromDate: new Date("2026-06-15T03:00:03.000Z"),
      toDateExclusive: new Date("2026-06-15T03:01:00.000Z"),
    });
    expect(page!.events.map((e) => e.id)).toEqual([
      "msg-2",
      "tool-1",
      "status:turn-1:terminal",
    ]);
    expect(page!.events.every((e) => {
      const t = Date.parse(e.createdAt);
      return t >= Date.parse("2026-06-15T03:00:03.000Z") && t < Date.parse("2026-06-15T03:01:00.000Z");
    })).toBe(true);
  });

  it("propagates query errors (does not swallow to empty)", async () => {
    setupTimeline();
    mockPrisma.daemonTranscriptMessage.findMany.mockRejectedValue(new Error("db down"));
    await expect(getSessionTimeline(userAuth, sessionUuid)).rejects.toThrow("db down");
  });
});
