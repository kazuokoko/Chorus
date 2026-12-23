import { beforeEach, describe, expect, it, vi } from "vitest";

// Stateful in-memory Prisma fixture. $transaction snapshots all state and
// restores it on throw, so rollback tests prove the service's transactional
// boundary rather than merely asserting mock calls.
const fixture = vi.hoisted(() => {
  const state = {
    templates: [] as Record<string, unknown>[],
    configs: [] as Record<string, unknown>[],
    statuses: [] as Record<string, unknown>[],
    transitions: [] as Record<string, unknown>[],
    bindings: [] as Record<string, unknown>[],
    circuits: [] as Record<string, unknown>[],
    tasks: [] as Record<string, unknown>[],
    dependencies: [] as Record<string, unknown>[],
    checkins: [] as Record<string, unknown>[],
    criteria: [] as Record<string, unknown>[],
    activities: [] as Record<string, unknown>[],
    instances: [] as Record<string, unknown>[],
    failActivityAction: null as string | null,
    activitySequence: 0,
  };

  function clone<T>(value: T): T {
    return structuredClone(value);
  }
  function matches(row: Record<string, unknown>, where: Record<string, unknown> = {}) {
    return Object.entries(where).every(([key, expected]) => {
      if (expected && typeof expected === "object" && !Array.isArray(expected)) {
        const record = expected as Record<string, unknown>;
        if ("in" in record) return (record.in as unknown[]).includes(row[key]);
        if ("notIn" in record) return !(record.notIn as unknown[]).includes(row[key]);
      }
      return row[key] === expected;
    });
  }
  function sortRows(rows: Record<string, unknown>[]) {
    return rows.sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0));
  }

  const db: Record<string, unknown> = {
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => {
      const snapshot = clone({
        templates: state.templates,
        configs: state.configs,
        statuses: state.statuses,
        transitions: state.transitions,
        bindings: state.bindings,
        circuits: state.circuits,
        tasks: state.tasks,
        dependencies: state.dependencies,
        checkins: state.checkins,
        criteria: state.criteria,
        activities: state.activities,
        instances: state.instances,
        activitySequence: state.activitySequence,
      });
      try {
        return await fn(db);
      } catch (error) {
        state.templates = snapshot.templates;
        state.configs = snapshot.configs;
        state.statuses = snapshot.statuses;
        state.transitions = snapshot.transitions;
        state.bindings = snapshot.bindings;
        state.circuits = snapshot.circuits;
        state.tasks = snapshot.tasks;
        state.dependencies = snapshot.dependencies;
        state.checkins = snapshot.checkins;
        state.criteria = snapshot.criteria;
        state.activities = snapshot.activities;
        state.instances = snapshot.instances;
        state.activitySequence = snapshot.activitySequence;
        throw error;
      }
    }),
    workflowTemplate: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.templates.find((row) => matches(row, where)) ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { uuid: `template-${state.templates.length + 1}`, revision: 1, ...data };
        state.templates.push(row);
        return row;
      }),
    },
    projectWorkflowConfig: {
      findUnique: vi.fn(async ({ where }: { where: { projectUuid: string } }) =>
        state.configs.find((row) => row.projectUuid === where.projectUuid) ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { uuid: `config-${state.configs.length + 1}`, ...data };
        state.configs.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { projectUuid: string }; data: Record<string, unknown> }) => {
        const row = state.configs.find((item) => item.projectUuid === where.projectUuid);
        if (!row) throw new Error("config missing");
        Object.assign(row, data);
        return row;
      }),
    },
    workflowStatus: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.statuses.find((row) => matches(row, where)) ?? null),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        sortRows(state.statuses.filter((row) => matches(row, where))).map((row) => ({ ...row }))),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { uuid: `status-custom-${state.statuses.length + 1}`, archivedAt: null, ...data };
        state.statuses.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { uuid: string }; data: Record<string, unknown> }) => {
        const row = state.statuses.find((item) => item.uuid === where.uuid);
        if (!row) throw new Error("status missing");
        Object.assign(row, data);
        return row;
      }),
    },
    workflowTransition: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        sortRows(state.transitions.filter((row) => matches(row, where))).map((row) => ({ ...row }))),
    },
    workflowStatusAgentBinding: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.bindings.filter((row) => matches(row, where)).map((row) => ({ ...row }))),
      // Used by the legacy reverse projection (workflow-projection.service) to
      // resolve the delivery recipient for workflow_status_entered emissions.
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.bindings.find((row) => matches(row, where)) ?? null),
    },
    workflowAutomationCircuit: {
      // Used by the legacy reverse projection (workflow-projection.service) to
      // read the automation circuit for FR-13 parity accounting.
      findFirst: vi.fn(async ({ where }: { where: { taskUuid: string } }) => {
        const row = state.circuits.find((item) => item.taskUuid === where.taskUuid);
        return row ? { ...row } : null;
      }),
      findUnique: vi.fn(async ({ where }: { where: { taskUuid: string } }) => {
        const row = state.circuits.find((item) => item.taskUuid === where.taskUuid);
        return row ? { ...row } : null;
      }),
      upsert: vi.fn(async ({ where, create, update }: { where: { taskUuid: string }; create: Record<string, unknown>; update: Record<string, unknown> }) => {
        let row = state.circuits.find((item) => item.taskUuid === where.taskUuid);
        if (!row) {
          row = { uuid: `circuit-${state.circuits.length + 1}`, pausedAt: null, lastEntryEventKey: null, ...create };
          state.circuits.push(row);
        } else {
          Object.assign(row, update);
        }
        return { ...row };
      }),
      update: vi.fn(async ({ where, data }: { where: { taskUuid: string }; data: Record<string, unknown> }) => {
        const row = state.circuits.find((item) => item.taskUuid === where.taskUuid);
        if (!row) throw new Error("circuit missing");
        Object.assign(row, data);
        return { ...row };
      }),
    },
    task: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const row = state.tasks.find((item) => matches(item, where));
        return row ? { ...row, acceptanceCriteriaItems: state.criteria.filter((c) => c.taskUuid === row.uuid) } : null;
      }),
      findUnique: vi.fn(async ({ where, select }: { where: { uuid: string }; select?: Record<string, boolean> }) => {
        const row = state.tasks.find((item) => item.uuid === where.uuid);
        if (!row) return null;
        if (!select) return { ...row };
        return Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]]));
      }),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.tasks.filter((row) => matches(row, where)).map((row) => ({ ...row }))),
      update: vi.fn(async ({ where, data, include }: { where: { uuid: string }; data: Record<string, unknown>; include?: Record<string, unknown> }) => {
        const row = state.tasks.find((item) => item.uuid === where.uuid);
        if (!row) throw new Error("task missing");
        Object.assign(row, data);
        return {
          ...row,
          acceptanceCriteriaItems: state.criteria.filter((c) => c.taskUuid === row.uuid),
          ...(include?.project ? { project: { uuid: row.projectUuid, name: "Project" } } : {}),
        };
      }),
      updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        let count = 0;
        for (const row of state.tasks.filter((item) => matches(item, where))) {
          Object.assign(row, data);
          count++;
        }
        return { count };
      }),
    },
    proposal: {
      findFirst: vi.fn(async () => null),
    },
    taskDependency: {
      findMany: vi.fn(async ({ where, select }: { where: { taskUuid?: string }; select?: unknown }) => {
        void select;
        return state.dependencies.filter((row) => !where.taskUuid || row.taskUuid === where.taskUuid).map((row) => ({ ...row }));
      }),
    },
    sessionTaskCheckin: {
      findMany: vi.fn(async () => state.checkins.map((row) => ({ ...row }))),
    },
    acceptanceCriterion: {
      findMany: vi.fn(async ({ where, select }: { where: { taskUuid: string }; select?: Record<string, boolean> }) => {
        const rows = state.criteria.filter((row) => row.taskUuid === where.taskUuid);
        if (!select) return rows.map((row) => ({ ...row }));
        return rows.map((row) => Object.fromEntries(Object.keys(select).filter((key) => select[key]).map((key) => [key, row[key]])));
      }),
      updateMany: vi.fn(async ({ where, data }: { where: { taskUuid: string }; data: Record<string, unknown> }) => {
        let count = 0;
        for (const row of state.criteria.filter((item) => item.taskUuid === where.taskUuid)) {
          Object.assign(row, data);
          count++;
        }
        return { count };
      }),
    },
    activity: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (data.action === state.failActivityAction) throw new Error(`injected ${String(data.action)} failure`);
        const row = { uuid: `activity-${++state.activitySequence}`, createdAt: new Date(), ...data };
        state.activities.push(row);
        return row;
      }),
      createMany: vi.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
        for (const item of data) await (db.activity as { create: (args: unknown) => unknown }).create({ data: item });
        return { count: data.length };
      }),
    },
    comment: {
      count: vi.fn(async () => 0),
    },
    agentInstance: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.instances.find((row) => matches(row, where)) ?? null),
    },
  };

  function reset() {
    state.templates = [{ uuid: "tpl-1", companyUuid: "co-1", isDefault: true, revision: 3 }];
    state.configs = [{
      uuid: "cfg-1", companyUuid: "co-1", projectUuid: "pr-1", templateUuid: "tpl-1",
      mode: "inherit", automationMode: "manual_gates", automationMaxConsecutive: 2,
      templateRevisionAtOverride: null,
    }];
    state.statuses = [
      { uuid: "st-todo", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "todo", label: "To Do", sortOrder: 0, lifecycleCategory: "todo", enterCoreStatus: null, isInitial: true, isTerminal: false, archivedAt: null },
      { uuid: "st-progress", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "in_progress", label: "In Progress", sortOrder: 1, lifecycleCategory: "in_progress", enterCoreStatus: null, isInitial: false, isTerminal: false, archivedAt: null },
      { uuid: "st-verify", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "to_verify", label: "To Verify", sortOrder: 2, lifecycleCategory: "verification", enterCoreStatus: null, isInitial: false, isTerminal: false, archivedAt: null },
      { uuid: "st-done", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "done", label: "Done", sortOrder: 3, lifecycleCategory: "done", enterCoreStatus: null, isInitial: false, isTerminal: true, archivedAt: null },
    ];
    state.transitions = [
      { uuid: "tr-start", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "start", fromStatusUuid: "st-todo", toStatusUuid: "st-progress", sortOrder: 0, automationPolicy: "agent_allowed" },
      { uuid: "tr-submit", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "submit", fromStatusUuid: "st-progress", toStatusUuid: "st-verify", sortOrder: 0, automationPolicy: "agent_allowed" },
      { uuid: "tr-verify", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "verify", fromStatusUuid: "st-verify", toStatusUuid: "st-done", sortOrder: 0, automationPolicy: "inherit" },
      { uuid: "tr-reopen", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "reopen", fromStatusUuid: "st-verify", toStatusUuid: "st-progress", sortOrder: 1, automationPolicy: "agent_allowed" },
    ];
    state.bindings = [];
    state.circuits = [];
    state.tasks = [{
      uuid: "task-1", companyUuid: "co-1", projectUuid: "pr-1", title: "Task", description: null,
      status: "assigned", workflowStatusUuid: "st-todo", priority: "medium", storyPoints: null,
      acceptanceCriteria: null, assigneeType: "agent", assigneeUuid: "agent-assignee", assignedAt: null,
      assignedByType: null, assignedByUuid: null, proposalUuid: null, ideaUuid: null, createdByUuid: "user-1",
      createdAt: new Date("2026-01-01T00:00:00Z"), updatedAt: new Date("2026-01-01T00:00:00Z"),
    }];
    state.dependencies = [];
    state.checkins = [];
    state.criteria = [];
    state.activities = [];
    state.instances = [];
    state.failActivityAction = null;
    state.activitySequence = 0;
  }

  return { state, db, reset };
});

