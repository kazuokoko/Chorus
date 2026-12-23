import { describe, it, expect, vi, beforeEach } from "vitest";

// ===== Prisma mock =====
const mockPrisma = vi.hoisted(() => {
  const db = {
    workflowTemplate: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    workflowStatus: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
    },
    workflowTransition: {
      findMany: vi.fn(),
      create: vi.fn(),
    },
    projectWorkflowConfig: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    workflowStatusAgentBinding: {
      findMany: vi.fn(),
      update: vi.fn(),
    },
    workflowAutomationCircuit: {
      upsert: vi.fn(),
    },
    task: {
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  // Transactions execute the callback with the same mock client.
  db.$transaction.mockImplementation((fn: (tx: typeof db) => unknown) => fn(db));
  return db;
});
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

import {
  AUTOMATION_MODES,
  DEFAULT_AUTOMATION_MAX_CONSECUTIVE,
  DEFAULT_WORKFLOW_STATUSES,
  DEFAULT_WORKFLOW_TRANSITIONS,
  MAX_AUTOMATION_MAX_CONSECUTIVE,
  MIN_AUTOMATION_MAX_CONSECUTIVE,
  WorkflowValidationError,
  backfillProjectTaskWorkflowStatuses,
  clampAutomationMaxConsecutive,
  coreStatusToLifecycleCategory,
  ensureCompanyDefaultTemplate,
  ensureProjectWorkflowConfig,
  getEffectiveWorkflow,
  getOrCreateAutomationCircuit,
  isAutomationPaused,
  lazyResolveTaskWorkflowStatus,
  lifecycleCategoryDefaultCoreStatus,
  materializeProjectOverride,
  resolveWorkflowStatusForLifecycleCategory,
  validateBindingTargets,
  validateWorkflowGraph,
  validateWorkflowKey,
} from "@/services/workflow.service";

const companyUuid = "company-0000-0000-0000-000000000001";
const projectUuid = "project-0000-0000-0000-000000000001";
const templateUuid = "template-0000-0000-0000-000000000001";

function seedTemplateStatuses(scopeType = "template", scopeUuid = templateUuid) {
  return DEFAULT_WORKFLOW_STATUSES.map((s, i) => ({
    uuid: `status-${scopeType}-${i}`,
    companyUuid,
    scopeType,
    scopeUuid,
    key: s.key,
    label: s.label,
    color: s.color,
    sortOrder: s.sortOrder,
    lifecycleCategory: s.lifecycleCategory,
    enterCoreStatus: s.enterCoreStatus,
    isInitial: s.isInitial,
    isTerminal: s.isTerminal,
    isSystemSeeded: true,
    archivedAt: null,
  }));
}

function seedTemplateTransitions(statuses: ReturnType<typeof seedTemplateStatuses>) {
  const byKey = new Map(statuses.map((s) => [s.key, s.uuid]));
  return DEFAULT_WORKFLOW_TRANSITIONS.map((t) => ({
    uuid: `transition-${t.key}`,
    companyUuid,
    scopeType: "template",
    scopeUuid: templateUuid,
    key: t.key,
    fromStatusUuid: byKey.get(t.fromKey)!,
    toStatusUuid: byKey.get(t.toKey)!,
    sortOrder: t.sortOrder,
    automationPolicy: "inherit",
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(mockPrisma));
  mockPrisma.task.updateMany.mockResolvedValue({ count: 0 });
});

// ===== Pure invariant validation =====
describe("validateWorkflowGraph", () => {
  const s = (uuid: string, opts: Record<string, unknown> = {}) => ({
    uuid,
    isInitial: false,
    isTerminal: false,
    archivedAt: null,
    ...opts,
  });

  it("accepts a valid graph", () => {
    expect(() =>
      validateWorkflowGraph(
        [s("a", { isInitial: true }), s("b"), s("c", { isTerminal: true })],
        [
          { fromStatusUuid: "a", toStatusUuid: "b" },
          { fromStatusUuid: "b", toStatusUuid: "c" },
        ],
      ),
    ).not.toThrow();
  });

  it("rejects duplicate edges", () => {
    expect(() =>
      validateWorkflowGraph(
        [s("a", { isInitial: true }), s("b", { isTerminal: true })],
        [
          { fromStatusUuid: "a", toStatusUuid: "b" },
          { fromStatusUuid: "a", toStatusUuid: "b" },
        ],
      ),
    ).toThrowError(expect.objectContaining({ code: "duplicate_transition" }));
  });

  it("rejects self-loop edges", () => {
    expect(() =>
      validateWorkflowGraph(
        [s("a", { isInitial: true }), s("b", { isTerminal: true })],
        [{ fromStatusUuid: "a", toStatusUuid: "a" }],
      ),
    ).toThrowError(expect.objectContaining({ code: "self_loop_transition" }));
  });

  it("rejects dangling status references", () => {
    expect(() =>
      validateWorkflowGraph(
        [s("a", { isInitial: true }), s("b", { isTerminal: true })],
        [{ fromStatusUuid: "a", toStatusUuid: "missing" }],
      ),
    ).toThrowError(expect.objectContaining({ code: "dangling_status_reference" }));
  });

  it("requires at least one initial status", () => {
    expect(() =>
      validateWorkflowGraph([s("a"), s("b", { isTerminal: true })], []),
    ).toThrowError(expect.objectContaining({ code: "missing_initial_status" }));
  });

  it("requires at least one terminal status", () => {
    expect(() =>
      validateWorkflowGraph([s("a", { isInitial: true }), s("b")], []),
    ).toThrowError(expect.objectContaining({ code: "missing_terminal_status" }));
  });

  it("ignores archived statuses for initial/terminal requirements", () => {
    expect(() =>
      validateWorkflowGraph(
        [s("a", { isInitial: true, archivedAt: new Date() }), s("b", { isTerminal: true })],
        [],
      ),
    ).toThrowError(expect.objectContaining({ code: "missing_initial_status" }));
  });
});

describe("validateBindingTargets", () => {
  it("accepts exactly one bare primary", () => {
    expect(() =>
      validateBindingTargets({ primaryAgentUuid: "agent-1" }),
    ).not.toThrow();
  });

  it("accepts exactly one instance primary", () => {
    expect(() =>
      validateBindingTargets({ primaryAgentInstanceUuid: "inst-1" }),
    ).not.toThrow();
  });

  it("rejects zero or two primary targets", () => {
    expect(() => validateBindingTargets({})).toThrowError(
      expect.objectContaining({ code: "invalid_primary_target" }),
    );
    expect(() =>
      validateBindingTargets({ primaryAgentUuid: "a", primaryAgentInstanceUuid: "i" }),
    ).toThrowError(expect.objectContaining({ code: "invalid_primary_target" }));
  });

  it("rejects two backup targets", () => {
    expect(() =>
      validateBindingTargets({
        primaryAgentUuid: "a",
        backupAgentUuid: "b",
        backupAgentInstanceUuid: "bi",
      }),
    ).toThrowError(expect.objectContaining({ code: "invalid_backup_target" }));
  });
});

describe("key + lifecycle helpers", () => {
  it("validates machine keys", () => {
    expect(validateWorkflowKey("  In_Progress ")).toBe("in_progress");
    expect(validateWorkflowKey("1bad")).toBe("");
    expect(validateWorkflowKey(null)).toBe("");
  });

  it("maps core statuses to lifecycle categories", () => {
    expect(coreStatusToLifecycleCategory("open")).toBe("todo");
    expect(coreStatusToLifecycleCategory("assigned")).toBe("todo");
    expect(coreStatusToLifecycleCategory("in_progress")).toBe("in_progress");
    expect(coreStatusToLifecycleCategory("to_verify")).toBe("verification");
    expect(coreStatusToLifecycleCategory("done")).toBe("done");
    expect(coreStatusToLifecycleCategory("closed")).toBe("closed");
    expect(coreStatusToLifecycleCategory("bogus")).toBe("todo");
  });

  it("maps lifecycle categories to default core statuses", () => {
    expect(lifecycleCategoryDefaultCoreStatus("todo")).toBe("open");
    expect(lifecycleCategoryDefaultCoreStatus("in_progress")).toBe("in_progress");
    expect(lifecycleCategoryDefaultCoreStatus("verification")).toBe("to_verify");
    expect(lifecycleCategoryDefaultCoreStatus("done")).toBe("done");
    expect(lifecycleCategoryDefaultCoreStatus("closed")).toBe("closed");
  });

  it("resolves category default preferring initial then lowest sortOrder", () => {
    const statuses = [
      { uuid: "x", lifecycleCategory: "todo", isInitial: false, sortOrder: 0 },
      { uuid: "y", lifecycleCategory: "todo", isInitial: true, sortOrder: 5 },
    ];
    expect(resolveWorkflowStatusForLifecycleCategory(statuses, "todo")?.uuid).toBe("y");
    expect(resolveWorkflowStatusForLifecycleCategory(statuses, "done")).toBeNull();
  });
});

describe("automation safety limit defaults", () => {
  it("defaults to 8 and clamps into 1-20", () => {
    expect(DEFAULT_AUTOMATION_MAX_CONSECUTIVE).toBe(8);
    expect(clampAutomationMaxConsecutive(undefined)).toBe(8);
    expect(clampAutomationMaxConsecutive(NaN)).toBe(8);
    expect(clampAutomationMaxConsecutive(0)).toBe(MIN_AUTOMATION_MAX_CONSECUTIVE);
    expect(clampAutomationMaxConsecutive(-5)).toBe(1);
    expect(clampAutomationMaxConsecutive(99)).toBe(MAX_AUTOMATION_MAX_CONSECUTIVE);
    expect(clampAutomationMaxConsecutive(12)).toBe(12);
    expect(clampAutomationMaxConsecutive(12.9)).toBe(12);
  });

  it("never disables automation protection", () => {
    for (const v of [0, -1, null, undefined, Infinity, -Infinity]) {
      expect(clampAutomationMaxConsecutive(v)).toBeGreaterThanOrEqual(1);
    }
  });

  it("automation modes are the documented set", () => {
    expect(AUTOMATION_MODES).toEqual(["manual_gates", "agent_handoff", "full_auto"]);
  });

  it("detects paused state from budget or pausedAt", () => {
    expect(isAutomationPaused(null, 8)).toBe(false);
    expect(isAutomationPaused({ consecutiveAutomatedCount: 3 }, 8)).toBe(false);
    expect(isAutomationPaused({ consecutiveAutomatedCount: 8 }, 8)).toBe(true);
    expect(
      isAutomationPaused({ consecutiveAutomatedCount: 1, pausedAt: new Date() }, 8),
    ).toBe(true);
  });
});

// ===== Lazy template / config materialization =====
describe("ensureCompanyDefaultTemplate", () => {
  it("returns the existing default template without writes", async () => {
    const existing = { uuid: templateUuid, companyUuid, isDefault: true };
    mockPrisma.workflowTemplate.findFirst.mockResolvedValue(existing);
    const result = await ensureCompanyDefaultTemplate(companyUuid);
    expect(result).toBe(existing);
    expect(mockPrisma.$transaction).not.toHaveBeenCalled();
  });

  it("creates template, four statuses and four transitions when missing", async () => {
    mockPrisma.workflowTemplate.findFirst.mockResolvedValue(null);
    mockPrisma.workflowTemplate.create.mockResolvedValue({ uuid: templateUuid, companyUuid });
    let statusIdx = 0;
    mockPrisma.workflowStatus.create.mockImplementation(({ data }) => {
      const row = { uuid: `new-status-${statusIdx++}`, ...data };
      return Promise.resolve(row);
    });
    mockPrisma.workflowTransition.create.mockImplementation(({ data }) =>
      Promise.resolve({ uuid: `new-tr`, ...data }),
    );

    await ensureCompanyDefaultTemplate(companyUuid);

    expect(mockPrisma.workflowTemplate.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.workflowStatus.create).toHaveBeenCalledTimes(4);
    expect(mockPrisma.workflowTransition.create).toHaveBeenCalledTimes(4);

    const statusKeys = mockPrisma.workflowStatus.create.mock.calls.map(
      (c) => c[0].data.key,
    );
    expect(statusKeys).toEqual(["todo", "in_progress", "to_verify", "done"]);

    // Seeded statuses match the documented metadata contract.
    const todo = mockPrisma.workflowStatus.create.mock.calls[0][0].data;
    expect(todo.isInitial).toBe(true);
    expect(todo.isSystemSeeded).toBe(true);
    expect(todo.lifecycleCategory).toBe("todo");
    const done = mockPrisma.workflowStatus.create.mock.calls[3][0].data;
    expect(done.isTerminal).toBe(true);

    // Transitions match the original drag/drop graph with real remapped UUIDs.
    const edges = mockPrisma.workflowTransition.create.mock.calls.map((c) => ({
      key: c[0].data.key,
      from: c[0].data.fromStatusUuid,
      to: c[0].data.toStatusUuid,
    }));
    expect(edges.map((e) => e.key)).toEqual(["start", "submit", "verify", "reopen"]);
    for (const e of edges) {
      expect(e.from).toMatch(/^new-status-/);
      expect(e.to).toMatch(/^new-status-/);
    }
    // start: todo(0) -> in_progress(1); verify: to_verify(2) -> done(3)
    expect(edges[0]).toMatchObject({ from: "new-status-0", to: "new-status-1" });
    expect(edges[2]).toMatchObject({ from: "new-status-2", to: "new-status-3" });
  });

  it("is idempotent when created concurrently", async () => {
    mockPrisma.workflowTemplate.findFirst
      .mockResolvedValueOnce(null) // outer check
      .mockResolvedValueOnce({ uuid: templateUuid }); // inside transaction
    const result = await ensureCompanyDefaultTemplate(companyUuid);
    expect(result.uuid).toBe(templateUuid);
    expect(mockPrisma.workflowTemplate.create).not.toHaveBeenCalled();
  });

  it("re-reads the winning default template after a unique-index race", async () => {
    const winner = { uuid: templateUuid, companyUuid, isDefault: true };
    mockPrisma.workflowTemplate.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner);
    mockPrisma.$transaction.mockRejectedValueOnce(
      Object.assign(new Error("unique constraint failed"), { code: "P2002" }),
    );

    const result = await ensureCompanyDefaultTemplate(companyUuid);

    expect(result).toBe(winner);
    expect(mockPrisma.workflowTemplate.create).not.toHaveBeenCalled();
  });

  it("rethrows unique-template errors when no default winner is visible", async () => {
    const error = Object.assign(new Error("unique constraint failed"), { code: "P2002" });
    mockPrisma.workflowTemplate.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    mockPrisma.$transaction.mockRejectedValueOnce(error);

    await expect(ensureCompanyDefaultTemplate(companyUuid)).rejects.toBe(error);
  });
});

describe("ensureProjectWorkflowConfig", () => {
  it("returns existing config", async () => {
    const existing = { uuid: "cfg", projectUuid, mode: "inherit" };
    mockPrisma.projectWorkflowConfig.findUnique.mockResolvedValue(existing);
    expect(await ensureProjectWorkflowConfig(companyUuid, projectUuid)).toBe(existing);
    expect(mockPrisma.projectWorkflowConfig.create).not.toHaveBeenCalled();
  });

  it("creates inherit-mode config with automation defaults", async () => {
    mockPrisma.projectWorkflowConfig.findUnique.mockResolvedValue(null);
    mockPrisma.workflowTemplate.findFirst.mockResolvedValue({ uuid: templateUuid });
    mockPrisma.projectWorkflowConfig.create.mockImplementation(({ data }) =>
      Promise.resolve(data),
    );
    const cfg = await ensureProjectWorkflowConfig(companyUuid, projectUuid);
    expect(cfg.mode).toBe("inherit");
    expect(cfg.templateUuid).toBe(templateUuid);
    expect(cfg.automationMode).toBe("manual_gates");
    expect(cfg.automationMaxConsecutive).toBe(8);
  });
});

// ===== Effective workflow resolution =====
describe("getEffectiveWorkflow", () => {
  it("reads live template rows in inherit mode", async () => {
    mockPrisma.projectWorkflowConfig.findUnique.mockResolvedValue({
      uuid: "cfg",
      companyUuid,
      projectUuid,
      templateUuid,
      mode: "inherit",
      automationMode: "manual_gates",
      automationMaxConsecutive: 8,
    });
    mockPrisma.workflowTemplate.findFirst.mockResolvedValue({ uuid: templateUuid });
    const statuses = seedTemplateStatuses();
    mockPrisma.workflowStatus.findMany.mockResolvedValue(statuses);
    mockPrisma.workflowTransition.findMany.mockResolvedValue(seedTemplateTransitions(statuses));
    mockPrisma.workflowStatusAgentBinding.findMany.mockResolvedValue([]);

    const effective = await getEffectiveWorkflow(companyUuid, projectUuid);
    expect(effective.mode).toBe("inherit");
    expect(effective.provenance).toBe("template");
    expect(effective.statuses).toHaveLength(4);
    expect(effective.adjacency.size).toBeGreaterThan(0);
    expect(effective.automationMaxConsecutive).toBe(8);
  });

  it("reads project-scoped rows in override mode", async () => {
    mockPrisma.projectWorkflowConfig.findUnique.mockResolvedValue({
      uuid: "cfg",
      companyUuid,
      projectUuid,
      templateUuid,
      mode: "override",
      templateRevisionAtOverride: 3,
      automationMode: "agent_handoff",
      automationMaxConsecutive: 5,
    });
    const statuses = seedTemplateStatuses("project", projectUuid);
    mockPrisma.workflowStatus.findMany.mockResolvedValue(statuses);
    mockPrisma.workflowTransition.findMany.mockResolvedValue([]);
    mockPrisma.workflowStatusAgentBinding.findMany.mockResolvedValue([]);

    const effective = await getEffectiveWorkflow(companyUuid, projectUuid);
    expect(effective.provenance).toBe("project");
    expect(effective.scopeUuid).toBe(projectUuid);
    expect(effective.templateRevisionAtOverride).toBe(3);
    expect(effective.automationMode).toBe("agent_handoff");
    expect(mockPrisma.workflowStatus.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ scopeType: "project", scopeUuid: projectUuid }),
      }),
    );
  });
});

