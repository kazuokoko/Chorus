/**
 * End-to-end verification and compatibility hardening for the custom
 * Jira-like workflow feature — real PostgreSQL (embedded PGlite) proof.
 *
 * Unlike the mocked unit suites (workflow.service.test.ts,
 * workflow-transition.service.test.ts, workflow-agent-trigger.test.ts),
 * every test here runs the REAL service layer against a real migrated
 * database: no prisma mocks, no service mocks. The real notification
 * listener is imported so the activity -> notification -> daemon turn
 * pipeline executes in-process exactly as it does in production.
 *
 * Coverage (task d53415c3 acceptance criteria):
 *  AC1 — full E2E: add a Reopened column, connect to_verify -> Reopened
 *        -> in_progress, bind primary/backup agents, move a task into it,
 *        wake the bound agent, move onward through the graph.
 *  AC2 — company template revision propagation to inheriting projects,
 *        override isolation, blocked/migrated deletion of in-use statuses.
 *  AC3 — offline hard-pinned primary is notify-only (no reroute); backup
 *        receives the wake; stalled when backup unavailable.
 *  AC4 — legacy compatibility: default workflow preserves four-column
 *        behavior; legacy updateTask status flows project into workflow
 *        state; dependency/acceptance gates intact.
 *  AC5 — full-auto final completion evidence gates.
 *  AC6 — loop-guard budget/pause/resume on a cyclic workflow.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";

const state = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));

// Redis off: the event bus stays in-process, exactly the single-instance
// production fallback the notification pipeline is designed for.
vi.stubEnv("REDIS_URL", "");
vi.stubEnv("REDIS_HOST", "");

type Db = PrismaClient;

let database: PGlite;
let server: PGLiteSocketServer;
let directory: string;
let pool: pg.Pool;
let db: Db;

let workflowService: typeof import("../workflow.service");
let templateService: typeof import("../workflow-template.service");
let transitionService: typeof import("../workflow-transition.service");
let agentService: typeof import("../workflow-agent.service");
let taskService: typeof import("../task.service");
let notificationListener: typeof import("../notification-listener");

async function waitFor<T>(fn: () => Promise<T | null | false>, timeoutMs = 8000, intervalMs = 40): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

beforeAll(async () => {
  database = new PGlite();
  const migrations = (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
  for (const migration of migrations) {
    await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
  }
  directory = await mkdtemp(join(tmpdir(), "chorus-workflow-e2e-"));
  server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
  await server.start();
  pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
  db = new PrismaClient({ adapter: new PrismaPg(pool) });
  state.db = db;
  workflowService = await import("../workflow.service");
  templateService = await import("../workflow-template.service");
  transitionService = await import("../workflow-transition.service");
  agentService = await import("../workflow-agent.service");
  taskService = await import("../task.service");
  // Importing the listener subscribes it to the real event bus — the same
  // auto-wiring production relies on.
  notificationListener = await import("../notification-listener");
}, 60_000);

afterAll(async () => {
  // The production listener is deliberately fire-and-forget; integration
  // teardown is the one place where those asynchronous notification writes must
  // be quiesced explicitly, otherwise they can race PGlite pool shutdown.
  await notificationListener?.waitForNotificationListenerIdleForTests();
  await db?.$disconnect();
  await pool?.end();
  await server?.stop();
  await database?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

// ===== Fixture helpers =====

interface BaseFixture {
  companyUuid: string;
  userUuid: string;
  projectUuid: string;
  templateUuid: string;
  templateStatuses: Array<{ uuid: string; key: string }>;
}

async function seedBase(): Promise<BaseFixture> {
  const companyUuid = (await db.company.create({ data: { name: `wf-e2e-${randomUUID().slice(0, 8)}` } })).uuid;
  const userUuid = (await db.user.create({ data: { companyUuid, oidcSub: randomUUID(), name: "Editor" } })).uuid;
  const projectUuid = (await db.project.create({
    data: { companyUuid, name: "workflow project", visibility: "public", createdByUuid: userUuid },
  })).uuid;
  const template = await workflowService.ensureCompanyDefaultTemplate(companyUuid, userUuid);
  await workflowService.ensureProjectWorkflowConfig(companyUuid, projectUuid, userUuid);
  const templateStatuses = await db.workflowStatus.findMany({
    where: { companyUuid, scopeType: "template", scopeUuid: template.uuid },
    select: { uuid: true, key: true },
  });
  return { companyUuid, userUuid, projectUuid, templateUuid: template.uuid, templateStatuses };
}

async function makeAgent(companyUuid: string, ownerUuid: string, name: string): Promise<string> {
  return (await db.agent.create({
    data: { companyUuid, ownerUuid, name, roles: ["developer_agent"] },
  })).uuid;
}

async function makeConnection(
  companyUuid: string,
  agentUuid: string,
  host: string,
  cwd: string | null,
  online = true,
): Promise<string> {
  return (await db.daemonConnection.create({
    data: {
      companyUuid,
      agentUuid,
      clientType: "codex",
      host,
      cwd,
      status: online ? "online" : "offline",
      lastSeenAt: new Date(),
      ...(online ? {} : { disconnectedAt: new Date() }),
    },
  })).uuid;
}

async function makeInstance(
  companyUuid: string,
  agentUuid: string,
  host: string,
  cwd: string | null,
): Promise<string> {
  return (await db.agentInstance.create({
    data: { companyUuid, agentUuid, host, cwd },
  })).uuid;
}

async function makeTask(
  companyUuid: string,
  projectUuid: string,
  createdByUuid: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  return (await db.task.create({
    data: {
      companyUuid,
      projectUuid,
      title: `task-${randomUUID().slice(0, 8)}`,
      status: "open",
      createdByUuid,
      ...extra,
    },
  })).uuid;
}

function statusUuidByKey(statuses: Array<{ uuid: string; key: string }>, key: string): string {
  const found = statuses.find((status) => status.key === key);
  if (!found) throw new Error(`status ${key} missing`);
  return found.uuid;
}

async function effectiveStatuses(companyUuid: string, projectUuid: string) {
  const effective = await workflowService.getEffectiveWorkflow(companyUuid, projectUuid);
  return effective.statuses as Array<{ uuid: string; key: string; lifecycleCategory: string }>;
}

async function activitiesFor(taskUuid: string, action: string) {
  return db.activity.findMany({
    where: { targetType: "task", targetUuid: taskUuid, action },
    orderBy: { createdAt: "asc" },
  });
}

const humanActor = (userUuid: string) => ({
  actorType: "user",
  actorUuid: userUuid,
  actorKind: "human" as const,
  source: "board" as const,
});

// ===== AC1 — full end-to-end scenario =====

describe("AC1: end-to-end custom column, bindings, wake and onward graph execution", () => {
  it("drives a task through a custom Reopened column with agent binding wake and agent onward transition", async () => {
    const base = await seedBase();
    const { companyUuid, userUuid, projectUuid } = base;

    // --- Configure: add the Reopened column (copy-on-first-edit materializes
    // the project override), then connect to_verify -> Reopened -> in_progress.
    const reopened = await workflowService.createProjectWorkflowStatus(
      companyUuid,
      projectUuid,
      {
        key: "reopened",
        label: "Reopened",
        lifecycleCategory: "in_progress",
        enterCoreStatus: "in_progress",
        sortOrder: 3,
      },
      humanActor(userUuid),
    );
    const reopenedUuid = reopened.status.uuid;
    const statuses = await effectiveStatuses(companyUuid, projectUuid);
    const todoUuid = statusUuidByKey(statuses, "todo");
    const inProgressUuid = statusUuidByKey(statuses, "in_progress");
    const toVerifyUuid = statusUuidByKey(statuses, "to_verify");
    const doneUuid = statusUuidByKey(statuses, "done");

    await workflowService.replaceProjectWorkflowTransitions(
      companyUuid,
      projectUuid,
      [
        { key: "start", fromStatusUuid: todoUuid, toStatusUuid: inProgressUuid },
        { key: "submit_review", fromStatusUuid: inProgressUuid, toStatusUuid: toVerifyUuid, automationPolicy: "agent_allowed" },
        { key: "verify_done", fromStatusUuid: toVerifyUuid, toStatusUuid: doneUuid, automationPolicy: "final_completion_allowed" },
        { key: "reopen", fromStatusUuid: toVerifyUuid, toStatusUuid: reopenedUuid },
        { key: "resume_work", fromStatusUuid: reopenedUuid, toStatusUuid: inProgressUuid, automationPolicy: "agent_allowed" },
      ],
      humanActor(userUuid),
    );

    // --- Bind primary (instance-pinned) + backup agents to the Reopened column.
    const primaryAgent = await makeAgent(companyUuid, userUuid, "primary-fixer");
    const backupAgent = await makeAgent(companyUuid, userUuid, "backup-fixer");
    const assigneeAgent = await makeAgent(companyUuid, userUuid, "assignee-dev");
    const primaryInstance = await makeInstance(companyUuid, primaryAgent, "host-a", "/repo/main");
    await makeConnection(companyUuid, primaryAgent, "host-a", "/repo/main", true);
    await makeConnection(companyUuid, backupAgent, "host-b", "/repo/main", true);

    await workflowService.upsertProjectWorkflowStatusBinding(
      companyUuid,
      projectUuid,
      reopenedUuid,
      {
        primaryAgentInstanceUuid: primaryInstance,
        backupAgentUuid: backupAgent,
        instructions: "Re-triage the regression and resume implementation.",
      },
      humanActor(userUuid),
    );

    // --- Seed a task already sitting in to_verify (as if the assignee had
    // submitted it): walk it forward through the graph as the human board actor.
    const taskUuid = await makeTask(companyUuid, projectUuid, userUuid, {
      assigneeType: "agent",
      assigneeUuid: assigneeAgent,
      status: "assigned",
    });

    const human = humanActor(userUuid);
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: inProgressUuid, ...human,
    });
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: toVerifyUuid, ...human,
    });
    let task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.status).toBe("to_verify");
    expect(task.workflowStatusUuid).toBe(toVerifyUuid);

    // --- THE DRAG: human moves the task into the custom Reopened column.
    const dragResult = await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: reopenedUuid, ...human,
    });
    expect(dragResult.toWorkflowStatusUuid).toBe(reopenedUuid);
    expect(dragResult.toCoreStatus).toBe("in_progress");

    task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.workflowStatusUuid).toBe(reopenedUuid);
    // Core lifecycle synchronization: entering Reopened maps to in_progress.
    expect(task.status).toBe("in_progress");

    // --- Audit rows committed atomically with the transition.
    const transitioned = await activitiesFor(taskUuid, "workflow_transitioned");
    expect(transitioned.length).toBeGreaterThanOrEqual(3);
    const lastTransition = transitioned[transitioned.length - 1];
    const transitionValue = lastTransition.value as Record<string, unknown>;
    expect(transitionValue.toWorkflowStatusUuid).toBe(reopenedUuid);
    expect(transitionValue.transitionKey).toBe("reopen");

    const entered = await activitiesFor(taskUuid, "workflow_status_entered");
    const entryValue = entered[entered.length - 1].value as Record<string, unknown>;
    expect(entryValue.toWorkflowStatusKey).toBe("reopened");
    expect(entryValue.deliveryRecipientRole).toBe("primary");
    expect(typeof entryValue.entryEventKey).toBe("string");

    // --- The wake pipeline: real listener creates a notification for the
    // primary logical agent and a workflow_status daemon turn (primary is online).
    const primaryNotification = await waitFor(async () =>
      db.notification.findFirst({
        where: {
          companyUuid,
          recipientType: "agent",
          recipientUuid: primaryAgent,
          action: "workflow_status_entered",
          entityUuid: taskUuid,
        },
      }),
    );
    expect(primaryNotification.message).toContain("Reopened");
    expect(primaryNotification.message).toContain("Re-triage the regression");

    // Exactly one workflow wake for this entry, addressed to the primary —
    // the backup stays silent while the primary is online.
    const primaryTurn = await waitFor(async () =>
      db.daemonSessionTurn.findFirst({
        where: { trigger: "workflow_status", session: { companyUuid, agentUuid: primaryAgent } },
        orderBy: { createdAt: "desc" },
      }),
    );
    expect(primaryTurn.status).toBe("pending");

    // Give the pipeline a settling window, then assert no backup wake/notification.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await db.notification.count({
      where: { companyUuid, recipientType: "agent", recipientUuid: backupAgent, entityUuid: taskUuid },
    })).toBe(0);

    // --- The woken agent inspects its authority exactly as the prompt contract
    // instructs (get task workflow), then executes the onward edge.
    const view = await agentService.getTaskWorkflowForActor({
      companyUuid,
      taskUuid,
      actor: { type: "agent", uuid: primaryAgent },
    });
    expect(view.workflowStatus.key).toBe("reopened");
    expect(view.instructions).toBe("Re-triage the regression and resume implementation.");
    expect(view.activeBinding?.logicalPrimaryAgentUuid).toBe(primaryAgent);
    const allowedKeys = (view.allowedTransitions as Array<{ key: string }>).map((t) => t.key);
    expect(allowedKeys).toContain("resume_work");

    const agentMove = await agentService.transitionTaskWorkflowAsAgent({
      companyUuid,
      taskUuid,
      actorUuid: primaryAgent,
      targetStatusUuid: inProgressUuid,
      expectedWorkflowStatusUuid: reopenedUuid,
    });
    expect(agentMove.toWorkflowStatusUuid).toBe(inProgressUuid);
    expect(agentMove.automation.automated).toBe(true);
    expect(agentMove.automation.consecutiveAutomatedCount).toBe(1);

    task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.workflowStatusUuid).toBe(inProgressUuid);
    // Trigger-only semantics: assignment never changes as a side effect.
    expect(task.assigneeType).toBe("agent");
    expect(task.assigneeUuid).toBe(assigneeAgent);

    // --- Stale-source protection: replaying the same move with the old
    // expected source is rejected and audited, with no state change.
    await expect(agentService.transitionTaskWorkflowAsAgent({
      companyUuid,
      taskUuid,
      actorUuid: primaryAgent,
      targetStatusUuid: inProgressUuid,
      expectedWorkflowStatusUuid: reopenedUuid,
    })).rejects.toMatchObject({ code: "stale_source" });
    const staleRejections = await activitiesFor(taskUuid, "workflow_transition_rejected");
    expect(staleRejections.some((row) => (row.value as Record<string, unknown>).reason === "stale_source")).toBe(true);
  }, 30_000);
});

// ===== AC2 — workspace template revision/override/deletion =====

describe("AC2: company template revision propagation, override isolation, in-use deletion", () => {
  it("propagates template edits to inheriting projects, isolates overrides, and blocks or migrates in-use status deletion", async () => {
    const base = await seedBase();
    const { companyUuid, userUuid, projectUuid, templateUuid } = base;
    const inheriting = projectUuid;
    const overridden = (await db.project.create({
      data: { companyUuid, name: "override project", visibility: "public", createdByUuid: userUuid },
    })).uuid;
    await workflowService.ensureProjectWorkflowConfig(companyUuid, overridden, userUuid);

    // Materialize an override on the second project BEFORE the template edit.
    await workflowService.materializeProjectWorkflowOverride(companyUuid, overridden, {}, humanActor(userUuid));

    const before = await db.workflowTemplate.findUniqueOrThrow({ where: { uuid: templateUuid } });

    // --- Edit the company template: add a "qa" status and rewire the graph.
    const detail = await templateService.getCompanyDefaultTemplateDetail(companyUuid);
    const templateStatuses = detail.statuses as Array<{ uuid: string; key: string }>;
    const todo = statusUuidByKey(templateStatuses, "todo");
    const inProgress = statusUuidByKey(templateStatuses, "in_progress");
    const toVerify = statusUuidByKey(templateStatuses, "to_verify");
    const done = statusUuidByKey(templateStatuses, "done");
    const templateTransitions = (detail.transitions as Array<{ key: string; automationPolicy?: string }>).map((t) => ({
      key: t.key,
      automationPolicy: t.automationPolicy,
    }));

    void templateTransitions;
    const fullStatuses = detail.statuses as Array<{
      uuid: string; key: string; label: string; lifecycleCategory: string;
      enterCoreStatus: string | null; isInitial: boolean; isTerminal: boolean; sortOrder: number;
    }>;
    const keyOf = new Map(fullStatuses.map((s) => [s.uuid, s.key]));
    const fullTransitions = (detail.transitions as Array<{
      key: string; label: string | null; fromStatusUuid: string; toStatusUuid: string;
      sortOrder: number; automationPolicy: string;
    }>).map((t) => ({
      key: t.key,
      label: t.label,
      fromKey: keyOf.get(t.fromStatusUuid) ?? "todo",
      toKey: keyOf.get(t.toStatusUuid) ?? "done",
      sortOrder: t.sortOrder,
      automationPolicy: t.automationPolicy,
    }));
    await templateService.updateCompanyDefaultTemplate(companyUuid, {
      statuses: [
        ...fullStatuses.map((s) => ({
          uuid: s.uuid,
          key: s.key,
          label: s.label,
          lifecycleCategory: s.lifecycleCategory,
          enterCoreStatus: s.enterCoreStatus,
          isInitial: s.isInitial,
          isTerminal: s.isTerminal,
          sortOrder: s.sortOrder,
        })),
        { key: "qa", label: "QA", lifecycleCategory: "in_progress", enterCoreStatus: null, sortOrder: 5 },
      ],
      transitions: [
        ...fullTransitions,
        { key: "enter_qa", fromKey: "in_progress", toKey: "qa" },
        { key: "leave_qa", fromKey: "qa", toKey: "in_progress" },
      ],
    }, { actorType: "user", actorUuid: userUuid });

    const after = await db.workflowTemplate.findUniqueOrThrow({ where: { uuid: templateUuid } });
    expect(after.revision).toBe(before.revision + 1);

    // --- Inheriting project reads the new revision live: qa exists there.
    const inheritedEffective = await workflowService.getEffectiveWorkflow(companyUuid, inheriting);
    expect(inheritedEffective.mode).toBe("inherit");
    expect((inheritedEffective.statuses as Array<{ key: string }>).some((s) => s.key === "qa")).toBe(true);

    // --- Overridden project is isolated from the template edit.
    const overrideEffective = await workflowService.getEffectiveWorkflow(companyUuid, overridden);
    expect(overrideEffective.mode).toBe("override");
    expect((overrideEffective.statuses as Array<{ key: string }>).some((s) => s.key === "qa")).toBe(false);

    // --- Deleting an in-use template status is blocked without a migration target.
    // Put a real task into the template's in_progress status inside the inheriting project.
    const inheritingStatuses = await effectiveStatuses(companyUuid, inheriting);
    const inheritedInProgress = statusUuidByKey(inheritingStatuses, "in_progress");
    const blockedTask = await makeTask(companyUuid, inheriting, userUuid, {
      status: "in_progress",
      workflowStatusUuid: inheritedInProgress,
    });
    void blockedTask;

    const inProgressTemplateUuid = statusUuidByKey(
      (await templateService.getCompanyDefaultTemplateDetail(companyUuid)).statuses as Array<{ uuid: string; key: string }>,
      "in_progress",
    );
    const qaTemplateUuid = statusUuidByKey(
      (await templateService.getCompanyDefaultTemplateDetail(companyUuid)).statuses as Array<{ uuid: string; key: string }>,
      "qa",
    );

    await expect(
      templateService.deleteTemplateStatus(companyUuid, inProgressTemplateUuid, {}, { actorType: "user", actorUuid: userUuid }),
    ).rejects.toThrow();

    // Task untouched by the blocked deletion.
    const untouched = await db.task.findUniqueOrThrow({ where: { uuid: blockedTask } });
    expect(untouched.workflowStatusUuid).toBe(inheritedInProgress);

    // --- With a lifecycle-compatible migration target the deletion migrates
    // in-use tasks across inheriting projects and audits the migration.
    await templateService.deleteTemplateStatus(companyUuid, inProgressTemplateUuid, { migrationTargetUuid: qaTemplateUuid }, { actorType: "user", actorUuid: userUuid });

    const migrated = await db.task.findUniqueOrThrow({ where: { uuid: blockedTask } });
    expect(migrated.workflowStatusUuid).toBe(qaTemplateUuid);
    // In-progress core status is preserved because qa is the same lifecycle category.
    expect(migrated.status).toBe("in_progress");

    // The deletion is audited as a cross-project migration.
    const migrationAudit = await db.activity.findFirst({
      where: { companyUuid, action: "workflow_configured" },
      orderBy: { createdAt: "desc" },
    });
    expect(migrationAudit).not.toBeNull();
    expect((migrationAudit!.value as Record<string, unknown>).event).toBe("template_status_migrated");

    // Inheriting effective workflow no longer contains in_progress; the override still does.
    const afterDelete = await workflowService.getEffectiveWorkflow(companyUuid, inheriting);
    expect((afterDelete.statuses as Array<{ key: string }>).some((s) => s.key === "in_progress")).toBe(false);
    const overrideAfter = await workflowService.getEffectiveWorkflow(companyUuid, overridden);
    expect((overrideAfter.statuses as Array<{ key: string }>).some((s) => s.key === "in_progress")).toBe(true);
  }, 30_000);
});

// ===== AC3 — offline backup routing =====

describe("AC3: offline pinned primary is notify-only; backup receives the wake", () => {
  async function setupBoundColumn(opts: { backupOnline: boolean }) {
    const base = await seedBase();
    const { companyUuid, userUuid, projectUuid } = base;

    const primaryAgent = await makeAgent(companyUuid, userUuid, "pinned-primary");
    const backupAgent = await makeAgent(companyUuid, userUuid, "backup-agent");
    // Hard pin: primary instance at host-offline — NO online connection serves it.
    const primaryInstance = await makeInstance(companyUuid, primaryAgent, "host-offline", "/repo/pinned");
    // The primary IS online elsewhere — arbitrary-instance reroute would pick
    // this connection if the hard pin were not honored.
    const strayConnection = await makeConnection(companyUuid, primaryAgent, "host-elsewhere", "/repo/other", true);
    const backupConnection = await makeConnection(companyUuid, backupAgent, "host-backup", "/repo/b", opts.backupOnline);

    // Bind by the TEMPLATE status uuid — the upsert materializes the override
    // (copy-on-first-edit) and remaps the binding onto the copied project status.
    const preStatuses = await effectiveStatuses(companyUuid, projectUuid);
    const preInProgress = statusUuidByKey(preStatuses, "in_progress");
    await workflowService.upsertProjectWorkflowStatusBinding(
      companyUuid,
      projectUuid,
      preInProgress,
      {
        primaryAgentInstanceUuid: primaryInstance,
        backupAgentUuid: backupAgent,
        instructions: "Execute the column work.",
      },
      humanActor(userUuid),
    );
    // After materialization the effective statuses are the project-scoped copies.
    const inProgressUuid = statusUuidByKey(await effectiveStatuses(companyUuid, projectUuid), "in_progress");

    return { base, inProgressUuid, primaryAgent, backupAgent, primaryInstance, strayConnection, backupConnection };
  }

  it("keeps the offline hard pin notify-only and wakes the configured backup", async () => {
    const { base, inProgressUuid, primaryAgent, backupAgent } = await setupBoundColumn({ backupOnline: true });
    const { companyUuid, userUuid, projectUuid } = base;

    const taskUuid = await makeTask(companyUuid, projectUuid, userUuid);
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: inProgressUuid,
      ...humanActor(userUuid),
    });

    // Backup receives its own notification AND a real workflow_status wake turn.
    await waitFor(async () =>
      db.notification.findFirst({
        where: { companyUuid, recipientType: "agent", recipientUuid: backupAgent, action: "workflow_status_entered", entityUuid: taskUuid },
      }),
    );
    const backupTurn = await waitFor(async () =>
      db.daemonSessionTurn.findFirst({
        where: { trigger: "workflow_status", session: { companyUuid, agentUuid: backupAgent } },
      }),
    );
    expect(backupTurn).not.toBeNull();

    // Primary gets the notification row (notify-only persistence)…
    await waitFor(async () =>
      db.notification.findFirst({
        where: { companyUuid, recipientType: "agent", recipientUuid: primaryAgent, action: "workflow_status_entered", entityUuid: taskUuid },
      }),
    );
    // …but NO wake turn: the pin is offline and the stray online connection of
    // the same agent must NOT be re-routed to.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const primaryTurns = await db.daemonSessionTurn.count({
      where: { trigger: "workflow_status", session: { companyUuid, agentUuid: primaryAgent } },
    });
    expect(primaryTurns).toBe(0);
  }, 30_000);

  it("surfaces a visibly stalled outcome when the backup is also offline", async () => {
    const { base, inProgressUuid, primaryAgent, backupAgent } = await setupBoundColumn({ backupOnline: false });
    const { companyUuid, userUuid, projectUuid } = base;

    const taskUuid = await makeTask(companyUuid, projectUuid, userUuid);
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: inProgressUuid,
      ...humanActor(userUuid),
    });

    // Notifications persist for both targets (offline durability)…
    await waitFor(async () =>
      db.notification.findFirst({
        where: { companyUuid, recipientType: "agent", recipientUuid: backupAgent, action: "workflow_status_entered", entityUuid: taskUuid },
      }),
    );
    await waitFor(async () =>
      db.notification.findFirst({
        where: { companyUuid, recipientType: "agent", recipientUuid: primaryAgent, action: "workflow_status_entered", entityUuid: taskUuid },
      }),
    );
    // …but NO daemon turn is created for either — the workflow is visibly stalled
    // rather than silently lost or arbitrarily rerouted.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const turns = await db.daemonSessionTurn.count({
      where: { trigger: "workflow_status", session: { companyUuid } },
    });
    expect(turns).toBe(0);
  }, 30_000);
});

// ===== AC4 — legacy compatibility regression =====

describe("AC4: legacy core status flows project correctly into the default workflow", () => {
  it("preserves four-column behavior through legacy updateTask transitions", async () => {
    const base = await seedBase();
    const { companyUuid, userUuid, projectUuid } = base;
    const statuses = await effectiveStatuses(companyUuid, projectUuid);
    expect(statuses.map((s) => s.key).sort()).toEqual(["done", "in_progress", "to_verify", "todo"]);
    const todoUuid = statusUuidByKey(statuses, "todo");
    const inProgressUuid = statusUuidByKey(statuses, "in_progress");
    const toVerifyUuid = statusUuidByKey(statuses, "to_verify");
    const doneUuid = statusUuidByKey(statuses, "done");

    const agent = await makeAgent(companyUuid, userUuid, "legacy-dev");
    const taskUuid = await makeTask(companyUuid, projectUuid, userUuid);

    // open -> assigned (legacy atomic claim flow)
    await taskService.claimTask({
      taskUuid, companyUuid, assigneeType: "agent", assigneeUuid: agent,
      assignedByType: "user", assignedByUuid: userUuid,
    });
    let task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.status).toBe("assigned");
    // open and assigned share the todo lifecycle category: the workflow pointer
    // stays in the todo column, exactly the pre-feature four-column behavior.
    expect([null, todoUuid]).toContain(task.workflowStatusUuid);

    // assigned -> in_progress (legacy start)
    await taskService.updateTask(taskUuid, { status: "in_progress" }, { actorType: "agent", actorUuid: agent });
    task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.workflowStatusUuid).toBe(inProgressUuid);

    // in_progress -> to_verify (legacy submit-for-verify path)
    await taskService.updateTask(taskUuid, { status: "to_verify" }, { actorType: "agent", actorUuid: agent });
    task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.workflowStatusUuid).toBe(toVerifyUuid);

    // to_verify -> done (legacy verification) — human actor
    await taskService.updateTask(taskUuid, { status: "done" }, { actorType: "user", actorUuid: userUuid });
    task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.workflowStatusUuid).toBe(doneUuid);
    expect(task.status).toBe("done");

    // done -> in_progress (legacy reopen) projects back into the in_progress column
    await taskService.updateTask(taskUuid, { status: "in_progress" }, { actorType: "user", actorUuid: userUuid });
    task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.workflowStatusUuid).toBe(inProgressUuid);
  }, 30_000);

  it("keeps the dependency gate blocking execution entry through the workflow engine", async () => {
    const base = await seedBase();
    const { companyUuid, userUuid, projectUuid } = base;
    const statuses = await effectiveStatuses(companyUuid, projectUuid);
    const inProgressUuid = statusUuidByKey(statuses, "in_progress");

    const blocker = await makeTask(companyUuid, projectUuid, userUuid);
    const dependent = await makeTask(companyUuid, projectUuid, userUuid);
    await db.taskDependency.create({ data: { taskUuid: dependent, dependsOnUuid: blocker } });

    await expect(transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid: dependent, targetStatusUuid: inProgressUuid,
      ...humanActor(userUuid),
    })).rejects.toMatchObject({ code: "blocked_by_dependencies" });

    const task = await db.task.findUniqueOrThrow({ where: { uuid: dependent } });
    expect(task.status).toBe("open");

    // Resolve the dependency (done) and the gate opens.
    await db.task.update({ where: { uuid: blocker }, data: { status: "done" } });
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid: dependent, targetStatusUuid: inProgressUuid,
      ...humanActor(userUuid),
    });
    const moved = await db.task.findUniqueOrThrow({ where: { uuid: dependent } });
    expect(moved.status).toBe("in_progress");
    expect(moved.workflowStatusUuid).toBe(inProgressUuid);
  }, 30_000);
});

// ===== AC5 — full-auto final completion evidence gates =====

describe("AC5: full-auto final completion requires dev-passed criteria with evidence", () => {
  async function setupFullAuto() {
    const base = await seedBase();
    const { companyUuid, userUuid, projectUuid } = base;
    await workflowService.updateProjectWorkflowSettings(
      companyUuid, projectUuid, { automationMode: "full_auto" }, humanActor(userUuid),
    );
    const preStatuses = await effectiveStatuses(companyUuid, projectUuid);
    const preToVerifyUuid = statusUuidByKey(preStatuses, "to_verify");

    // Bound agent on to_verify; final edge policy final_completion_allowed.
    const workerAgent = await makeAgent(companyUuid, userUuid, "auto-worker");
    await makeConnection(companyUuid, workerAgent, "host-auto", "/repo/a", true);
    await workflowService.upsertProjectWorkflowStatusBinding(
      companyUuid, projectUuid, preToVerifyUuid,
      { primaryAgentUuid: workerAgent, instructions: "Verify and complete." },
      humanActor(userUuid),
    );
    // Template default already wires to_verify -> done with inherit policy; the
    // override materializes on binding upsert, so re-set the graph with the
    // final edge explicitly opted in.
    const projectStatuses = await effectiveStatuses(companyUuid, projectUuid);
    const todo = statusUuidByKey(projectStatuses, "todo");
    const inProgress = statusUuidByKey(projectStatuses, "in_progress");
    const verify = statusUuidByKey(projectStatuses, "to_verify");
    const doneS = statusUuidByKey(projectStatuses, "done");
    await workflowService.replaceProjectWorkflowTransitions(
      companyUuid, projectUuid,
      [
        { key: "start", fromStatusUuid: todo, toStatusUuid: inProgress },
        { key: "submit_review", fromStatusUuid: inProgress, toStatusUuid: verify, automationPolicy: "agent_allowed" },
        { key: "verify_done", fromStatusUuid: verify, toStatusUuid: doneS, automationPolicy: "final_completion_allowed" },
        { key: "reopen", fromStatusUuid: verify, toStatusUuid: inProgress },
      ],
      humanActor(userUuid),
    );
    // Re-read AFTER materialization: the effective statuses are project-scoped
    // copies with fresh UUIDs; callers must use these for transitions.
    const postStatuses = await effectiveStatuses(companyUuid, projectUuid);
    return {
      base,
      workerAgent,
      toVerifyUuid: statusUuidByKey(postStatuses, "to_verify"),
      doneUuid: statusUuidByKey(postStatuses, "done"),
      inProgressUuid: statusUuidByKey(postStatuses, "in_progress"),
    };
  }

  async function moveToVerify(companyUuid: string, projectUuid: string, userUuid: string, taskUuid: string, inProgressUuid: string, toVerifyUuid: string) {
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: inProgressUuid, ...humanActor(userUuid),
    });
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: toVerifyUuid, ...humanActor(userUuid),
    });
  }

  it("completes automatically when every required criterion is dev-passed with evidence, audited as final-completion-auto", async () => {
    const { base, workerAgent, toVerifyUuid, doneUuid, inProgressUuid } = await setupFullAuto();
    const { companyUuid, userUuid, projectUuid } = base;
    const taskUuid = await makeTask(companyUuid, projectUuid, userUuid);
    await db.acceptanceCriterion.create({
      data: {
        taskUuid, description: "it works", required: true,
        devStatus: "passed", devEvidence: "verified in the real-db e2e run",
      },
    });
    await moveToVerify(companyUuid, projectUuid, userUuid, taskUuid, inProgressUuid, toVerifyUuid);

    const result = await agentService.transitionTaskWorkflowAsAgent({
      companyUuid, taskUuid, actorUuid: workerAgent, targetStatusUuid: doneUuid,
    });
    expect(result.toCoreStatus).toBe("done");

    const finalAudit = await activitiesFor(taskUuid, "workflow_final_completion_auto");
    expect(finalAudit.length).toBe(1);
    const value = finalAudit[0].value as Record<string, unknown>;
    const snapshot = value.criteriaSnapshot as Array<{ devStatus: string; hasEvidence: boolean }>;
    expect(snapshot[0].devStatus).toBe("passed");
    expect(snapshot[0].hasEvidence).toBe(true);
  }, 30_000);

  it("rejects automated completion when evidence is missing and keeps the task in place", async () => {
    const { base, workerAgent, toVerifyUuid, doneUuid, inProgressUuid } = await setupFullAuto();
    const { companyUuid, userUuid, projectUuid } = base;
    const taskUuid = await makeTask(companyUuid, projectUuid, userUuid);
    await db.acceptanceCriterion.create({
      data: { taskUuid, description: "no evidence", required: true, devStatus: "passed", devEvidence: null },
    });
    await moveToVerify(companyUuid, projectUuid, userUuid, taskUuid, inProgressUuid, toVerifyUuid);

    await expect(agentService.transitionTaskWorkflowAsAgent({
      companyUuid, taskUuid, actorUuid: workerAgent, targetStatusUuid: doneUuid,
    })).rejects.toMatchObject({ code: "acceptance_criteria_not_ready" });

    const task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.workflowStatusUuid).toBe(toVerifyUuid);
    expect(task.status).toBe("to_verify");
    const rejections = await activitiesFor(taskUuid, "workflow_transition_rejected");
    expect(rejections.some((row) => (row.value as Record<string, unknown>).reason === "acceptance_criteria_not_ready")).toBe(true);
  }, 30_000);

  it("rejects automated completion when a required criterion is still pending", async () => {
    const { base, workerAgent, toVerifyUuid, doneUuid, inProgressUuid } = await setupFullAuto();
    const { companyUuid, userUuid, projectUuid } = base;
    const taskUuid = await makeTask(companyUuid, projectUuid, userUuid);
    await db.acceptanceCriterion.create({
      data: { taskUuid, description: "pending", required: true, devStatus: "pending" },
    });
    await moveToVerify(companyUuid, projectUuid, userUuid, taskUuid, inProgressUuid, toVerifyUuid);

    await expect(agentService.transitionTaskWorkflowAsAgent({
      companyUuid, taskUuid, actorUuid: workerAgent, targetStatusUuid: doneUuid,
    })).rejects.toMatchObject({ code: "acceptance_criteria_not_ready" });
  }, 30_000);

  it("keeps manual_gates projects human-gated even when the edge opts in", async () => {
    const base = await seedBase();
    const { companyUuid, userUuid, projectUuid } = base;
    // manual_gates (default) — no settings change.
    const preMg = await effectiveStatuses(companyUuid, projectUuid);
    const workerAgent = await makeAgent(companyUuid, userUuid, "manual-worker");
    await workflowService.upsertProjectWorkflowStatusBinding(
      companyUuid, projectUuid, statusUuidByKey(preMg, "to_verify"),
      { primaryAgentUuid: workerAgent }, humanActor(userUuid),
    );
    const statuses = await effectiveStatuses(companyUuid, projectUuid);
    const toVerifyUuid = statusUuidByKey(statuses, "to_verify");
    const doneUuid = statusUuidByKey(statuses, "done");
    const inProgressUuid = statusUuidByKey(statuses, "in_progress");
    const projectStatuses = await effectiveStatuses(companyUuid, projectUuid);
    const todo = statusUuidByKey(projectStatuses, "todo");
    const inProgress = statusUuidByKey(projectStatuses, "in_progress");
    const verify = statusUuidByKey(projectStatuses, "to_verify");
    const doneS = statusUuidByKey(projectStatuses, "done");
    await workflowService.replaceProjectWorkflowTransitions(
      companyUuid, projectUuid,
      [
        { key: "start", fromStatusUuid: todo, toStatusUuid: inProgress },
        { key: "submit_review", fromStatusUuid: inProgress, toStatusUuid: verify, automationPolicy: "agent_allowed" },
        { key: "verify_done", fromStatusUuid: verify, toStatusUuid: doneS, automationPolicy: "final_completion_allowed" },
        { key: "reopen", fromStatusUuid: verify, toStatusUuid: inProgress },
      ],
      humanActor(userUuid),
    );

    const taskUuid = await makeTask(companyUuid, projectUuid, userUuid);
    await db.acceptanceCriterion.create({
      data: { taskUuid, description: "ok", required: true, devStatus: "passed", devEvidence: "proof" },
    });
    await moveToVerify(companyUuid, projectUuid, userUuid, taskUuid, inProgressUuid, toVerifyUuid);

    await expect(agentService.transitionTaskWorkflowAsAgent({
      companyUuid, taskUuid, actorUuid: workerAgent, targetStatusUuid: doneUuid,
    })).rejects.toMatchObject({ code: "final_completion_human_gate" });

    // Default manual-gated behavior is unchanged: the task stays put and the
    // rejection is audited.
    const task = await db.task.findUniqueOrThrow({ where: { uuid: taskUuid } });
    expect(task.status).toBe("to_verify");
    const rejections = await activitiesFor(taskUuid, "workflow_transition_rejected");
    expect(rejections.some((row) => (row.value as Record<string, unknown>).reason === "final_completion_human_gate")).toBe(true);
  }, 30_000);
});

// ===== AC6 — automation loop guard =====

describe("AC6: cyclic A/B automation stops at budget, stays paused, recovers explicitly", () => {
  it("pauses at the configured budget, emits no further wakes, and recovers only through manual recovery", async () => {
    const base = await seedBase();
    const { companyUuid, userUuid, projectUuid } = base;

    // Budget of 3 keeps the test fast; the clamp contract (1-20, never disabled)
    // is already proven in workflow.service.test.ts.
    await workflowService.updateProjectWorkflowSettings(
      companyUuid, projectUuid, { automationMode: "agent_handoff", automationMaxConsecutive: 3 }, humanActor(userUuid),
    );

    const cycleA = await workflowService.createProjectWorkflowStatus(
      companyUuid, projectUuid,
      { key: "cycle_a", label: "Cycle A", lifecycleCategory: "in_progress", enterCoreStatus: "in_progress", sortOrder: 10 },
      humanActor(userUuid),
    );
    const cycleB = await workflowService.createProjectWorkflowStatus(
      companyUuid, projectUuid,
      { key: "cycle_b", label: "Cycle B", lifecycleCategory: "in_progress", enterCoreStatus: "in_progress", sortOrder: 11 },
      humanActor(userUuid),
    );
    const statuses = await effectiveStatuses(companyUuid, projectUuid);
    const todoUuid = statusUuidByKey(statuses, "todo");
    const inProgressUuid = statusUuidByKey(statuses, "in_progress");
    const toVerifyUuid = statusUuidByKey(statuses, "to_verify");
    const doneUuid = statusUuidByKey(statuses, "done");
    const aUuid = cycleA.status.uuid;
    const bUuid = cycleB.status.uuid;

    await workflowService.replaceProjectWorkflowTransitions(
      companyUuid, projectUuid,
      [
        { key: "start", fromStatusUuid: todoUuid, toStatusUuid: inProgressUuid },
        { key: "submit_review", fromStatusUuid: inProgressUuid, toStatusUuid: toVerifyUuid, automationPolicy: "agent_allowed" },
        { key: "verify_done", fromStatusUuid: toVerifyUuid, toStatusUuid: doneUuid },
        { key: "reopen", fromStatusUuid: toVerifyUuid, toStatusUuid: inProgressUuid },
        { key: "enter_a", fromStatusUuid: inProgressUuid, toStatusUuid: aUuid, automationPolicy: "agent_allowed" },
        { key: "a_to_b", fromStatusUuid: aUuid, toStatusUuid: bUuid, automationPolicy: "agent_allowed" },
        { key: "b_to_a", fromStatusUuid: bUuid, toStatusUuid: aUuid, automationPolicy: "agent_allowed" },
      ],
      humanActor(userUuid),
    );

    const loopAgentA = await makeAgent(companyUuid, userUuid, "loop-agent-a");
    const loopAgentB = await makeAgent(companyUuid, userUuid, "loop-agent-b");
    await makeConnection(companyUuid, loopAgentA, "host-loop", "/repo/l", true);
    await makeConnection(companyUuid, loopAgentB, "host-loop", "/repo/l2", true);
    await workflowService.upsertProjectWorkflowStatusBinding(
      companyUuid, projectUuid, aUuid,
      { primaryAgentUuid: loopAgentA, instructions: "loop A" }, humanActor(userUuid),
    );
    await workflowService.upsertProjectWorkflowStatusBinding(
      companyUuid, projectUuid, bUuid,
      { primaryAgentUuid: loopAgentB, instructions: "loop B" }, humanActor(userUuid),
    );

    const taskUuid = await makeTask(companyUuid, projectUuid, userUuid);
    // Drive the task into cycle A manually, then let the agent oscillate.
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: inProgressUuid, ...humanActor(userUuid),
    });
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: aUuid, ...humanActor(userUuid),
    });

    // a -> b by A (count 1), b -> a by B (count 2), a -> b by A (count 3 = budget)
    // — the circuit pauses automation here.
    await agentService.transitionTaskWorkflowAsAgent({ companyUuid, taskUuid, actorUuid: loopAgentA, targetStatusUuid: bUuid });
    await agentService.transitionTaskWorkflowAsAgent({ companyUuid, taskUuid, actorUuid: loopAgentB, targetStatusUuid: aUuid });
    await agentService.transitionTaskWorkflowAsAgent({ companyUuid, taskUuid, actorUuid: loopAgentA, targetStatusUuid: bUuid });

    const circuit = await db.workflowAutomationCircuit.findUniqueOrThrow({ where: { taskUuid } });
    expect(circuit.consecutiveAutomatedCount).toBe(3);
    expect(circuit.pausedAt).not.toBeNull();

    // The pause is audited.
    const pauseAudit = await activitiesFor(taskUuid, "workflow_automation_paused");
    expect(pauseAudit.length).toBe(1);

    // No further automated transitions: the next oscillation is rejected.
    await expect(agentService.transitionTaskWorkflowAsAgent({
      companyUuid, taskUuid, actorUuid: loopAgentB, targetStatusUuid: aUuid,
    })).rejects.toMatchObject({ code: "automation_paused" });

    // The paused entry's workflow_status_entered carried automationPaused=true, so
    // the listener suppresses its wake notification entirely. Entries into the
    // bound columns before the pause (initial human entry into A, then b at count 1,
    // then a at count 2) each produced exactly one notification; the paused entry
    // adds none. Wait for the pre-pause notifications to arrive, then verify no
    // further ones appear.
    const countWakes = () => db.notification.count({
      where: { companyUuid, recipientType: "agent", recipientUuid: { in: [loopAgentA, loopAgentB] }, action: "workflow_status_entered", entityUuid: taskUuid },
    });
    await waitFor(async () => {
      const count = await countWakes();
      return count >= 3 ? count : null;
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(await countWakes()).toBe(3);

    // Recovery path 1: a human manual transition resets the circuit.
    await transitionService.transitionTaskWorkflow({
      companyUuid, projectUuid, taskUuid, targetStatusUuid: aUuid, ...humanActor(userUuid),
    });
    let afterManual = await db.workflowAutomationCircuit.findUniqueOrThrow({ where: { taskUuid } });
    expect(afterManual.consecutiveAutomatedCount).toBe(0);
    expect(afterManual.pausedAt).toBeNull();

    // Drive back to the budget to prove recovery path 2 (explicit resume).
    await agentService.transitionTaskWorkflowAsAgent({ companyUuid, taskUuid, actorUuid: loopAgentA, targetStatusUuid: bUuid });
    await agentService.transitionTaskWorkflowAsAgent({ companyUuid, taskUuid, actorUuid: loopAgentB, targetStatusUuid: aUuid });
    await agentService.transitionTaskWorkflowAsAgent({ companyUuid, taskUuid, actorUuid: loopAgentA, targetStatusUuid: bUuid });
    afterManual = await db.workflowAutomationCircuit.findUniqueOrThrow({ where: { taskUuid } });
    expect(afterManual.consecutiveAutomatedCount).toBe(3);
    expect(afterManual.pausedAt).not.toBeNull();

    await transitionService.resumeWorkflowAutomation({
      companyUuid, projectUuid, taskUuid, actorType: "user", actorUuid: userUuid,
    });
    const resumed = await db.workflowAutomationCircuit.findUniqueOrThrow({ where: { taskUuid } });
    expect(resumed.consecutiveAutomatedCount).toBe(0);
    expect(resumed.pausedAt).toBeNull();

    // Automation works again after the explicit resume (task sits in b; B moves it).
    const again = await agentService.transitionTaskWorkflowAsAgent({ companyUuid, taskUuid, actorUuid: loopAgentB, targetStatusUuid: aUuid });
    expect(again.automation.consecutiveAutomatedCount).toBe(1);

    // A non-editor cannot resume automation. The project here is public, where
    // every company user carries the editor floor — so the negative case uses a
    // private project whose non-member same-company user has no access at all.
    const privateProject = (await db.project.create({
      data: { companyUuid, name: "private loop", visibility: "private", createdByUuid: userUuid },
    })).uuid;
    await workflowService.ensureProjectWorkflowConfig(companyUuid, privateProject, userUuid);
    const privateTask = await makeTask(companyUuid, privateProject, userUuid);
    const outsider = (await db.user.create({ data: { companyUuid, oidcSub: randomUUID(), name: "Outsider" } })).uuid;
    await expect(transitionService.resumeWorkflowAutomation({
      companyUuid, projectUuid: privateProject, taskUuid: privateTask, actorType: "user", actorUuid: outsider,
    })).rejects.toMatchObject({ code: "project_editor_required" });
  }, 60_000);
});
