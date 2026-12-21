import { describe, it, expect, vi, beforeEach } from "vitest";

// ===== Prisma mock =====
const mockPrisma = vi.hoisted(() => {
  const db = {
    workflowTemplate: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    workflowStatus: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    workflowTransition: {
      findMany: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    workflowStatusAgentBinding: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    task: {
      groupBy: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation((fn: (tx: typeof db) => unknown) => fn(db));
  return db;
});
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const activityMock = vi.hoisted(() => ({
  createActivityInTx: vi.fn(async () => ({ activity: { uuid: "activity-1" }, publish: vi.fn() })),
}));
vi.mock("@/services/activity.service", () => activityMock);

import {
  TemplateStatusInUseError,
  archiveTemplateStatus,
  deleteTemplateStatus,
  getCompanyDefaultTemplateDetail,
  updateCompanyDefaultTemplate,
} from "@/services/workflow-template.service";
import { WorkflowValidationError } from "@/services/workflow.service";

const companyUuid = "company-0000-0000-0000-000000000001";
const templateUuid = "template-0000-0000-0000-000000000001";
const actor = { actorType: "user", actorUuid: "user-1" };

function seedTemplate(revision = 1) {
  return {
    uuid: templateUuid,
    companyUuid,
    name: "Default Workflow",
    description: "seeded",
    isDefault: true,
    revision,
    createdByUuid: null,
  };
}

function seedStatuses() {
  return [
    { uuid: "st-todo", key: "todo", label: "To Do", sortOrder: 0, lifecycleCategory: "todo", isInitial: true, isTerminal: false, archivedAt: null, companyUuid, scopeType: "template", scopeUuid: templateUuid, enterCoreStatus: null, isSystemSeeded: true },
    { uuid: "st-inprog", key: "in_progress", label: "In Progress", sortOrder: 1, lifecycleCategory: "in_progress", isInitial: false, isTerminal: false, archivedAt: null, companyUuid, scopeType: "template", scopeUuid: templateUuid, enterCoreStatus: null, isSystemSeeded: true },
    { uuid: "st-verify", key: "to_verify", label: "To Verify", sortOrder: 2, lifecycleCategory: "verification", isInitial: false, isTerminal: false, archivedAt: null, companyUuid, scopeType: "template", scopeUuid: templateUuid, enterCoreStatus: null, isSystemSeeded: true },
    { uuid: "st-done", key: "done", label: "Done", sortOrder: 3, lifecycleCategory: "done", isInitial: false, isTerminal: true, archivedAt: null, companyUuid, scopeType: "template", scopeUuid: templateUuid, enterCoreStatus: null, isSystemSeeded: true },
  ];
}

function seedTransitions() {
  return [
    { uuid: "tr-start", key: "start", fromStatusUuid: "st-todo", toStatusUuid: "st-inprog", sortOrder: 0, automationPolicy: "inherit", companyUuid, scopeType: "template", scopeUuid: templateUuid },
    { uuid: "tr-submit", key: "submit", fromStatusUuid: "st-inprog", toStatusUuid: "st-verify", sortOrder: 0, automationPolicy: "inherit", companyUuid, scopeType: "template", scopeUuid: templateUuid },
    { uuid: "tr-verify", key: "verify", fromStatusUuid: "st-verify", toStatusUuid: "st-done", sortOrder: 0, automationPolicy: "inherit", companyUuid, scopeType: "template", scopeUuid: templateUuid },
    { uuid: "tr-reopen", key: "reopen", fromStatusUuid: "st-verify", toStatusUuid: "st-inprog", sortOrder: 1, automationPolicy: "inherit", companyUuid, scopeType: "template", scopeUuid: templateUuid },
  ];
}

function basePayload(): {
  name: string;
  statuses: Array<{
    uuid?: string;
    key: string;
    label: string;
    lifecycleCategory: string;
    isInitial?: boolean;
    isTerminal?: boolean;
  }>;
  transitions: Array<{ key: string; fromKey: string; toKey: string }>;
  statusMigrations?: Record<string, string>;
} {
  return {
    name: "Default Workflow",
    statuses: [
      { uuid: "st-todo", key: "todo", label: "To Do", lifecycleCategory: "todo", isInitial: true },
      { uuid: "st-inprog", key: "in_progress", label: "In Progress", lifecycleCategory: "in_progress" },
      { uuid: "st-verify", key: "to_verify", label: "To Verify", lifecycleCategory: "verification" },
      { uuid: "st-done", key: "done", label: "Done", lifecycleCategory: "done", isTerminal: true },
    ],
    transitions: [
      { key: "start", fromKey: "todo", toKey: "in_progress" },
      { key: "submit", fromKey: "in_progress", toKey: "to_verify" },
      { key: "verify", fromKey: "to_verify", toKey: "done" },
      { key: "reopen", fromKey: "to_verify", toKey: "in_progress" },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) => fn(mockPrisma));
  mockPrisma.workflowTemplate.findFirst.mockResolvedValue(seedTemplate());
  mockPrisma.workflowTemplate.update.mockImplementation(async () => ({
    ...seedTemplate(),
    revision: 2,
  }));
  mockPrisma.workflowStatus.findMany.mockResolvedValue(seedStatuses());
  mockPrisma.workflowTransition.findMany.mockResolvedValue(seedTransitions());
  mockPrisma.workflowStatus.update.mockImplementation(async ({ where, data }) => ({
    ...seedStatuses().find((s) => s.uuid === where.uuid),
    ...data,
  }));
  mockPrisma.workflowStatus.create.mockImplementation(async ({ data }) => ({
    uuid: `created-${data.key}`,
    ...data,
  }));
  mockPrisma.workflowTransition.create.mockImplementation(async ({ data }) => ({
    uuid: `created-tr-${data.key}`,
    ...data,
  }));
  mockPrisma.task.groupBy.mockResolvedValue([]);
  mockPrisma.task.updateMany.mockResolvedValue({ count: 0 });
  mockPrisma.workflowStatusAgentBinding.findMany.mockResolvedValue([]);
  mockPrisma.workflowStatusAgentBinding.deleteMany.mockResolvedValue({ count: 0 });
  mockPrisma.workflowTransition.deleteMany.mockResolvedValue({ count: 0 });
});

// ===== Read =====
describe("getCompanyDefaultTemplateDetail", () => {
  it("returns the template with statuses and transitions", async () => {
    const detail = await getCompanyDefaultTemplateDetail(companyUuid);
    expect(detail.template.uuid).toBe(templateUuid);
    expect(detail.statuses).toHaveLength(4);
    expect(detail.transitions).toHaveLength(4);
    expect(mockPrisma.workflowStatus.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ companyUuid, scopeType: "template", scopeUuid: templateUuid }),
      }),
    );
  });
});

