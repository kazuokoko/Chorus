/**
 * Regression coverage for the four BLOCKER findings of the round-1
 * whole-Feature code review (task ae8a6589) — real services against a real
 * migrated database (embedded PGlite), no prisma/service mocks. The real
 * notification listener is imported so the activity → notification → wake
 * pipeline executes in-process exactly as it does in production.
 *
 *  B1 — legacy status mutators (task.service updateTask) must project the
 *       core transition back into the workflow board and emit the canonical
 *       'workflow_status_entered' activity, so bound agents are woken
 *       (FR-4 / FR-7). Since the round-2 fix, agent-driven legacy entries
 *       share the FR-13 automation circuit budget with the transition lane
 *       (human-driven legacy entries reset it); see
 *       review-round2-fixes.database.test.ts for the loop-guard coverage.
 *  B2 — the two remaining direct Task.status writers (bulk agent release,
 *       proposal revocation) must project into the board too.
 *  B3 — archiving a project workflow status that tasks still use must be
 *       blocked unless the editor supplies a valid migration target
 *       (same lifecycle category, non-archived, different status), which is
 *       applied in the same audited transaction (FR-1).
 *  B4 — repeated entry into an agent-bound status intentionally re-triggers
 *       the bound agent even when that agent performed the transition
 *       itself (FR-7); self-exclusion in the notification listener removed.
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
  directory = await mkdtemp(join(tmpdir(), "chorus-review-round1-"));
  server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
  await server.start();
  pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
  db = new PrismaClient({ adapter: new PrismaPg(pool) });
  state.db = db;
  workflowService = await import("../workflow.service");
  transitionService = await import("../workflow-transition.service");
  agentService = await import("../workflow-agent.service");
  taskService = await import("../task.service");
  // Importing the listener subscribes it to the real event bus — the same
  // auto-wiring production relies on.
  notificationListener = await import("../notification-listener");
}, 60_000);

afterAll(async () => {
  // The production listener is fire-and-forget; integration teardown is the
  // one place where its asynchronous notification writes must be quiesced
  // explicitly, otherwise they can race PGlite pool shutdown.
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
  const companyUuid = (await db.company.create({ data: { name: `wf-r1-${randomUUID().slice(0, 8)}` } })).uuid;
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

/** Number of workflow_status_entered wake notifications delivered for a task. */
async function wakes(taskUuid: string): Promise<number> {
  await new Promise((r) => setTimeout(r, 300));
  await notificationListener.waitForNotificationListenerIdleForTests();
  const rows = await db.notification.findMany({
    where: { entityUuid: taskUuid, action: "workflow_status_entered" },
    select: { recipientUuid: true },
  });
  return rows.length;
}

async function setup() {
  const b = await seedBase();
  const h = humanActor(b.userUuid);
  await workflowService.materializeProjectWorkflowOverride(b.companyUuid, b.projectUuid, { automationMode: "agent_handoff" }, h);
  const st = await effectiveStatuses(b.companyUuid, b.projectUuid);
  return { ...b, h, k: (key: string) => statusUuidByKey(st, key) };
}