const mockCanActorAccessProject = vi.hoisted(() => vi.fn(async () => true));
const mockEventBus = vi.hoisted(() => ({ emitChange: vi.fn(), emit: vi.fn() }));
const mockDocumentRollup = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@/lib/prisma", () => ({ prisma: fixture.db }));
vi.mock("@/services/project-access.service", () => ({
  canActorAccessProject: mockCanActorAccessProject,
}));
vi.mock("@/lib/event-bus", () => ({ eventBus: mockEventBus }));
vi.mock("@/lib/uuid-resolver", () => ({
  formatAssigneeComplete: vi.fn(async () => null),
  formatCreatedBy: vi.fn(async () => null),
  batchResolveActorIdentities: vi.fn(async () => new Map()),
  batchFormatCreatedBy: vi.fn(async () => new Map()),
  batchGetAssigneeInstanceInfo: vi.fn(async () => new Map()),
  batchResolveAssignmentActors: vi.fn(async () => []),
}));
vi.mock("@/services/comment.service", () => ({ batchCommentCounts: vi.fn(async () => ({})) }));
vi.mock("@/services/document-workflow.service", () => ({ projectDocumentWorkflowTaskRollup: mockDocumentRollup }));

import { updateTask } from "@/services/task.service";
import {
  resumeWorkflowAutomation,
  transitionTaskWorkflow,
  WorkflowTransitionError,
} from "@/services/workflow-transition.service";
import {
  getTaskWorkflowForActor,
  transitionTaskWorkflowAsAgent,
} from "@/services/workflow-agent.service";

