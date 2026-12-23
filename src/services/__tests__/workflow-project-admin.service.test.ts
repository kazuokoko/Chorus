import { beforeEach, describe, expect, it, vi } from "vitest";

// Stateful service-integration fixture for project workflow administration.
// It exercises the real copy-on-first-override implementation and mutation
// services together, with transaction rollback semantics in the fake client.
const fixture = vi.hoisted(() => {
  const state = {
    templates: [] as Record<string, unknown>[],
    configs: [] as Record<string, unknown>[],
    statuses: [] as Record<string, unknown>[],
    transitions: [] as Record<string, unknown>[],
    bindings: [] as Record<string, unknown>[],
    tasks: [] as Record<string, unknown>[],
    activities: [] as Record<string, unknown>[],
    agents: [] as Record<string, unknown>[],
    instances: [] as Record<string, unknown>[],
    sequence: 0,
  };
  const clone = <T,>(value: T): T => structuredClone(value);
  const uuid = (prefix: string) => `${prefix}-${++state.sequence}`;
  function matches(row: Record<string, unknown>, where: Record<string, unknown> = {}): boolean {
    if (where.OR && Array.isArray(where.OR)) {
      const or = (where.OR as Record<string, unknown>[]).some((part) => matches(row, part));
      const rest = { ...where };
      delete rest.OR;
      return or && matches(row, rest);
    }
    return Object.entries(where).every(([key, expected]) => {
      if (expected && typeof expected === "object" && !Array.isArray(expected)) {
        const record = expected as Record<string, unknown>;
        if ("in" in record) return (record.in as unknown[]).includes(row[key]);
        if ("notIn" in record) return !(record.notIn as unknown[]).includes(row[key]);
      }
      return row[key] === expected;
    });
  }
  function sorted(rows: Record<string, unknown>[]) {
    return rows.sort((a, b) => Number(a.sortOrder ?? 0) - Number(b.sortOrder ?? 0));
  }

  const db: Record<string, unknown> = {
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => {
      const snapshot = clone(state);
      try {
        return await fn(db);
      } catch (error) {
        Object.assign(state, snapshot);
        throw error;
      }
    }),
    workflowTemplate: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.templates.find((row) => matches(row, where)) ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { uuid: uuid("template"), revision: 1, ...data };
        state.templates.push(row);
        return row;
      }),
    },
    projectWorkflowConfig: {
      findUnique: vi.fn(async ({ where }: { where: { projectUuid: string } }) =>
        state.configs.find((row) => row.projectUuid === where.projectUuid) ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { uuid: uuid("config"), ...data };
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
        sorted(state.statuses.filter((row) => matches(row, where))).map((row) => ({ ...row }))),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { uuid: uuid("status"), archivedAt: null, ...data };
        state.statuses.push(row);
        return row;
      }),
      update: vi.fn(async ({ where, data }: { where: { uuid: string }; data: Record<string, unknown> }) => {
        const row = state.statuses.find((item) => item.uuid === where.uuid);
        if (!row) throw new Error("status missing");
        Object.assign(row, data);
        return row;
      }),
      delete: vi.fn(async ({ where }: { where: { uuid: string } }) => {
        const index = state.statuses.findIndex((item) => item.uuid === where.uuid);
        if (index < 0) throw new Error("status missing");
        return state.statuses.splice(index, 1)[0];
      }),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const doomed = state.statuses.filter((row) => matches(row, where));
        state.statuses = state.statuses.filter((row) => !doomed.includes(row));
        return { count: doomed.length };
      }),
    },
    workflowTransition: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        sorted(state.transitions.filter((row) => matches(row, where))).map((row) => ({ ...row }))),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { uuid: uuid("transition"), ...data };
        state.transitions.push(row);
        return row;
      }),
      createMany: vi.fn(async ({ data }: { data: Record<string, unknown>[] }) => {
        const rows = data.map((item) => ({ uuid: uuid("transition"), ...item }));
        state.transitions.push(...rows);
        return { count: rows.length };
      }),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const doomed = state.transitions.filter((row) => matches(row, where));
        state.transitions = state.transitions.filter((row) => !doomed.includes(row));
        return { count: doomed.length };
      }),
    },
    workflowStatusAgentBinding: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.bindings.filter((row) => matches(row, where)).map((row) => ({ ...row }))),
      update: vi.fn(async ({ where, data }: { where: { uuid: string }; data: Record<string, unknown> }) => {
        const row = state.bindings.find((item) => item.uuid === where.uuid);
        if (!row) throw new Error("binding missing");
        Object.assign(row, data);
        return row;
      }),
      upsert: vi.fn(async ({ where, create, update }: {
        where: { projectUuid_statusUuid: { projectUuid: string; statusUuid: string } };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        const key = where.projectUuid_statusUuid;
        let row = state.bindings.find((item) => item.projectUuid === key.projectUuid && item.statusUuid === key.statusUuid);
        if (row) Object.assign(row, update);
        else {
          row = { uuid: uuid("binding"), ...create };
          state.bindings.push(row);
        }
        return row;
      }),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const doomed = state.bindings.filter((row) => matches(row, where));
        state.bindings = state.bindings.filter((row) => !doomed.includes(row));
        return { count: doomed.length };
      }),
    },
    task: {
      // Every fixture task is linked to a column; the real-database suite covers unlinked ones.
      groupBy: vi.fn(async () => []),
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.tasks.find((row) => matches(row, where)) ?? null),
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.tasks.filter((row) => matches(row, where)).map((row) => ({ ...row }))),
      update: vi.fn(async ({ where, data }: { where: { uuid: string }; data: Record<string, unknown> }) => {
        const row = state.tasks.find((item) => item.uuid === where.uuid);
        if (!row) throw new Error("task missing");
        Object.assign(row, data);
        return row;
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
    activity: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { uuid: uuid("activity"), createdAt: new Date(), ...data };
        state.activities.push(row);
        return row;
      }),
    },
    agent: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.agents.find((row) => matches(row, where)) ?? null),
    },
    agentInstance: {
      findFirst: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
        state.instances.find((row) => matches(row, where)) ?? null),
    },
  };

  function seedTemplate(companyUuid = "co-1", scopeUuid = "tpl-1") {
    return [
      { uuid: "tpl-todo", companyUuid, scopeType: "template", scopeUuid, key: "todo", label: "To Do", sortOrder: 0, lifecycleCategory: "todo", enterCoreStatus: null, isInitial: true, isTerminal: false, isSystemSeeded: true, archivedAt: null },
      { uuid: "tpl-progress", companyUuid, scopeType: "template", scopeUuid, key: "in_progress", label: "In Progress", sortOrder: 1, lifecycleCategory: "in_progress", enterCoreStatus: null, isInitial: false, isTerminal: false, isSystemSeeded: true, archivedAt: null },
      { uuid: "tpl-verify", companyUuid, scopeType: "template", scopeUuid, key: "to_verify", label: "To Verify", sortOrder: 2, lifecycleCategory: "verification", enterCoreStatus: null, isInitial: false, isTerminal: false, isSystemSeeded: true, archivedAt: null },
      { uuid: "tpl-done", companyUuid, scopeType: "template", scopeUuid, key: "done", label: "Done", sortOrder: 3, lifecycleCategory: "done", enterCoreStatus: null, isInitial: false, isTerminal: true, isSystemSeeded: true, archivedAt: null },
    ];
  }

  function reset() {
    state.sequence = 0;
    state.templates = [{ uuid: "tpl-1", companyUuid: "co-1", isDefault: true, revision: 7 }];
    state.configs = [{
      uuid: "cfg-1", companyUuid: "co-1", projectUuid: "pr-1", templateUuid: "tpl-1", mode: "inherit",
      templateRevisionAtOverride: null, automationMode: "manual_gates", automationMaxConsecutive: 8,
    }];
    state.statuses = seedTemplate();
    state.transitions = [
      { uuid: "tpl-tr-start", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "start", label: "Start", fromStatusUuid: "tpl-todo", toStatusUuid: "tpl-progress", sortOrder: 0, automationPolicy: "inherit" },
      { uuid: "tpl-tr-submit", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "submit", label: "Submit", fromStatusUuid: "tpl-progress", toStatusUuid: "tpl-verify", sortOrder: 0, automationPolicy: "inherit" },
      { uuid: "tpl-tr-verify", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "verify", label: "Verify", fromStatusUuid: "tpl-verify", toStatusUuid: "tpl-done", sortOrder: 0, automationPolicy: "inherit" },
      { uuid: "tpl-tr-reopen", companyUuid: "co-1", scopeType: "template", scopeUuid: "tpl-1", key: "reopen", label: "Reopen", fromStatusUuid: "tpl-verify", toStatusUuid: "tpl-progress", sortOrder: 1, automationPolicy: "inherit" },
    ];
    state.bindings = [{
      uuid: "binding-template-progress", companyUuid: "co-1", projectUuid: "pr-1", statusUuid: "tpl-progress",
      primaryAgentUuid: "agent-1", primaryAgentInstanceUuid: null, backupAgentUuid: null, backupAgentInstanceUuid: null,
      instructions: "do work", enabled: true,
    }];
    state.tasks = [{
      uuid: "task-1", companyUuid: "co-1", projectUuid: "pr-1", status: "assigned", workflowStatusUuid: "tpl-todo",
    }];
    state.activities = [];
    state.agents = [{ uuid: "agent-1", companyUuid: "co-1", ownerUuid: "u-editor" }];
    state.instances = [{ uuid: "inst-1", companyUuid: "co-1", agentUuid: "agent-1" }];
  }

  return { state, db, reset };
});