// ===== Copy-on-first-override =====
describe("materializeProjectOverride", () => {
  function setupInheritState() {
    const templateStatuses = seedTemplateStatuses();
    const templateTransitions = seedTemplateTransitions(templateStatuses);
    mockPrisma.projectWorkflowConfig.findUnique.mockResolvedValue({
      uuid: "cfg",
      companyUuid,
      projectUuid,
      templateUuid,
      mode: "inherit",
      automationMode: "manual_gates",
      automationMaxConsecutive: 8,
    });
    mockPrisma.workflowTemplate.findFirst.mockResolvedValue({ uuid: templateUuid, revision: 7 });
    mockPrisma.workflowStatus.findMany.mockResolvedValue(templateStatuses);
    mockPrisma.workflowTransition.findMany.mockResolvedValue(templateTransitions);
    let idx = 0;
    mockPrisma.workflowStatus.create.mockImplementation(({ data }) =>
      Promise.resolve({ uuid: `copy-status-${idx++}`, ...data }),
    );
    mockPrisma.workflowTransition.create.mockImplementation(({ data }) =>
      Promise.resolve({ uuid: "copy-tr", ...data }),
    );
    mockPrisma.projectWorkflowConfig.update.mockImplementation(({ data }) =>
      Promise.resolve({ uuid: "cfg", projectUuid, mode: "inherit", ...data }),
    );
    return { templateStatuses, templateTransitions };
  }

  it("copies statuses/transitions into project scope and remaps references", async () => {
    const { templateStatuses } = setupInheritState();
    // One binding keys to the template todo status.
    mockPrisma.workflowStatusAgentBinding.findMany.mockResolvedValue([
      { uuid: "binding-1", projectUuid, statusUuid: templateStatuses[0].uuid },
    ]);
    mockPrisma.workflowStatusAgentBinding.update.mockResolvedValue({});
    mockPrisma.task.updateMany.mockImplementation(({ where }) =>
      Promise.resolve({ count: where.workflowStatusUuid === templateStatuses[0].uuid ? 1 : 0 }),
    );

    const result = await materializeProjectOverride(companyUuid, projectUuid, "actor-1");

    expect(result.remapped).toBe(true);

    // 4 statuses copied, project-scoped, same keys/order.
    expect(mockPrisma.workflowStatus.create).toHaveBeenCalledTimes(4);
    for (const call of mockPrisma.workflowStatus.create.mock.calls) {
      expect(call[0].data.scopeType).toBe("project");
      expect(call[0].data.scopeUuid).toBe(projectUuid);
    }
    expect(mockPrisma.workflowStatus.create.mock.calls.map((c) => c[0].data.key)).toEqual([
      "todo",
      "in_progress",
      "to_verify",
      "done",
    ]);

    // 4 transitions copied with endpoints remapped to copies (not originals).
    expect(mockPrisma.workflowTransition.create).toHaveBeenCalledTimes(4);
    const originalUuids = new Set(templateStatuses.map((s) => s.uuid));
    for (const call of mockPrisma.workflowTransition.create.mock.calls) {
      expect(originalUuids.has(call[0].data.fromStatusUuid)).toBe(false);
      expect(originalUuids.has(call[0].data.toStatusUuid)).toBe(false);
      expect(call[0].data.fromStatusUuid).toMatch(/^copy-status-/);
      expect(call[0].data.toStatusUuid).toMatch(/^copy-status-/);
    }
    // start edge: todo copy -> in_progress copy
    const start = mockPrisma.workflowTransition.create.mock.calls.find(
      (c) => c[0].data.key === "start",
    )![0].data;
    expect(start.fromStatusUuid).toBe("copy-status-0");
    expect(start.toStatusUuid).toBe("copy-status-1");

    // Binding and inherited task pointers are remapped from template status
    // UUIDs to their project copies inside the same transaction.
    expect(mockPrisma.workflowStatusAgentBinding.update).toHaveBeenCalledWith({
      where: { uuid: "binding-1" },
      data: { statusUuid: "copy-status-0" },
    });
    expect(result.remappedTaskCount).toBe(1);

    // Tasks are re-keyed onto the project-scoped copies in the same
    // transaction; override projects must not retain template status references.
    expect(mockPrisma.task.updateMany).toHaveBeenCalledWith({
      where: { companyUuid, projectUuid, workflowStatusUuid: templateStatuses[0].uuid },
      data: { workflowStatusUuid: "copy-status-0" },
    });
    expect(mockPrisma.task.updateMany).toHaveBeenCalledWith({
      where: { companyUuid, projectUuid, workflowStatusUuid: templateStatuses[1].uuid },
      data: { workflowStatusUuid: "copy-status-1" },
    });

    // Provenance: mode flips to override with captured template revision.
    expect(mockPrisma.projectWorkflowConfig.update).toHaveBeenCalledWith({
      where: { projectUuid },
      data: { mode: "override", templateRevisionAtOverride: 7 },
    });
  });

  it("is idempotent for an already-overridden project", async () => {
    mockPrisma.projectWorkflowConfig.findUnique.mockResolvedValue({
      uuid: "cfg",
      projectUuid,
      mode: "override",
    });
    const result = await materializeProjectOverride(companyUuid, projectUuid);
    expect(result.remapped).toBe(false);
    expect(mockPrisma.workflowStatus.create).not.toHaveBeenCalled();
  });

  it("validates the inherited graph before copying", async () => {
    setupInheritState();
    // Break the graph: dangling transition endpoint.
    mockPrisma.workflowTransition.findMany.mockResolvedValue([
      { key: "broken", fromStatusUuid: "nope", toStatusUuid: "also-nope" },
    ]);
    await expect(
      materializeProjectOverride(companyUuid, projectUuid),
    ).rejects.toBeInstanceOf(WorkflowValidationError);
    expect(mockPrisma.workflowStatus.create).not.toHaveBeenCalled();
  });
});