describe("review round-1 blocker regressions (task ae8a6589)", () => {
  it("P0 control: engine transition into a bound column wakes the bound agent", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k("to_verify"), { primaryAgentUuid: v }, s.h);
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { status: "in_progress", workflowStatusUuid: s.k("in_progress") });
    await transitionService.transitionTaskWorkflow({ companyUuid: s.companyUuid, projectUuid: s.projectUuid, taskUuid: t, targetStatusUuid: s.k("to_verify"), ...s.h });
    expect(await wakes(t)).toBe(1);
  });

  // B1 + B4: legacy submit through task.service must move the board pointer
  // and emit the canonical entry activity; the transition-performing agent is
  // not the bound verifier here, but B4 coverage comes from P2 below.
  it("B1: legacy updateTask into a bound column moves the board and wakes the bound agent", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier");
    const d = await makeAgent(s.companyUuid, s.userUuid, "dev");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k("to_verify"), { primaryAgentUuid: v }, s.h);
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: d });

    await taskService.updateTask(t, { status: "to_verify" }, { actorType: "agent", actorUuid: d });

    const row = await db.task.findUniqueOrThrow({ where: { uuid: t } });
    expect(row.status).toBe("to_verify");
    expect(row.workflowStatusUuid).toBe(s.k("to_verify"));
    const entered = await activitiesFor(t, "workflow_status_entered");
    expect(entered.length).toBeGreaterThanOrEqual(1);
    const value = entered[entered.length - 1].value as Record<string, unknown>;
    expect(value.source).toBe("legacy_projection");
    expect(value.actorKind).toBeNull();
    expect(value.entryEventKey).toBeTruthy();
    expect(value.automationPaused).toBe(false);
    expect(value.automationBudgetCount).toBe(1);
    expect(await wakes(t)).toBe(1);
    // FR-13: agent-driven legacy entries count into the automation circuit.
    const circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit).not.toBeNull();
    expect(circuit?.consecutiveAutomatedCount).toBe(1);
    expect(circuit?.pausedAt).toBeNull();
  });

  // Review round-1 blocker Q1: an agent legacy move against an already
  // paused circuit must wake nobody and record truthful paused fields.
  it("B1-Q1: agent legacy move into a paused circuit wakes nobody and audits paused", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier-paused");
    const d = await makeAgent(s.companyUuid, s.userUuid, "dev-paused");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k("to_verify"), { primaryAgentUuid: v }, s.h);
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: d });
    await db.workflowAutomationCircuit.create({
      data: { companyUuid: s.companyUuid, taskUuid: t, consecutiveAutomatedCount: 8, pausedAt: new Date() },
    });

    await taskService.updateTask(t, { status: "to_verify" }, { actorType: "agent", actorUuid: d });

    expect(await wakes(t)).toBe(0);
    const entered = await activitiesFor(t, "workflow_status_entered");
    expect(entered.length).toBe(1);
    const value = entered[0].value as Record<string, unknown>;
    expect(value.source).toBe("legacy_projection");
    expect(value.automationPaused).toBe(true);
    expect(value.stalledOutcome).toBe("automation_paused");
    expect(value.deliveryRecipientRole).toBe("none");
    const circuit = await db.workflowAutomationCircuit.findUniqueOrThrow({ where: { taskUuid: t } });
    expect(circuit.consecutiveAutomatedCount).toBe(8);
    expect(circuit.pausedAt).not.toBeNull();
    // The circuit was already paused before this move, so no NEW pause record
    // is written (parity with the engine lane: pauseNow is only true when the
    // cap is freshly reached).
    expect(await activitiesFor(t, "workflow_automation_paused")).toHaveLength(0);
  });

  // Review round-1 blocker Q2: alternating agent legacy moves bounded by the
  // automation budget — the circuit pauses at the cap and later entries stop
  // waking the bound agent.
  it("B1-Q2: repeated agent legacy moves are bounded by the automation budget", async () => {
    const s = await setup();
    const a = await makeAgent(s.companyUuid, s.userUuid, "looper");
    await makeConnection(s.companyUuid, a, "h", "/r");
    for (const c of ["in_progress", "to_verify"]) {
      await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k(c), { primaryAgentUuid: a }, s.h);
    }
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: a });

    for (let i = 0; i < 12; i += 1) {
      const next = i % 2 === 0 ? "to_verify" : "in_progress";
      await taskService.updateTask(t, { status: next }, { actorType: "agent", actorUuid: a });
    }

    const entered = await activitiesFor(t, "workflow_status_entered");
    expect(entered.length).toBe(12);
    const last = entered[entered.length - 1].value as Record<string, unknown>;
    expect(last.automationPaused).toBe(true);
    expect(await wakes(t)).toBe(7); // budget 8: entries 1-7 wake, entry 8 pauses
    const circuit = await db.workflowAutomationCircuit.findUniqueOrThrow({ where: { taskUuid: t } });
    expect(circuit.consecutiveAutomatedCount).toBe(8);
    expect(circuit.pausedAt).not.toBeNull();
    // Review round-2 blocker fix: hitting the budget cap on the legacy
    // projection lane must write exactly one visible `workflow_automation_paused`
    // audit record with the engine's budget fields, just like the transition
    // engine lane does.
    const pausedRows = await activitiesFor(t, "workflow_automation_paused");
    expect(pausedRows).toHaveLength(1);
    const pausedValue = pausedRows[0].value as Record<string, unknown>;
    expect(pausedValue.reason).toBe("automation_budget_reached");
    expect(pausedValue.source).toBe("legacy_projection");
    expect(pausedValue.taskUuid).toBe(t);
    expect(pausedValue.automationBudgetCount).toBe(8);
    expect(pausedValue.automationMaxConsecutive).toBe(8);
    expect(pausedValue.automationPaused).toBe(true);
    expect(pausedValue.automationBudget).toEqual({ count: 8, maxConsecutive: 8, paused: true });
  });

  // B4: FR-7 — the agent that performed the transition itself is still woken
  // on entry into a status bound to it (repeated entry intentionally re-triggers).
  it("B4: an agent transitioning into its own bound column is woken (no self-exclusion)", async () => {
    const s = await setup();
    const a = await makeAgent(s.companyUuid, s.userUuid, "solo");
    await makeConnection(s.companyUuid, a, "h", "/r");
    for (const c of ["in_progress", "to_verify"]) {
      await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k(c), { primaryAgentUuid: a }, s.h);
    }
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { status: "in_progress", workflowStatusUuid: s.k("in_progress") });
    await agentService.transitionTaskWorkflowAsAgent({ companyUuid: s.companyUuid, taskUuid: t, actorUuid: a, targetStatusUuid: s.k("to_verify") });

    const entered = await activitiesFor(t, "workflow_status_entered");
    expect(entered.length).toBe(1);
    const value = entered[0].value as Record<string, unknown>;
    expect(value.deliveryRecipientRole).toBe("primary");
    expect(await wakes(t)).toBe(1);
  });

  // B2 writer #1: bulk agent release projects the core transition into the
  // board (in_progress column → todo) instead of silently bypassing it.
  it("B2: bulk agent release keeps the workflow board in sync", async () => {
    const s = await setup();
    const a = await makeAgent(s.companyUuid, s.userUuid, "gone");
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: a });
    const rel = await import("../agent-assignment-release.service");
    const result = await db.$transaction((tx) => rel.releaseAgentAssignments(s.companyUuid, a, s.userUuid, tx as never));
    result.publish();

    const row = await db.task.findUniqueOrThrow({ where: { uuid: t } });
    expect(row.status).toBe("open");
    expect(row.workflowStatusUuid).toBe(s.k("todo"));
    const entered = await activitiesFor(t, "workflow_status_entered");
    expect(entered.length).toBeGreaterThanOrEqual(1);
    const value = entered[entered.length - 1].value as Record<string, unknown>;
    expect(value.source).toBe("legacy_projection");
    expect(await activitiesFor(t, "released")).toHaveLength(1);
  });

  // Release integration: Superadmin account management deletes Agents through
  // the same release flow, so the board audit must name the real actor type.
  it("B2: a Superadmin-driven release is attributed to super_admin on the board", async () => {
    const s = await setup();
    const a = await makeAgent(s.companyUuid, s.userUuid, "gone-by-superadmin");
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: a });
    const rel = await import("../agent-assignment-release.service");
    await db.$transaction((tx) => rel.releaseAgentAssignments(s.companyUuid, a, "super_admin", tx as never, "super_admin"));

    const [entered] = await activitiesFor(t, "workflow_status_entered");
    expect(entered.actorType).toBe("super_admin");
    expect((await activitiesFor(t, "released"))[0].actorType).toBe("super_admin");
  });

  // B3: archiving an in-use status is blocked without a migration target...
  it("B3: archiving an in-use status is blocked unless a valid migration target is given", async () => {
    const s = await setup();
    const qa = await workflowService.createProjectWorkflowStatus(
      s.companyUuid, s.projectUuid,
      { key: "qa", label: "QA", lifecycleCategory: "in_progress", sortOrder: 9 },
      s.h,
    );
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { status: "in_progress", workflowStatusUuid: qa.status.uuid });

    await expect(
      workflowService.updateProjectWorkflowStatus(s.companyUuid, s.projectUuid, qa.status.uuid, { archived: true }, s.h),
    ).rejects.toMatchObject({ code: "status_in_use" });

    // Wrong lifecycle category target is rejected.
    await expect(
      workflowService.updateProjectWorkflowStatus(s.companyUuid, s.projectUuid, qa.status.uuid, { archived: true, migrationTargetStatusUuid: s.k("done") }, s.h),
    ).rejects.toMatchObject({ code: "invalid_migration_target" });

    // The status is untouched and the task keeps its pointer.
    const row = await db.task.findUniqueOrThrow({ where: { uuid: t } });
    expect(row.workflowStatusUuid).toBe(qa.status.uuid);

    // Valid target: same lifecycle category, different, non-archived status —
    // the archive succeeds and the task is remapped in the same transaction.
    const qaBackup = await workflowService.createProjectWorkflowStatus(
      s.companyUuid, s.projectUuid,
      { key: "qa_backup", label: "QA Backup", lifecycleCategory: "in_progress", sortOrder: 10 },
      s.h,
    );
    await workflowService.updateProjectWorkflowStatus(
      s.companyUuid, s.projectUuid, qa.status.uuid,
      { archived: true, migrationTargetStatusUuid: qaBackup.status.uuid },
      s.h,
    );
    const moved = await db.task.findUniqueOrThrow({ where: { uuid: t } });
    expect(moved.workflowStatusUuid).toBe(qaBackup.status.uuid);
    const archivedRow = await db.workflowStatus.findUniqueOrThrow({ where: { uuid: qa.status.uuid } });
    expect(archivedRow.archivedAt).not.toBeNull();

    // The archive must be audited with its migration metadata so the change
    // is traceable (review round-1 blocker: audit row was never asserted).
    const audit = await db.activity.findMany({
      where: { targetType: "project", targetUuid: s.projectUuid, action: "workflow_configured" },
      orderBy: { createdAt: "asc" },
    });
    const archiveAudit = audit
      .map((a) => a.value as Record<string, unknown>)
      .find((v) => v.operation === "archive_status");
    expect(archiveAudit).toBeDefined();
    expect(archiveAudit?.migrationTargetStatusUuid).toBe(qaBackup.status.uuid);
    expect(archiveAudit?.migratedTaskCount).toBe(1);
  });

  // B2 writer #2: proposal revocation closes tasks and projects the core
  // transition into the board (closed → done column).
  it("B2: proposal revocation keeps the workflow board in sync", async () => {
    const s = await setup();
    const p = await db.proposal.create({
      data: { companyUuid: s.companyUuid, projectUuid: s.projectUuid, title: "p", inputType: "idea", inputUuids: [], status: "approved", createdByUuid: s.userUuid } as never,
    });
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { proposalUuid: p.uuid, status: "in_progress", workflowStatusUuid: s.k("in_progress") });
    const ps = await import("../proposal.service");
    await (ps as never as Record<string, (...x: unknown[]) => Promise<unknown>>).revokeProposal(p.uuid, s.companyUuid, s.userUuid, "x");

    const row = await db.task.findUniqueOrThrow({ where: { uuid: t } });
    expect(row.status).toBe("closed");
    expect(row.workflowStatusUuid).toBe(s.k("done"));
    const entered = await activitiesFor(t, "workflow_status_entered");
    expect(entered.length).toBeGreaterThanOrEqual(1);
    const value = entered[entered.length - 1].value as Record<string, unknown>;
    expect(value.source).toBe("legacy_projection");
    // FR-13 (round-2): revocation is a human ('user') legacy move — it resets
    // the automation circuit instead of consuming budget.
    const circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit).not.toBeNull();
    expect(circuit!.consecutiveAutomatedCount).toBe(0);
    expect(circuit!.pausedAt).toBeNull();
  });

  // FR-7: repeated entry into the same bound status after leaving it
  // intentionally re-triggers — each entry gets a unique entryEventKey and
  // each produces its own wake (dedupe is per-event, not per-status).
  it("FR-7: repeated entry into a bound status re-triggers with unique entry keys", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier2");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k("to_verify"), { primaryAgentUuid: v }, s.h);
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, { status: "in_progress", workflowStatusUuid: s.k("in_progress") });

    await transitionService.transitionTaskWorkflow({ companyUuid: s.companyUuid, projectUuid: s.projectUuid, taskUuid: t, targetStatusUuid: s.k("to_verify"), ...s.h });
    expect(await wakes(t)).toBe(1);
    await transitionService.transitionTaskWorkflow({ companyUuid: s.companyUuid, projectUuid: s.projectUuid, taskUuid: t, targetStatusUuid: s.k("in_progress"), ...s.h });
    await transitionService.transitionTaskWorkflow({ companyUuid: s.companyUuid, projectUuid: s.projectUuid, taskUuid: t, targetStatusUuid: s.k("to_verify"), ...s.h });

    const entered = await activitiesFor(t, "workflow_status_entered");
    const keys = entered.map((a) => (a.value as Record<string, unknown>).entryEventKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(await wakes(t)).toBe(2);
  });
});