const mockCanActorAccessProject = vi.hoisted(() => vi.fn(async () => true));
const mockEventBus = vi.hoisted(() => ({ emitChange: vi.fn(), emit: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: fixture.db }));
vi.mock("@/services/project-access.service", () => ({ canActorAccessProject: mockCanActorAccessProject }));
vi.mock("@/lib/event-bus", () => ({ eventBus: mockEventBus }));

import {
  createProjectWorkflowStatus,
  deleteProjectWorkflowStatus,
  getEffectiveWorkflow,
  materializeProjectWorkflowOverride,
  replaceProjectWorkflowTransitions,
  resetProjectWorkflowToTemplate,
  serializeEffectiveWorkflow,
  updateProjectWorkflowStatus,
  upsertProjectWorkflowStatusBinding,
} from "@/services/workflow.service";

const companyUuid = "co-1";
const projectUuid = "pr-1";
const actor = { actorType: "user", actorUuid: "u-editor" };

function config() {
  return fixture.state.configs.find((row) => row.projectUuid === projectUuid)!;
}
function projectStatuses() {
  return fixture.state.statuses.filter((row) => row.scopeType === "project" && row.scopeUuid === projectUuid);
}
function templateStatuses() {
  return fixture.state.statuses.filter((row) => row.scopeType === "template" && row.scopeUuid === "tpl-1");
}
function projectStatusByKey(key: string) {
  return projectStatuses().find((row) => row.key === key)!;
}
function activities(action = "workflow_configured") {
  return fixture.state.activities.filter((row) => row.action === action);
}