const companyUuid = "co-1";
const projectUuid = "pr-1";
const taskUuid = "task-1";

function input(overrides: Record<string, unknown> = {}) {
  return {
    companyUuid,
    projectUuid,
    taskUuid,
    targetStatusUuid: "st-progress",
    actorType: "user",
    actorUuid: "user-1",
    actorKind: "human" as const,
    source: "task_api" as const,
    ...overrides,
  };
}

function taskRow() {
  return fixture.state.tasks.find((task) => task.uuid === taskUuid)!;
}
function circuitRow() {
  return fixture.state.circuits.find((circuit) => circuit.taskUuid === taskUuid);
}
function activities(action?: string) {
  return fixture.state.activities.filter((activity) => !action || activity.action === action);
}

beforeEach(() => {
  fixture.reset();
  vi.clearAllMocks();
  mockCanActorAccessProject.mockResolvedValue(true);
});

describe("transitionTaskWorkflow directed execution and core synchronization", () => {
  it("executes a valid directed edge atomically and writes workflow/core audit state", async () => {
    taskRow().proposalUuid = "proposal-1";
    const result = await transitionTaskWorkflow(input());

    expect(result.ok).toBe(true);
    expect(result.transitionUuid).toBe("tr-start");
    expect(result.fromCoreStatus).toBe("assigned");
    expect(result.toCoreStatus).toBe("in_progress");
    expect(taskRow().workflowStatusUuid).toBe("st-progress");
    expect(taskRow().status).toBe("in_progress");
    expect(activities("workflow_transitioned")).toHaveLength(1);
    expect(activities("workflow_status_entered")).toHaveLength(1);
    expect(activities("execution_started")).toHaveLength(1);
    expect(circuitRow()).toMatchObject({ consecutiveAutomatedCount: 0, pausedAt: null });
    expect(mockEventBus.emitChange).toHaveBeenCalledWith(expect.objectContaining({
      entityType: "task", entityUuid: taskUuid, action: "updated",
    }));
    expect(mockDocumentRollup).toHaveBeenCalledWith(taskUuid);
  });

  it("rejects an absent directed edge without changing workflow/core state", async () => {
    await expect(transitionTaskWorkflow(input({ targetStatusUuid: "st-done" }))).rejects.toMatchObject({
      code: "invalid_transition",
    });

    expect(taskRow()).toMatchObject({ status: "assigned", workflowStatusUuid: "st-todo" });
    expect(activities("workflow_transition_rejected")).toHaveLength(1);
    expect(activities("workflow_status_entered")).toHaveLength(0);
    expect(mockEventBus.emitChange).not.toHaveBeenCalled();
  });

  it("lets a configured workflow edge synchronize a core jump outside the legacy adjacency matrix", async () => {
    fixture.state.transitions.push({
      uuid: "tr-fast-done", companyUuid, scopeType: "template", scopeUuid: "tpl-1", key: "fast_done",
      fromStatusUuid: "st-todo", toStatusUuid: "st-done", sortOrder: 1, automationPolicy: "manual_only",
    });

    const result = await transitionTaskWorkflow(input({ targetStatusUuid: "st-done" }));

    expect(result).toMatchObject({ fromCoreStatus: "assigned", toCoreStatus: "done", coreStatusChanged: true });
    expect(taskRow()).toMatchObject({ status: "done", workflowStatusUuid: "st-done" });
    expect(activities("workflow_transitioned")).toHaveLength(1);
  });

  it("requires an explicit target when the current workflow status fans out", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });

    await expect(transitionTaskWorkflow(input({ targetStatusUuid: undefined }))).rejects.toMatchObject({
      code: "explicit_target_required",
      status: 400,
    });

    expect(taskRow()).toMatchObject({ status: "to_verify", workflowStatusUuid: "st-verify" });
    const rejection = activities("workflow_transition_rejected")[0];
    expect(rejection.value).toMatchObject({ reason: "explicit_target_required", outgoingTransitionCount: 2 });
  });

  it("selects an exact fan-out edge by transitionUuid", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });

    const result = await transitionTaskWorkflow(input({ targetStatusUuid: undefined, transitionUuid: "tr-reopen" }));

    expect(result.transitionUuid).toBe("tr-reopen");
    expect(taskRow()).toMatchObject({ status: "in_progress", workflowStatusUuid: "st-progress" });
  });

  it("rejects expectedWorkflowStatusUuid mismatch as stale_source inside the lock", async () => {
    await expect(transitionTaskWorkflow(input({
      expectedWorkflowStatusUuid: "st-verify",
    }))).rejects.toMatchObject({ code: "stale_source" });

    expect(taskRow()).toMatchObject({ status: "assigned", workflowStatusUuid: "st-todo" });
    const rejection = activities("workflow_transition_rejected")[0];
    expect(rejection.value).toMatchObject({ reason: "stale_source", actualWorkflowStatusUuid: "st-todo" });
    expect(activities("workflow_status_entered")).toHaveLength(0);
    expect(mockEventBus.emit).not.toHaveBeenCalledWith("activity", expect.objectContaining({ action: "workflow_status_entered" }));
  });

  it("enforces dependencies and honors force only for a human forced transition", async () => {
    fixture.state.dependencies.push({
      taskUuid,
      dependsOnUuid: "blocker-1",
      dependsOn: { companyUuid, uuid: "blocker-1", title: "Blocker", status: "open", assigneeType: null, assigneeUuid: null },
    });

    await expect(transitionTaskWorkflow(input())).rejects.toMatchObject({ code: "blocked_by_dependencies" });
    expect(taskRow().status).toBe("assigned");

    const forced = await transitionTaskWorkflow(input({ force: true }));
    expect(forced.toCoreStatus).toBe("in_progress");
    expect(activities("force_status_change")).toHaveLength(1);
  });

  it("does not let an agent force through unresolved dependencies", async () => {
    fixture.state.tasks[0].status = "assigned";
    fixture.state.bindings.push({
      uuid: "bind-todo", companyUuid, projectUuid, statusUuid: "st-todo", enabled: true,
      primaryAgentUuid: "agent-workflow", backupAgentUuid: null,
      primaryAgentInstanceUuid: null, backupAgentInstanceUuid: null, instructions: null,
    });
    fixture.state.dependencies.push({
      taskUuid,
      dependsOnUuid: "blocker-1",
      dependsOn: { companyUuid, uuid: "blocker-1", title: "Blocker", status: "open", assigneeType: null, assigneeUuid: null },
    });

    await expect(transitionTaskWorkflow(input({
      actorType: "agent", actorUuid: "agent-workflow", actorKind: "workflow_agent", source: "automation", force: true,
    }))).rejects.toMatchObject({ code: "blocked_by_dependencies" });
    expect(activities("force_status_change")).toHaveLength(0);
  });

  it("resets acceptance criteria when a workflow reopen maps out of to_verify", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.criteria.push({
      uuid: "ac-1", taskUuid, description: "required", required: true, sortOrder: 0,
      status: "passed", evidence: "admin", devStatus: "passed", devEvidence: "dev",
      markedByType: "user", markedBy: "u", markedAt: new Date(),
      devMarkedByType: "agent", devMarkedBy: "a", devMarkedAt: new Date(),
    });

    await transitionTaskWorkflow(input({ targetStatusUuid: "st-progress" }));

    expect(taskRow()).toMatchObject({ status: "in_progress", workflowStatusUuid: "st-progress" });
    expect(fixture.state.criteria[0]).toMatchObject({ status: "pending", devStatus: "pending", evidence: null, devEvidence: null });
  });

  it("enforces the acceptance gate for manual completion", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.criteria.push({
      uuid: "ac-1", taskUuid, description: "required", required: true, sortOrder: 0,
      status: "pending", evidence: null, devStatus: "passed", devEvidence: "dev",
    });

    await expect(transitionTaskWorkflow(input({ targetStatusUuid: "st-done" }))).rejects.toMatchObject({
      code: "acceptance_criteria_gate",
    });
    expect(taskRow()).toMatchObject({ status: "to_verify", workflowStatusUuid: "st-verify" });
  });

  it("keeps human completion on the manual acceptance gate even when source metadata says automation", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.configs[0].automationMode = "full_auto";
    fixture.state.transitions.find((transition) => transition.uuid === "tr-verify")!.automationPolicy = "final_completion_allowed";
    fixture.state.criteria.push({
      uuid: "ac-1", taskUuid, description: "required", required: true, sortOrder: 0,
      status: "pending", evidence: null, devStatus: "passed", devEvidence: "dev evidence",
    });

    await expect(transitionTaskWorkflow(input({ targetStatusUuid: "st-done", source: "automation" }))).rejects.toMatchObject({
      code: "acceptance_criteria_gate",
    });
    expect(circuitRow()).toBeUndefined();
  });

  it("rolls back task, circuit, and audit writes when the transaction fails", async () => {
    fixture.state.failActivityAction = "workflow_transitioned";

    await expect(transitionTaskWorkflow(input())).rejects.toThrow("injected workflow_transitioned failure");

    expect(taskRow()).toMatchObject({ status: "assigned", workflowStatusUuid: "st-todo" });
    expect(circuitRow()).toBeUndefined();
    expect(fixture.state.activities).toHaveLength(0);
    expect(mockEventBus.emitChange).not.toHaveBeenCalled();
  });
});