// ===== Backfill / lazy resolution =====
describe("backfill + lazy resolution", () => {
  function setupEffectiveTemplate() {
    mockPrisma.projectWorkflowConfig.findUnique.mockResolvedValue({
      uuid: "cfg",
      companyUuid,
      projectUuid,
      templateUuid,
      mode: "inherit",
      automationMode: "manual_gates",
      automationMaxConsecutive: 8,
    });
    mockPrisma.workflowTemplate.findFirst.mockResolvedValue({ uuid: templateUuid });
    const statuses = seedTemplateStatuses();
    mockPrisma.workflowStatus.findMany.mockResolvedValue(statuses);
    mockPrisma.workflowTransition.findMany.mockResolvedValue([]);
    mockPrisma.workflowStatusAgentBinding.findMany.mockResolvedValue([]);
    return statuses;
  }

  it.each([
    ["open", "status-template-0"],
    ["assigned", "status-template-0"],
    ["in_progress", "status-template-1"],
    ["to_verify", "status-template-2"],
    ["done", "status-template-3"],
    ["closed", "status-template-3"],
  ])("maps core status %s to workflow status %s", async (coreStatus, expected) => {
    setupEffectiveTemplate();
    mockPrisma.task.update.mockResolvedValue({});
    const resolved = await lazyResolveTaskWorkflowStatus(companyUuid, {
      uuid: "task-1",
      projectUuid,
      status: coreStatus,
      workflowStatusUuid: null,
    });
    expect(resolved).toBe(expected);
    expect(mockPrisma.task.update).toHaveBeenCalledWith({
      where: { uuid: "task-1" },
      data: { workflowStatusUuid: expected },
    });
  });

  it("never modifies Task.status during backfill", async () => {
    setupEffectiveTemplate();
    mockPrisma.task.findMany.mockResolvedValue([
      { uuid: "t1", status: "open" },
      { uuid: "t2", status: "done" },
    ]);
    mockPrisma.task.update.mockResolvedValue({});
    const repaired = await backfillProjectTaskWorkflowStatuses(companyUuid, projectUuid);
    expect(repaired).toBe(2);
    for (const call of mockPrisma.task.update.mock.calls) {
      expect(call[0].data.status).toBeUndefined();
      expect(Object.keys(call[0].data)).toEqual(["workflowStatusUuid"]);
    }
  });

  it("keeps a valid existing workflowStatusUuid without writes", async () => {
    setupEffectiveTemplate();
    mockPrisma.workflowStatus.findFirst.mockResolvedValue({
      uuid: "status-template-1",
      archivedAt: null,
    });
    const resolved = await lazyResolveTaskWorkflowStatus(companyUuid, {
      uuid: "task-1",
      projectUuid,
      status: "in_progress",
      workflowStatusUuid: "status-template-1",
    });
    expect(resolved).toBe("status-template-1");
    expect(mockPrisma.task.update).not.toHaveBeenCalled();
  });

  it("repairs a dangling workflowStatusUuid", async () => {
    setupEffectiveTemplate();
    mockPrisma.workflowStatus.findFirst.mockResolvedValue(null);
    mockPrisma.task.update.mockResolvedValue({});
    const resolved = await lazyResolveTaskWorkflowStatus(companyUuid, {
      uuid: "task-1",
      projectUuid,
      status: "to_verify",
      workflowStatusUuid: "dangling-uuid",
    });
    expect(resolved).toBe("status-template-2");
    expect(mockPrisma.task.update).toHaveBeenCalledTimes(1);
  });
});

// ===== Automation circuit =====
describe("getOrCreateAutomationCircuit", () => {
  it("upserts exactly one row per task keyed by taskUuid", async () => {
    const row = { uuid: "circuit-1", taskUuid: "task-1", consecutiveAutomatedCount: 0 };
    mockPrisma.workflowAutomationCircuit.upsert.mockResolvedValue(row);
    const result = await getOrCreateAutomationCircuit(companyUuid, "task-1");
    expect(result).toBe(row);
    expect(mockPrisma.workflowAutomationCircuit.upsert).toHaveBeenCalledWith({
      where: { taskUuid: "task-1" },
      create: { companyUuid, taskUuid: "task-1", consecutiveAutomatedCount: 0 },
      update: {},
    });
    // A second call uses the same upsert key — the unique constraint on
    // taskUuid guarantees one row per task even under concurrency.
    await getOrCreateAutomationCircuit(companyUuid, "task-1");
    expect(mockPrisma.workflowAutomationCircuit.upsert).toHaveBeenCalledTimes(2);
    const keys = mockPrisma.workflowAutomationCircuit.upsert.mock.calls.map(
      (c) => c[0].where.taskUuid,
    );
    expect(new Set(keys).size).toBe(1);
  });
});