beforeEach(() => {
  fixture.reset();
  vi.clearAllMocks();
  mockCanActorAccessProject.mockResolvedValue(true);
});

describe("effective workflow serialization and project override service", () => {
  it("serializes inherited ordered statuses, adjacency, bindings, provenance and automation settings", async () => {
    const effective = serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid));

    expect(effective).toMatchObject({
      mode: "inherit", provenance: "template", scopeUuid: "tpl-1", templateUuid: "tpl-1",
      automationMode: "manual_gates", automationMaxConsecutive: 8,
    });
    expect(effective.statuses.map((status) => status.key)).toEqual(["todo", "in_progress", "to_verify", "done"]);
    expect(effective.adjacency["tpl-progress"].map((row) => row.key)).toEqual(["submit"]);
    expect(effective.bindings).toHaveLength(1);
    expect(Object.isFrozen(effective.statuses)).toBe(true);
  });

  it("materializes override, preserves provenance, remaps graph/bindings, updates settings, and audits", async () => {
    const result = await materializeProjectWorkflowOverride(
      companyUuid,
      projectUuid,
      { automationMode: "agent_handoff", automationMaxConsecutive: 5 },
      actor,
    );

    expect(result.remapped).toBe(true);
    expect(config()).toMatchObject({
      mode: "override", templateRevisionAtOverride: 7,
      automationMode: "agent_handoff", automationMaxConsecutive: 5,
    });
    expect(projectStatuses()).toHaveLength(4);
    expect(result.remappedTaskCount).toBe(1);
    expect(fixture.state.tasks[0].workflowStatusUuid).toBe(projectStatusByKey("todo").uuid);
    expect(result.workflow.provenance).toBe("project");
    expect(result.workflow.bindings[0].statusUuid).toBe(projectStatusByKey("in_progress").uuid);
    expect(result.workflow.bindings[0].statusUuid).not.toBe("tpl-progress");
    const copiedStart = result.workflow.transitions.find((row) => row.key === "start");
    expect(copiedStart?.fromStatusUuid).toBe(projectStatusByKey("todo").uuid);
    expect(copiedStart?.toStatusUuid).toBe(projectStatusByKey("in_progress").uuid);
    expect(activities()[0].value).toMatchObject({ operation: "materialize_override", templateRevisionAtOverride: 7 });
    expect(mockEventBus.emitChange).toHaveBeenCalledWith(expect.objectContaining({ entityType: "project", entityUuid: projectUuid }));
  });

  it("keeps foreign company rows outside the effective company/project scope", async () => {
    fixture.state.statuses.push({
      uuid: "foreign", companyUuid: "co-2", scopeType: "template", scopeUuid: "tpl-1", key: "foreign",
      label: "Foreign", sortOrder: 0, lifecycleCategory: "todo", isInitial: true, isTerminal: false, archivedAt: null,
    });
    const effective = serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid));
    expect(effective.statuses.some((status) => status.uuid === "foreign")).toBe(false);
  });
});