describe("workflow actor authorization and automation budget", () => {
  beforeEach(() => {
    Object.assign(taskRow(), { status: "in_progress", workflowStatusUuid: "st-progress" });
    fixture.state.bindings.push(
      {
        uuid: "bind-progress", companyUuid, projectUuid, statusUuid: "st-progress", enabled: true,
        primaryAgentUuid: "agent-workflow", backupAgentUuid: "agent-backup",
        primaryAgentInstanceUuid: null, backupAgentInstanceUuid: null, instructions: "work",
      },
      {
        uuid: "bind-verify", companyUuid, projectUuid, statusUuid: "st-verify", enabled: true,
        primaryAgentUuid: "agent-workflow", backupAgentUuid: null,
        primaryAgentInstanceUuid: null, backupAgentInstanceUuid: null, instructions: "review",
      },
    );
  });

  it("increments consecutive automated transitions, pauses at budget, and blocks further automation", async () => {
    const first = await transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }));
    expect(first.automation).toMatchObject({ consecutiveAutomatedCount: 1, paused: false });

    const second = await transitionTaskWorkflow(input({
      targetStatusUuid: "st-progress", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }));
    expect(second.automation).toMatchObject({ consecutiveAutomatedCount: 2, paused: true });
    expect(circuitRow()).toMatchObject({ consecutiveAutomatedCount: 2 });
    expect(circuitRow()?.pausedAt).toBeTruthy();
    expect(activities("workflow_automation_paused")).toHaveLength(1);
    const entry = activities("workflow_status_entered").at(-1);
    expect(entry?.value).toMatchObject({ deliveryRecipientRole: "none", stalledOutcome: "automation_paused" });

    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "automation_paused" });
    expect(taskRow().workflowStatusUuid).toBe("st-progress");
  });

  it("manual human movement resets the automation circuit", async () => {
    fixture.state.circuits.push({
      uuid: "circuit-1", companyUuid, taskUuid, consecutiveAutomatedCount: 2,
      pausedAt: new Date("2026-01-02T00:00:00Z"), lastEntryEventKey: "old",
    });

    const result = await transitionTaskWorkflow(input({ targetStatusUuid: "st-verify" }));

    expect(result.automation.reset).toBe(true);
    expect(circuitRow()).toMatchObject({ consecutiveAutomatedCount: 0, pausedAt: null, lastEntryEventKey: null });
  });

  it("explicit editor resume resets paused automation state", async () => {
    fixture.state.circuits.push({
      uuid: "circuit-1", companyUuid, taskUuid, consecutiveAutomatedCount: 2,
      pausedAt: new Date("2026-01-02T00:00:00Z"), lastEntryEventKey: "old",
    });

    const circuit = await resumeWorkflowAutomation({
      companyUuid, projectUuid, taskUuid, actorType: "user", actorUuid: "user-1",
    });

    expect(circuit).toMatchObject({ consecutiveAutomatedCount: 0, pausedAt: null, lastEntryEventKey: null });
    expect(activities("workflow_automation_resumed")).toHaveLength(1);
  });

  it("rejects a non-bound workflow agent", async () => {
    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-other",
      actorKind: "workflow_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "workflow_binding_required", status: 403 });
    expect(taskRow().workflowStatusUuid).toBe("st-progress");
  });

  it("permits the task assignee through the legacy-compatible agent lane without automation attribution", async () => {
    const result = await transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-assignee",
      actorKind: "assignee_agent", source: "mcp",
    }));

    expect(result).toMatchObject({ ok: true, transitionUuid: "tr-submit", toCoreStatus: "to_verify" });
    expect(result.automation).toMatchObject({ automated: false, consecutiveAutomatedCount: 0 });
    expect(taskRow()).toMatchObject({
      status: "to_verify",
      workflowStatusUuid: "st-verify",
      assigneeType: "agent",
      assigneeUuid: "agent-assignee",
    });
    expect(activities("workflow_transitioned")[0].value).toMatchObject({ actorKind: "assignee_agent", source: "mcp" });
  });

  it("rejects a non-assignee agent using the legacy-compatible assignee lane", async () => {
    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-other",
      actorKind: "assignee_agent", source: "mcp",
    }))).rejects.toMatchObject({ code: "assignee_required", status: 403 });

    expect(taskRow()).toMatchObject({ status: "in_progress", workflowStatusUuid: "st-progress" });
    expect(activities("workflow_transition_rejected")[0].value).toMatchObject({ reason: "assignee_required" });
  });

  it("permits the configured backup logical agent", async () => {
    const result = await transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-backup",
      actorKind: "workflow_agent", source: "automation",
    }));
    expect(result.ok).toBe(true);
    expect(mockCanActorAccessProject).toHaveBeenCalledWith(
      companyUuid,
      { type: "agent", uuid: "agent-backup" },
      projectUuid,
      "viewer",
      expect.anything(),
    );
  });

  it("rejects a bound workflow agent without project viewer access and audits the denial", async () => {
    mockCanActorAccessProject.mockResolvedValue(false);

    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "project_access_denied", status: 403 });

    expect(taskRow().workflowStatusUuid).toBe("st-progress");
    expect(activities("workflow_transition_rejected")[0].value).toMatchObject({ reason: "project_access_denied" });
  });

  it("manual_only edges reject workflow agents", async () => {
    fixture.state.transitions.find((transition) => transition.uuid === "tr-submit")!.automationPolicy = "manual_only";
    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "manual_only_transition" });
  });

  it("automated final completion requires full_auto, final policy, and dev-passed evidence", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.configs[0].automationMode = "full_auto";
    fixture.state.transitions.find((transition) => transition.uuid === "tr-verify")!.automationPolicy = "final_completion_allowed";
    fixture.state.criteria.push({
      uuid: "ac-1", taskUuid, description: "required", required: true, sortOrder: 0,
      status: "pending", evidence: null, devStatus: "passed", devEvidence: "implementation evidence",
    });

    const result = await transitionTaskWorkflow(input({
      targetStatusUuid: "st-done", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }));

    expect(result.toCoreStatus).toBe("done");
    const finalAudit = activities("workflow_final_completion_auto")[0];
    expect(finalAudit).toMatchObject({ actorType: "agent", actorUuid: "agent-workflow" });
    expect(finalAudit.value).toMatchObject({
      actorUuid: "agent-workflow",
      actorKind: "workflow_agent",
      transitionUuid: "tr-verify",
      criteriaSnapshot: [
        { uuid: "ac-1", required: true, devStatus: "passed", hasEvidence: true, devEvidence: "implementation evidence" },
      ],
    });
  });

  it("full_auto also allows a protected final edge whose policy inherits the project allowance", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.configs[0].automationMode = "full_auto";
    fixture.state.criteria.push({
      uuid: "ac-1", taskUuid, description: "required", required: true, sortOrder: 0,
      status: "pending", evidence: null, devStatus: "passed", devEvidence: "implementation evidence",
    });

    const result = await transitionTaskWorkflow(input({
      targetStatusUuid: "st-done", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }));

    expect(result.toCoreStatus).toBe("done");
    expect(activities("workflow_final_completion_auto")).toHaveLength(1);
  });

  it("agent_handoff keeps protected final completion human-gated even when the edge opts in", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.configs[0].automationMode = "agent_handoff";
    fixture.state.transitions.find((transition) => transition.uuid === "tr-verify")!.automationPolicy = "final_completion_allowed";

    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-done", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "final_completion_human_gate", status: 403 });
    expect(taskRow()).toMatchObject({ status: "to_verify", workflowStatusUuid: "st-verify" });
  });

  it("full_auto does not treat an agent_allowed non-final policy as final-completion permission", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.configs[0].automationMode = "full_auto";
    fixture.state.transitions.find((transition) => transition.uuid === "tr-verify")!.automationPolicy = "agent_allowed";

    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-done", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "final_completion_human_gate", status: 403 });
    expect(taskRow().status).toBe("to_verify");
  });

  it("manual_gates rejects an inherit non-final edge while agent_handoff permits it", async () => {
    fixture.state.transitions.find((transition) => transition.uuid === "tr-submit")!.automationPolicy = "inherit";

    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "automation_policy_denied", status: 403 });
    expect(taskRow().workflowStatusUuid).toBe("st-progress");

    fixture.state.configs[0].automationMode = "agent_handoff";
    const result = await transitionTaskWorkflow(input({
      targetStatusUuid: "st-verify", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }));
    expect(result).toMatchObject({ ok: true, transitionUuid: "tr-submit" });
    expect(taskRow().workflowStatusUuid).toBe("st-verify");
  });

  it.each(["pending", "failed"] as const)("rejects automated final completion when a required criterion is dev-%s", async (devStatus) => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.configs[0].automationMode = "full_auto";
    fixture.state.transitions.find((transition) => transition.uuid === "tr-verify")!.automationPolicy = "final_completion_allowed";
    fixture.state.criteria.push({
      uuid: "ac-1", taskUuid, description: "required", required: true, sortOrder: 0,
      status: "pending", evidence: null, devStatus, devEvidence: "implementation evidence",
    });

    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-done", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "acceptance_criteria_not_ready" });

    expect(taskRow()).toMatchObject({ status: "to_verify", workflowStatusUuid: "st-verify" });
    expect((activities("workflow_transition_rejected")[0].value as { invalidCriteria: unknown }).invalidCriteria).toEqual([
      expect.objectContaining({ uuid: "ac-1", devStatus }),
    ]);
    expect(activities("workflow_final_completion_auto")).toHaveLength(0);
  });

  it("rejects automated final completion when required evidence is missing", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.configs[0].automationMode = "full_auto";
    fixture.state.transitions.find((transition) => transition.uuid === "tr-verify")!.automationPolicy = "final_completion_allowed";
    fixture.state.criteria.push({
      uuid: "ac-1", taskUuid, description: "required", required: true, sortOrder: 0,
      status: "pending", evidence: null, devStatus: "passed", devEvidence: null,
    });

    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-done", actorType: "agent", actorUuid: "agent-workflow",
      actorKind: "workflow_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "acceptance_criteria_not_ready" });
    expect(taskRow().status).toBe("to_verify");
  });

  it("does not let an assignee agent self-label as automation to bypass the manual acceptance gate", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    fixture.state.configs[0].automationMode = "full_auto";
    fixture.state.transitions.find((transition) => transition.uuid === "tr-verify")!.automationPolicy = "final_completion_allowed";
    fixture.state.criteria.push({
      uuid: "ac-1", taskUuid, description: "required", required: true, sortOrder: 0,
      status: "pending", evidence: null, devStatus: "passed", devEvidence: "dev evidence",
    });

    await expect(transitionTaskWorkflow(input({
      targetStatusUuid: "st-done", actorType: "agent", actorUuid: "agent-assignee",
      actorKind: "assignee_agent", source: "automation",
    }))).rejects.toMatchObject({ code: "acceptance_criteria_gate" });

    expect(taskRow()).toMatchObject({ status: "to_verify", workflowStatusUuid: "st-verify" });
    expect(activities("workflow_final_completion_auto")).toHaveLength(0);
    expect(circuitRow()).toBeUndefined();
  });
});