// ===== Atomic update / revision =====
describe("updateCompanyDefaultTemplate", () => {
  it("increments revision exactly once per successful save", async () => {
    const result = await updateCompanyDefaultTemplate(companyUuid, basePayload(), actor);
    const revisionCalls = mockPrisma.workflowTemplate.update.mock.calls.filter(
      ([args]) => args.data?.revision?.increment === 1,
    );
    expect(revisionCalls).toHaveLength(1);
    expect(result.template.revision).toBe(2);
  });

  it("updates existing statuses and replaces transitions in the template scope", async () => {
    await updateCompanyDefaultTemplate(companyUuid, basePayload(), actor);
    expect(mockPrisma.workflowStatus.update).toHaveBeenCalledTimes(4);
    expect(mockPrisma.workflowTransition.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ scopeType: "template", scopeUuid: templateUuid }),
      }),
    );
    expect(mockPrisma.workflowTransition.create).toHaveBeenCalledTimes(4);
  });

  it("never touches project-scope rows (inherit-vs-override isolation)", async () => {
    await updateCompanyDefaultTemplate(companyUuid, basePayload(), actor);
    for (const call of mockPrisma.workflowStatus.update.mock.calls) {
      expect(call[0].data.scopeType).not.toBe("project");
    }
    for (const call of mockPrisma.workflowTransition.create.mock.calls) {
      expect(call[0].data.scopeType).toBe("template");
      expect(call[0].data.scopeUuid).toBe(templateUuid);
    }
    for (const call of mockPrisma.workflowStatus.create.mock.calls) {
      expect(call[0].data.scopeType).toBe("template");
    }
  });

  it("creates new statuses and remaps transition endpoints", async () => {
    const payload = basePayload();
    payload.statuses = payload.statuses.filter((s) => s.key !== "to_verify");
    payload.statuses.splice(2, 0, {
      key: "in_review",
      label: "In Review",
      lifecycleCategory: "verification",
    } as never);
    payload.transitions = [
      { key: "start", fromKey: "todo", toKey: "in_progress" },
      { key: "submit", fromKey: "in_progress", toKey: "in_review" },
      { key: "verify", fromKey: "in_review", toKey: "done" },
      { key: "reopen", fromKey: "in_review", toKey: "in_progress" },
    ];
    // st-verify is removed but unused.
    await updateCompanyDefaultTemplate(companyUuid, payload, actor);
    expect(mockPrisma.workflowStatus.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ key: "in_review" }) }),
    );
    const creates = mockPrisma.workflowTransition.create.mock.calls.map(([c]) => c.data);
    const submit = creates.find((c) => c.key === "submit");
    expect(submit.toStatusUuid).toBe("created-in_review");
    expect(mockPrisma.workflowStatus.delete).toHaveBeenCalledWith({ where: { uuid: "st-verify" } });
  });

  it("rejects duplicate transition edges", async () => {
    const payload = basePayload();
    payload.transitions.push({ key: "start_again", fromKey: "todo", toKey: "in_progress" });
    await expect(updateCompanyDefaultTemplate(companyUuid, payload, actor)).rejects.toMatchObject({
      code: "duplicate_transition",
    });
    expect(mockPrisma.workflowTemplate.update).not.toHaveBeenCalled();
  });

  it("rejects self-loop transitions", async () => {
    const payload = basePayload();
    payload.transitions.push({ key: "loop", fromKey: "todo", toKey: "todo" });
    await expect(updateCompanyDefaultTemplate(companyUuid, payload, actor)).rejects.toMatchObject({
      code: "self_loop_transition",
    });
  });

  it("rejects transitions referencing unknown statuses", async () => {
    const payload = basePayload();
    payload.transitions.push({ key: "broken", fromKey: "todo", toKey: "missing" });
    await expect(updateCompanyDefaultTemplate(companyUuid, payload, actor)).rejects.toMatchObject({
      code: "dangling_status_reference",
    });
  });

  it("rejects duplicate status keys", async () => {
    const payload = basePayload();
    payload.statuses.push({ key: "todo", label: "Dupe", lifecycleCategory: "todo" } as never);
    await expect(updateCompanyDefaultTemplate(companyUuid, payload, actor)).rejects.toMatchObject({
      code: "duplicate_status_key",
    });
  });

  it("rejects invalid status keys", async () => {
    const payload = basePayload();
    payload.statuses.push({ key: "Bad Key!", label: "Bad", lifecycleCategory: "todo" } as never);
    await expect(updateCompanyDefaultTemplate(companyUuid, payload, actor)).rejects.toMatchObject({
      code: "invalid_status_key",
    });
  });

  it("requires at least one initial and one terminal status", async () => {
    const payload = basePayload();
    payload.statuses[0] = { ...payload.statuses[0], isInitial: false };
    await expect(updateCompanyDefaultTemplate(companyUuid, payload, actor)).rejects.toMatchObject({
      code: "missing_initial_status",
    });

    const payload2 = basePayload();
    payload2.statuses[3] = { ...payload2.statuses[3], isTerminal: false };
    await expect(updateCompanyDefaultTemplate(companyUuid, payload2, actor)).rejects.toMatchObject({
      code: "missing_terminal_status",
    });
  });

  it("rejects key mutation on existing statuses (immutable keys)", async () => {
    const payload = basePayload();
    payload.statuses[0] = { ...payload.statuses[0], key: "renamed" };
    payload.transitions = payload.transitions.map((tr) => ({
      ...tr,
      fromKey: tr.fromKey === "todo" ? "renamed" : tr.fromKey,
      toKey: tr.toKey === "todo" ? "renamed" : tr.toKey,
    }));
    await expect(updateCompanyDefaultTemplate(companyUuid, payload, actor)).rejects.toMatchObject({
      code: "immutable_status_key",
    });
  });

  it("blocks removing an in-use status without a migration target", async () => {
    const payload = basePayload();
    payload.statuses = payload.statuses.filter((s) => s.key !== "in_progress");
    payload.transitions = [
      { key: "submit", fromKey: "todo", toKey: "to_verify" },
      { key: "verify", fromKey: "to_verify", toKey: "done" },
    ];
    mockPrisma.task.groupBy.mockImplementation(async ({ where }) =>
      where.workflowStatusUuid === "st-inprog"
        ? [{ projectUuid: "proj-a", _count: { _all: 3 } }]
        : [],
    );
    await expect(updateCompanyDefaultTemplate(companyUuid, payload, actor)).rejects.toBeInstanceOf(
      TemplateStatusInUseError,
    );
    expect(mockPrisma.workflowTemplate.update).not.toHaveBeenCalled();
  });

  it("migrates in-use removed statuses with audited before/after across projects", async () => {
    const payload = basePayload();
    payload.statuses = payload.statuses.filter((s) => s.key !== "in_progress");
    payload.transitions = [
      { key: "submit", fromKey: "todo", toKey: "to_verify" },
      { key: "verify", fromKey: "to_verify", toKey: "done" },
    ];
    payload.statusMigrations = { "st-inprog": "to_verify" } as never;
    mockPrisma.task.groupBy.mockImplementation(async ({ where }) =>
      where.workflowStatusUuid === "st-inprog"
        ? [
            { projectUuid: "proj-a", _count: { _all: 2 } },
            { projectUuid: "proj-b", _count: { _all: 1 } },
          ]
        : [],
    );
    mockPrisma.task.updateMany.mockResolvedValue({ count: 2 });

    const result = await updateCompanyDefaultTemplate(companyUuid, payload, actor);
    expect(mockPrisma.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workflowStatusUuid: "st-inprog" }),
        data: { workflowStatusUuid: "st-verify" },
      }),
    );
    // One audited activity per affected project with before/after state.
    expect(activityMock.createActivityInTx).toHaveBeenCalledTimes(2);
    const auditValues = activityMock.createActivityInTx.mock.calls.map(
      (call) => (call as unknown as [unknown, { value: Record<string, unknown> }])[1].value,
    );
    for (const value of auditValues) {
      expect(value.before).toEqual({ statusUuid: "st-inprog", statusKey: "in_progress" });
      expect(value.after).toEqual({ statusUuid: "st-verify", statusKey: "to_verify" });
    }
    expect(result.migrations).toHaveLength(1);
    expect(result.migrations[0].tasksMigrated).toBe(3);
    expect(result.migrations[0].projectsAffected).toBe(2);
    // Exactly one revision bump even with migration work.
    const revisionCalls = mockPrisma.workflowTemplate.update.mock.calls.filter(
      ([args]) => args.data?.revision?.increment === 1,
    );
    expect(revisionCalls).toHaveLength(1);
  });

  it("remaps agent bindings to the migration target and drops collisions", async () => {
    const payload = basePayload();
    payload.statuses = payload.statuses.filter((s) => s.key !== "in_progress");
    payload.transitions = [
      { key: "submit", fromKey: "todo", toKey: "to_verify" },
      { key: "verify", fromKey: "to_verify", toKey: "done" },
    ];
    payload.statusMigrations = { "st-inprog": "st-verify" } as never;
    mockPrisma.workflowStatusAgentBinding.findMany.mockImplementation(async ({ where }) => {
      if (where.statusUuid === "st-inprog") {
        return [
          { uuid: "binding-1", projectUuid: "proj-a", statusUuid: "st-inprog" },
          { uuid: "binding-2", projectUuid: "proj-b", statusUuid: "st-inprog" },
        ];
      }
      return [];
    });
    mockPrisma.workflowStatusAgentBinding.findFirst.mockImplementation(async ({ where }) =>
      where.projectUuid === "proj-b" ? { uuid: "existing-binding" } : null,
    );

    await updateCompanyDefaultTemplate(companyUuid, payload, actor);
    expect(mockPrisma.workflowStatusAgentBinding.update).toHaveBeenCalledWith({
      where: { uuid: "binding-1" },
      data: { statusUuid: "st-verify" },
    });
    expect(mockPrisma.workflowStatusAgentBinding.delete).toHaveBeenCalledWith({
      where: { uuid: "binding-2" },
    });
  });
});