describe("project status service operations", () => {
  it("creates a status after copy-on-first-edit and rejects duplicate keys", async () => {
    const result = await createProjectWorkflowStatus(
      companyUuid,
      projectUuid,
      { key: "review", label: "Review", lifecycleCategory: "verification", sortOrder: 2 },
      actor,
    );

    expect(result.status).toMatchObject({ scopeType: "project", scopeUuid: projectUuid, key: "review" });
    expect(config().mode).toBe("override");
    await expect(createProjectWorkflowStatus(
      companyUuid,
      projectUuid,
      { key: "review", label: "Duplicate", lifecycleCategory: "verification" },
      actor,
    )).rejects.toMatchObject({ code: "duplicate_status_key" });
  });

  it("accepts a template status UUID for first edit and remaps it to the copied project status", async () => {
    const result = await updateProjectWorkflowStatus(
      companyUuid,
      projectUuid,
      "tpl-todo",
      { label: "Backlog", color: "#123456" },
      actor,
    );

    expect(config().mode).toBe("override");
    expect(result.status.uuid).toBe(projectStatusByKey("todo").uuid);
    expect(result.status.uuid).not.toBe("tpl-todo");
    expect(projectStatusByKey("todo")).toMatchObject({ label: "Backlog", color: "#123456" });
  });

  it("can archive and unarchive a non-structural project status", async () => {
    const created = await createProjectWorkflowStatus(
      companyUuid,
      projectUuid,
      { key: "review", label: "Review", lifecycleCategory: "verification" },
      actor,
    );
    const statusUuid = created.status.uuid as string;

    const archived = await updateProjectWorkflowStatus(companyUuid, projectUuid, statusUuid, { archived: true }, actor);
    expect(archived.status.archivedAt).toBeTruthy();
    expect(archived.workflow.statuses.some((status) => status.uuid === statusUuid)).toBe(false);

    const restored = await updateProjectWorkflowStatus(companyUuid, projectUuid, statusUuid, { archived: false }, actor);
    expect(restored.status.archivedAt).toBeNull();
    expect(restored.workflow.statuses.some((status) => status.uuid === statusUuid)).toBe(true);
  });

  it("deletes an in-use status only with a same-category migration target and atomically remaps tasks", async () => {
    await createProjectWorkflowStatus(
      companyUuid,
      projectUuid,
      { key: "backlog", label: "Backlog", lifecycleCategory: "todo", isInitial: true, sortOrder: -1 },
      actor,
    );
    const copiedTodo = projectStatusByKey("todo");
    const backlog = projectStatusByKey("backlog");
    fixture.state.tasks[0].workflowStatusUuid = copiedTodo.uuid;

    const result = await deleteProjectWorkflowStatus(
      companyUuid,
      projectUuid,
      copiedTodo.uuid as string,
      { migrationTargetStatusUuid: backlog.uuid as string },
      actor,
    );

    expect(result.migratedTaskCount).toBe(1);
    expect(fixture.state.tasks[0].workflowStatusUuid).toBe(backlog.uuid);
    expect(fixture.state.statuses.some((row) => row.uuid === copiedTodo.uuid)).toBe(false);
    expect(fixture.state.transitions.some((row) => row.fromStatusUuid === copiedTodo.uuid || row.toStatusUuid === copiedTodo.uuid)).toBe(false);
  });

  it("rejects deletion of an in-use status without migration without changing state", async () => {
    await materializeProjectWorkflowOverride(companyUuid, projectUuid, {}, actor);
    const copiedTodo = projectStatusByKey("todo");
    fixture.state.tasks[0].workflowStatusUuid = copiedTodo.uuid;
    const statusCount = fixture.state.statuses.length;

    await expect(deleteProjectWorkflowStatus(
      companyUuid,
      projectUuid,
      copiedTodo.uuid as string,
      {},
      actor,
    )).rejects.toMatchObject({ code: "status_in_use" });
    expect(fixture.state.statuses).toHaveLength(statusCount);
    expect(fixture.state.tasks[0].workflowStatusUuid).toBe(copiedTodo.uuid);
  });
});