describe("legacy core reverse projection", () => {
  it("projects a legacy in_progress -> to_verify update into the configured workflow state", async () => {
    Object.assign(taskRow(), { status: "in_progress", workflowStatusUuid: "st-progress", proposalUuid: "proposal-1" });

    const updated = await updateTask(taskUuid, { status: "to_verify" }, { actorType: "agent", actorUuid: "agent-assignee" });

    expect(updated.status).toBe("to_verify");
    expect(taskRow().workflowStatusUuid).toBe("st-verify");
    expect(activities("workflow_compatibility_projection")).toHaveLength(0);
    expect(mockDocumentRollup).toHaveBeenCalledWith(taskUuid);
  });

  it("keeps a custom workflow status already in the resulting lifecycle category", async () => {
    fixture.state.statuses.push({
      uuid: "st-review-custom", companyUuid, scopeType: "template", scopeUuid: "tpl-1", key: "review_custom",
      label: "Review", sortOrder: 2, lifecycleCategory: "verification", enterCoreStatus: null,
      isInitial: false, isTerminal: false, archivedAt: null,
    });
    Object.assign(taskRow(), { status: "in_progress", workflowStatusUuid: "st-review-custom" });

    await updateTask(taskUuid, { status: "to_verify" }, { actorType: "agent", actorUuid: "agent-assignee" });

    expect(taskRow().workflowStatusUuid).toBe("st-review-custom");
  });

  it("direct-projects with a compatibility audit warning when no configured path exists", async () => {
    Object.assign(taskRow(), { status: "in_progress", workflowStatusUuid: "st-progress" });
    // Remove every route into Done. Legacy admin close remains valid on the core
    // plane, so reverse projection must repair board state as a system path.
    fixture.state.transitions = fixture.state.transitions.filter((transition) => transition.toStatusUuid !== "st-done");

    await updateTask(taskUuid, { status: "closed" }, { actorType: "agent", actorUuid: "agent-assignee" });

    expect(taskRow()).toMatchObject({ status: "closed", workflowStatusUuid: "st-done" });
    expect(activities("workflow_compatibility_projection")).toHaveLength(1);
    expect(activities("workflow_compatibility_projection")[0].value).toMatchObject({ reason: "no_configured_path" });
  });
});