// ===== Archive =====
describe("archiveTemplateStatus", () => {
  it("archives an unused status and bumps revision", async () => {
    mockPrisma.workflowStatus.findFirst.mockResolvedValue(seedStatuses()[0]);
    // Removing todo leaves in_progress non-initial — re-seed so the graph stays valid.
    const statuses = seedStatuses();
    statuses[1].isInitial = true;
    mockPrisma.workflowStatus.findMany.mockResolvedValue(statuses);

    const result = await archiveTemplateStatus(companyUuid, "st-todo", {}, actor);
    expect(mockPrisma.workflowStatus.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { uuid: "st-todo" },
        data: expect.objectContaining({ archivedAt: expect.any(Date) }),
      }),
    );
    expect(result.template.revision).toBe(2);
  });

  it("rejects archiving an in-use status without a migration target", async () => {
    mockPrisma.workflowStatus.findFirst.mockResolvedValue(seedStatuses()[1]);
    mockPrisma.task.groupBy.mockResolvedValue([{ projectUuid: "proj-a", _count: { _all: 5 } }]);
    await expect(archiveTemplateStatus(companyUuid, "st-inprog", {}, actor)).rejects.toBeInstanceOf(
      TemplateStatusInUseError,
    );
    expect(mockPrisma.workflowStatus.update).not.toHaveBeenCalled();
  });

  it("archives an in-use status with a migration target and audits it", async () => {
    mockPrisma.workflowStatus.findFirst.mockImplementation(async ({ where }) => {
      if (where.uuid === "st-inprog") return seedStatuses()[1];
      if (where.OR) return seedStatuses().find((s) => s.uuid === "st-verify") ?? null;
      return null;
    });
    mockPrisma.task.groupBy.mockResolvedValue([{ projectUuid: "proj-a", _count: { _all: 2 } }]);
    mockPrisma.task.updateMany.mockResolvedValue({ count: 2 });

    const result = await archiveTemplateStatus(
      companyUuid,
      "st-inprog",
      { migrationTargetUuid: "st-verify" },
      actor,
    );
    expect(mockPrisma.task.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { workflowStatusUuid: "st-verify" } }),
    );
    expect(activityMock.createActivityInTx).toHaveBeenCalled();
    expect(result.migration?.tasksMigrated).toBe(2);
    expect(mockPrisma.workflowStatus.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { uuid: "st-inprog" } }),
    );
  });

  it("rejects a migration target that is the status itself or unknown", async () => {
    mockPrisma.workflowStatus.findFirst.mockImplementation(async ({ where }) => {
      if (where.uuid === "st-inprog") return seedStatuses()[1];
      return null;
    });
    mockPrisma.task.groupBy.mockResolvedValue([{ projectUuid: "proj-a", _count: { _all: 1 } }]);
    await expect(
      archiveTemplateStatus(companyUuid, "st-inprog", { migrationTargetUuid: "missing" }, actor),
    ).rejects.toMatchObject({ code: "invalid_migration_target" });
  });
});