describe("project transition replacement", () => {
  it("atomically replaces the graph using immutable status keys", async () => {
    const result = await replaceProjectWorkflowTransitions(
      companyUuid,
      projectUuid,
      [
        { key: "start", fromStatusKey: "todo", toStatusKey: "in_progress", automationPolicy: "agent_allowed" },
        { key: "submit", fromStatusKey: "in_progress", toStatusKey: "to_verify", automationPolicy: "agent_allowed" },
        { key: "verify", fromStatusKey: "to_verify", toStatusKey: "done", automationPolicy: "final_completion_allowed" },
      ],
      actor,
    );

    expect(result.transitionCount).toBe(3);
    expect(result.workflow.transitions).toHaveLength(3);
    const verify = result.workflow.transitions.find((row) => row.key === "verify");
    expect(verify).toMatchObject({
      fromStatusUuid: projectStatusByKey("to_verify").uuid,
      toStatusUuid: projectStatusByKey("done").uuid,
      automationPolicy: "final_completion_allowed",
    });
  });

  it("rejects duplicate/self/dangling graph input before deleting the existing graph", async () => {
    await materializeProjectWorkflowOverride(companyUuid, projectUuid, {}, actor);
    const before = fixture.state.transitions.length;

    await expect(replaceProjectWorkflowTransitions(
      companyUuid,
      projectUuid,
      [
        { key: "bad", fromStatusKey: "todo", toStatusKey: "todo" },
      ],
      actor,
    )).rejects.toMatchObject({ code: "self_loop_transition" });
    expect(fixture.state.transitions).toHaveLength(before);

    await expect(replaceProjectWorkflowTransitions(
      companyUuid,
      projectUuid,
      [
        { key: "a", fromStatusKey: "todo", toStatusKey: "missing" },
      ],
      actor,
    )).rejects.toMatchObject({ code: "dangling_status_reference" });
    expect(fixture.state.transitions).toHaveLength(before);
  });
});