describe("agent-facing workflow read and scoped execution service", () => {
  function bindStatus(statusUuid: string, overrides: Record<string, unknown> = {}) {
    fixture.state.bindings.push({
      uuid: `bind-${statusUuid}`, companyUuid, projectUuid, statusUuid, enabled: true,
      primaryAgentUuid: null, backupAgentUuid: null,
      primaryAgentInstanceUuid: null, backupAgentInstanceUuid: null,
      instructions: "Complete this column, then transition explicitly",
      ...overrides,
    });
  }

  it("returns effective state, binding instructions, automation budget, and caller-specific allowed transitions", async () => {
    bindStatus("st-todo", {
      primaryAgentInstanceUuid: "inst-primary",
      backupAgentUuid: "agent-backup",
    });
    fixture.state.instances.push({ uuid: "inst-primary", companyUuid, agentUuid: "agent-primary" });
    Object.assign(fixture.state.statuses[0], { id: 11 });
    Object.assign(fixture.state.transitions[0], { id: 12 });
    Object.assign(fixture.state.bindings[0], { id: 13 });

    const result = await getTaskWorkflowForActor({
      companyUuid,
      taskUuid,
      actor: { type: "agent", uuid: "agent-backup" },
    });

    expect(result).toMatchObject({
      taskUuid,
      projectUuid,
      coreStatus: "assigned",
      workflowStatusUuid: "st-todo",
      instructions: "Complete this column, then transition explicitly",
      outgoingTransitionCount: 1,
      explicitTargetRequired: false,
    });
    expect(result.workflow).toMatchObject({ automationMode: "manual_gates" });
    expect(mockCanActorAccessProject).toHaveBeenCalledWith(
      companyUuid,
      { type: "agent", uuid: "agent-backup" },
      projectUuid,
      "viewer",
      expect.anything(),
    );
    expect(result.workflowStatus).toMatchObject({ key: "todo", lifecycleCategory: "todo" });
    expect(result.activeBinding).toMatchObject({
      statusUuid: "st-todo",
      logicalPrimaryAgentUuid: "agent-primary",
      logicalBackupAgentUuid: "agent-backup",
    });
    expect(result.actor).toMatchObject({
      actorUuid: "agent-backup",
      actorKind: "workflow_agent",
      bindingRole: "backup",
      assigneeLogicalAgentUuid: "agent-assignee",
      canTransition: true,
    });
    expect(result.automation).toMatchObject({
      mode: "manual_gates", maxConsecutive: 2, budget: 2,
      consecutiveAutomatedCount: 0, paused: false,
    });
    expect(result.allowedTransitions).toHaveLength(1);
    expect(result.allowedTransitions[0]).toMatchObject({
      uuid: "tr-start", toStatusUuid: "st-progress", allowed: true,
    });
    expect(JSON.stringify(result.workflow)).not.toContain("\"id\"");
  });

  it("evaluates fan-out transitions without choosing a path and keeps protected completion human-gated", async () => {
    Object.assign(taskRow(), { status: "to_verify", workflowStatusUuid: "st-verify" });
    bindStatus("st-verify", { primaryAgentUuid: "agent-workflow" });

    const result = await getTaskWorkflowForActor({
      companyUuid,
      taskUuid,
      actor: { type: "agent", uuid: "agent-workflow" },
    });

    expect(result.explicitTargetRequired).toBe(true);
    expect(result.outgoingTransitions).toHaveLength(2);
    expect(result.allowedTransitions.map((transition) => transition.uuid)).toEqual(["tr-reopen"]);
    expect(result.outgoingTransitions.find((transition) => transition.uuid === "tr-verify")).toMatchObject({
      allowed: false,
      rejectionReason: "final_completion_human_gate",
      protectedFinal: true,
    });
    expect(result.outgoingTransitions.find((transition) => transition.uuid === "tr-reopen")).toMatchObject({
      allowed: true,
      rejectionReason: null,
    });
  });

  it("returns binding rejection details for a wrong logical agent without mutating the task", async () => {
    bindStatus("st-todo", { primaryAgentUuid: "agent-workflow" });

    const result = await getTaskWorkflowForActor({
      companyUuid,
      taskUuid,
      actor: { type: "agent", uuid: "agent-other" },
    });

    expect(result.actor).toMatchObject({ actorKind: "workflow_agent", bindingRole: null, canTransition: false });
    expect(result.allowedTransitions).toHaveLength(0);
    expect(result.outgoingTransitions[0]).toMatchObject({
      allowed: false,
      rejectionReason: "workflow_binding_required",
    });
    expect(taskRow()).toMatchObject({ status: "assigned", workflowStatusUuid: "st-todo" });
  });

  it("resolves a missing stored workflow status lazily for read output without persisting a repair", async () => {
    taskRow().workflowStatusUuid = null;

    const result = await getTaskWorkflowForActor({
      companyUuid,
      taskUuid,
      actor: { type: "agent", uuid: "agent-assignee" },
    });

    expect(result).toMatchObject({
      workflowStatusUuid: "st-todo",
      storedWorkflowStatusUuid: null,
      workflowStatusResolvedLazily: true,
    });
    expect(taskRow().workflowStatusUuid).toBeNull();
  });

  it("denies the read when the caller lacks project viewer access", async () => {
    mockCanActorAccessProject.mockResolvedValueOnce(false);

    await expect(getTaskWorkflowForActor({
      companyUuid,
      taskUuid,
      actor: { type: "agent", uuid: "agent-backup" },
    })).rejects.toMatchObject({ code: "project_access_denied", status: 403 });
  });

  it("executes as an instance-pinned backup logical agent without changing task assignment", async () => {
    bindStatus("st-todo", { backupAgentInstanceUuid: "inst-backup" });
    fixture.state.instances.push({ uuid: "inst-backup", companyUuid, agentUuid: "agent-backup" });

    const result = await transitionTaskWorkflowAsAgent({
      companyUuid,
      taskUuid,
      actorUuid: "agent-backup",
      targetStatusUuid: "st-progress",
      expectedWorkflowStatusUuid: "st-todo",
    });

    expect(result).toMatchObject({ ok: true, transitionUuid: "tr-start", toCoreStatus: "in_progress" });
    expect(taskRow()).toMatchObject({
      status: "in_progress",
      workflowStatusUuid: "st-progress",
      assigneeType: "agent",
      assigneeUuid: "agent-assignee",
    });
    expect(activities("workflow_transitioned")[0]).toMatchObject({ actorType: "agent", actorUuid: "agent-backup" });
    expect(circuitRow()).toMatchObject({ consecutiveAutomatedCount: 1 });
  });

  it("uses the legacy-compatible assignee lane when no enabled binding matches the caller", async () => {
    const result = await transitionTaskWorkflowAsAgent({
      companyUuid,
      taskUuid,
      actorUuid: "agent-assignee",
      targetStatusUuid: "st-progress",
    });

    expect(result.ok).toBe(true);
    expect(taskRow()).toMatchObject({ status: "in_progress", workflowStatusUuid: "st-progress" });
    expect(circuitRow()).toMatchObject({ consecutiveAutomatedCount: 0 });
  });

  it("rejects an unbound non-assignee through the scoped workflow lane with an audited rejection", async () => {
    await expect(transitionTaskWorkflowAsAgent({
      companyUuid,
      taskUuid,
      actorUuid: "agent-other",
      targetStatusUuid: "st-progress",
    })).rejects.toMatchObject({ code: "workflow_binding_required", status: 403 });

    expect(taskRow()).toMatchObject({ status: "assigned", workflowStatusUuid: "st-todo" });
    expect(activities("workflow_transition_rejected")[0].value).toMatchObject({
      reason: "workflow_binding_required",
      actorKind: "workflow_agent",
      source: "mcp",
    });
  });
});

describe("error type", () => {
  it("carries the exact stale_source code for REST mapping", () => {
    expect(new WorkflowTransitionError("stale_source", "stale", 409)).toMatchObject({
      code: "stale_source", status: 409,
    });
  });
});