// ===== Delete =====
describe("deleteTemplateStatus", () => {
  it("deletes an unused status and its transitions", async () => {
    mockPrisma.workflowStatus.findFirst.mockResolvedValue(seedStatuses()[1]);
    const statuses = seedStatuses();
    mockPrisma.workflowStatus.findMany.mockResolvedValue(statuses);
    // in_progress removal: verify graph validation still passes because
    // todo/done remain initial/terminal.
    const result = await deleteTemplateStatus(companyUuid, "st-inprog", {}, actor);
    expect(mockPrisma.workflowStatus.delete).toHaveBeenCalledWith({ where: { uuid: "st-inprog" } });
    expect(mockPrisma.workflowTransition.deleteMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ fromStatusUuid: "st-inprog" }, { toStatusUuid: "st-inprog" }],
        }),
      }),
    );
    expect(result.deleted).toBe(true);
  });

  it("rejects deleting an in-use status without a migration target", async () => {
    mockPrisma.workflowStatus.findFirst.mockResolvedValue(seedStatuses()[1]);
    mockPrisma.task.groupBy.mockResolvedValue([{ projectUuid: "proj-a", _count: { _all: 4 } }]);
    const error = await deleteTemplateStatus(companyUuid, "st-inprog", {}, actor).catch((e) => e);
    expect(error).toBeInstanceOf(TemplateStatusInUseError);
    expect(error.usageCount).toBe(4);
    expect(error.projectCount).toBe(1);
    expect(mockPrisma.workflowStatus.delete).not.toHaveBeenCalled();
  });

  it("migrates then deletes an in-use status when a target is supplied", async () => {
    mockPrisma.workflowStatus.findFirst.mockImplementation(async ({ where }) => {
      if (where.uuid === "st-inprog") return seedStatuses()[1];
      if (where.OR) return seedStatuses().find((s) => s.uuid === "st-verify") ?? null;
      return null;
    });
    mockPrisma.task.groupBy.mockResolvedValue([{ projectUuid: "proj-a", _count: { _all: 1 } }]);
    mockPrisma.task.updateMany.mockResolvedValue({ count: 1 });

    const result = await deleteTemplateStatus(
      companyUuid,
      "st-inprog",
      { migrationTargetUuid: "st-verify" },
      actor,
    );
    expect(result.deleted).toBe(true);
    expect(result.migration?.targetStatusKey).toBe("to_verify");
    expect(mockPrisma.workflowStatus.delete).toHaveBeenCalledWith({ where: { uuid: "st-inprog" } });
  });

  it("rejects deletion when it would leave the graph without a terminal status", async () => {
    mockPrisma.workflowStatus.findFirst.mockResolvedValue(seedStatuses()[3]);
    await expect(deleteTemplateStatus(companyUuid, "st-done", {}, actor)).rejects.toMatchObject({
      code: "missing_terminal_status",
    });
    expect(mockPrisma.workflowStatus.delete).not.toHaveBeenCalled();
  });

  it("throws status_not_found for statuses outside the template", async () => {
    mockPrisma.workflowStatus.findFirst.mockResolvedValue(null);
    await expect(deleteTemplateStatus(companyUuid, "st-missing", {}, actor)).rejects.toMatchObject({
      code: "status_not_found",
    });
  });
});