describe("agent binding service operations", () => {
  it("upserts a validated binding through first-edit status remapping", async () => {
    const result = await upsertProjectWorkflowStatusBinding(
      companyUuid,
      projectUuid,
      "tpl-progress",
      { primaryAgentInstanceUuid: "inst-1", backupAgentUuid: "agent-1", instructions: "new instructions" },
      actor,
    );

    expect(config().mode).toBe("override");
    expect(result.binding).toMatchObject({
      statusUuid: projectStatusByKey("in_progress").uuid,
      primaryAgentUuid: null,
      primaryAgentInstanceUuid: "inst-1",
      backupAgentUuid: "agent-1",
      instructions: "new instructions",
      enabled: true,
    });
    expect(mockCanActorAccessProject).toHaveBeenCalledWith(
      companyUuid,
      { type: "agent", uuid: "agent-1" },
      projectUuid,
      "viewer",
      expect.anything(),
    );
  });

  it("rejects invalid target shape before materializing or writing", async () => {
    await expect(upsertProjectWorkflowStatusBinding(
      companyUuid,
      projectUuid,
      "tpl-progress",
      { primaryAgentUuid: "agent-1", primaryAgentInstanceUuid: "inst-1" },
      actor,
    )).rejects.toMatchObject({ code: "invalid_primary_target" });
    expect(config().mode).toBe("inherit");
  });

  it("rejects a binding target without project editor access", async () => {
    mockCanActorAccessProject.mockResolvedValue(false);
    await expect(upsertProjectWorkflowStatusBinding(
      companyUuid,
      projectUuid,
      "tpl-progress",
      { primaryAgentUuid: "agent-1" },
      actor,
    )).rejects.toMatchObject({ code: "binding_target_access_denied" });
  });
});

describe("reset to template", () => {
  it("requires per-task migration, atomically remaps tasks, deletes override rows, and returns to inheritance", async () => {
    await materializeProjectWorkflowOverride(companyUuid, projectUuid, {}, actor);
    const copiedTodo = projectStatusByKey("todo");
    fixture.state.tasks[0].workflowStatusUuid = copiedTodo.uuid;

    await expect(resetProjectWorkflowToTemplate(companyUuid, projectUuid, {}, actor)).rejects.toMatchObject({
      code: "missing_status_migration",
    });
    expect(projectStatuses().length).toBeGreaterThan(0);

    const result = await resetProjectWorkflowToTemplate(
      companyUuid,
      projectUuid,
      { [copiedTodo.uuid as string]: "tpl-todo" },
      actor,
    );

    expect(result.reset).toBe(true);
    expect(result.migratedTaskCount).toBe(1);
    expect(fixture.state.tasks[0].workflowStatusUuid).toBe("tpl-todo");
    expect(projectStatuses()).toHaveLength(0);
    expect(fixture.state.transitions.filter((row) => row.scopeType === "project")).toHaveLength(0);
    expect(fixture.state.bindings).toHaveLength(0);
    expect(config()).toMatchObject({ mode: "inherit", templateRevisionAtOverride: null, templateUuid: "tpl-1" });
    expect(result.workflow.provenance).toBe("template");
  });

  it("rejects category-changing migration targets", async () => {
    await materializeProjectWorkflowOverride(companyUuid, projectUuid, {}, actor);
    const copiedTodo = projectStatusByKey("todo");
    await expect(resetProjectWorkflowToTemplate(
      companyUuid,
      projectUuid,
      { [copiedTodo.uuid as string]: "tpl-done" },
      actor,
    )).rejects.toMatchObject({ code: "invalid_migration_target" });
  });
});
