/**
 * Regression coverage for the round-2 whole-Feature code-review BLOCKER
 * `B2-legacy-wakes-bypass-loop-guard` (task 096b2f1b) — real services
 * against a real migrated database (embedded PGlite), no prisma/service
 * mocks. The real notification listener is imported so the activity →
 * notification → wake pipeline executes in-process exactly as it does in
 * production.
 *
 *  FR-13 legacy lane — the round-1 B1 fix made legacy status mutators
 *  (task.service updateTask) emit 'workflow_status_entered' and wake bound
 *  agents, but the projection never read/updated the WorkflowAutomationCircuit
 *  and hardcoded automationPaused: false, so agent-driven legacy wakes were
 *  unbounded (reviewer probes P7/P8 reproduced this at commit e60c6aa).
 *  The fix makes the legacy projection share the same per-task automation
 *  circuit as the transition lane:
 *  - actorType 'agent' entries count toward the budget and are suppressed
 *    (wake, not the status change) once paused or the budget is reached;
 *  - actorType 'user'/'super_admin' entries reset the counter and clear
 *    pausedAt (explicit recovery);
 *  - any other actor ('system') neither counts nor resets.
 *
 *  Tests mirror the reviewer's probe mechanics (zz-probe.database.test.ts):
 *  P7-equivalent — paused circuit + agent legacy submit into a bound column
 *  must not wake; P8-equivalent — 20 alternating agent moves through two
 *  bound columns must produce at most `budget` wakes while every move still
 *  succeeds; plus human-recovery, B1/B4 preservation and system-actor lane
 *  coverage.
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
let agentService: typeof import("../workflow-agent.service");
let taskService: typeof import("../task.service");
let notificationListener: typeof import("../notification-listener");

beforeAll(async () => {
  database = new PGlite();
  const migrations = (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
  for (const migration of migrations) {
    await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
  }
  directory = await mkdtemp(join(tmpdir(), "chorus-review-round2-"));
  server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
  await server.start();
  pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
  db = new PrismaClient({ adapter: new PrismaPg(pool) });
  state.db = db;
  workflowService = await import("../workflow.service");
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
  const companyUuid = (await db.company.create({ data: { name: `wf-r2-${randomUUID().slice(0, 8)}` } })).uuid;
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

async function activitiesFor(targetUuid: string, action: string) {
  return db.activity.findMany({
    where: { targetType: "task", targetUuid, action },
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

/** Pre-seed a paused automation circuit (budget reached), mirroring probe P7. */
async function seedPausedCircuit(companyUuid: string, taskUuid: string, count = 8): Promise<void> {
  await db.workflowAutomationCircuit.create({
    data: { companyUuid, taskUuid, consecutiveAutomatedCount: count, pausedAt: new Date() },
  });
}

async function setup() {
  const b = await seedBase();
  const h = humanActor(b.userUuid);
  await workflowService.materializeProjectWorkflowOverride(b.companyUuid, b.projectUuid, { automationMode: "agent_handoff" }, h);
  const st = await effectiveStatuses(b.companyUuid, b.projectUuid);
  return { ...b, h, k: (key: string) => statusUuidByKey(st, key) };
}

describe("review round-2 blocker regression: legacy lane FR-13 automation loop guard (task 096b2f1b)", () => {
  // P7-equivalent: a paused circuit must suppress the bound-agent wake for an
  // agent-driven legacy status submission, while the status change and board
  // move still succeed and the audit records the paused state truthfully.
  it("P7: paused circuit + agent legacy submit into a bound column does not wake; move succeeds; audit is truthful", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier");
    const d = await makeAgent(s.companyUuid, s.userUuid, "dev");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await makeConnection(s.companyUuid, d, "h", "/r2");
    await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k("to_verify"), { primaryAgentUuid: v }, s.h);
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, {
      status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: d,
    });
    await seedPausedCircuit(s.companyUuid, t);

    await taskService.updateTask(t, { status: "to_verify" }, { actorType: "agent", actorUuid: d });

    // Status change + board move still succeed despite the suppression.
    const row = await db.task.findUniqueOrThrow({ where: { uuid: t } });
    expect(row.status).toBe("to_verify");
    expect(row.workflowStatusUuid).toBe(s.k("to_verify"));

    // The audit records the paused/suppressed outcome truthfully.
    const entered = await activitiesFor(t, "workflow_status_entered");
    expect(entered.length).toBe(1);
    const value = entered[0].value as Record<string, unknown>;
    expect(value.source).toBe("legacy_projection");
    expect(value.automationPaused).toBe(true);
    expect(value.stalledOutcome).toBe("automation_paused");
    expect(value.deliveryRecipientRole).toBe("none");

    // Entries while paused consume no additional budget.
    const circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit).not.toBeNull();
    expect(circuit!.consecutiveAutomatedCount).toBe(8);
    expect(circuit!.pausedAt).not.toBeNull();

    expect(await wakes(t)).toBe(0);
  });

  // P8-equivalent: one agent bound to BOTH In Progress and To Verify (and
  // also the assignee) alternates the two statuses 20 times through the
  // legacy lane. Every move must succeed, but total wakes must stay within
  // the configured budget (default 8). The transition-lane formula suppresses
  // the budget-triggering entry itself, so the expected wake count is exactly
  // budget - 1 = 7; the reviewer assertion is <= 8 either way.
  it("P8: 20 alternating agent moves through two bound columns are budget-bounded", async () => {
    const s = await setup();
    const a = await makeAgent(s.companyUuid, s.userUuid, "loopdev");
    await makeConnection(s.companyUuid, a, "h", "/r");
    for (const c of ["in_progress", "to_verify"]) {
      await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k(c), { primaryAgentUuid: a }, s.h);
    }
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, {
      status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: a,
    });

    // All 20 moves must succeed (no rejection thrown).
    for (let i = 0; i < 20; i++) {
      await taskService.updateTask(t, { status: i % 2 ? "in_progress" : "to_verify" }, { actorType: "agent", actorUuid: a });
    }

    const n = await wakes(t);
    expect(n).toBeLessThanOrEqual(8);
    expect(n).toBe(7); // moves 1-7 wake; move 8 hits the budget and is suppressed; 9-20 stay paused

    const circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit).not.toBeNull();
    expect(circuit!.consecutiveAutomatedCount).toBe(8);
    expect(circuit!.pausedAt).not.toBeNull();

    // The pause itself is visible in the activity stream.
    const paused = await activitiesFor(t, "workflow_automation_paused");
    expect(paused.length).toBe(1);
    const pv = paused[0].value as Record<string, unknown>;
    expect(pv.reason).toBe("automation_budget_reached");
    expect(pv.automationPaused).toBe(true);
    expect(pv.automationBudgetCount).toBe(8);

    // Final state: the last move (i = 19 → in_progress) still committed.
    const row = await db.task.findUniqueOrThrow({ where: { uuid: t } });
    expect(row.status).toBe("in_progress");
    expect(row.workflowStatusUuid).toBe(s.k("in_progress"));
  }, 30_000);

  // Recovery: after the circuit is paused, a human/editor legacy move resets
  // the counter and clears pausedAt, and subsequent agent-driven entries wake
  // again (wake suppression is not permanent until explicit recovery).
  it("human legacy move recovers a paused circuit and re-enables agent wakes", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier");
    const d = await makeAgent(s.companyUuid, s.userUuid, "dev");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await makeConnection(s.companyUuid, d, "h", "/r2");
    for (const c of ["in_progress", "to_verify"]) {
      await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k(c), { primaryAgentUuid: v }, s.h);
    }
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, {
      status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: d,
    });
    await seedPausedCircuit(s.companyUuid, t);

    // Agent move while paused: succeeds, no wake.
    await taskService.updateTask(t, { status: "to_verify" }, { actorType: "agent", actorUuid: d });
    expect(await wakes(t)).toBe(0);

    // Human/editor move: resets the circuit (count 0, pausedAt cleared) and
    // the wake fires (entry is not paused).
    await taskService.updateTask(t, { status: "in_progress" }, { actorType: "user", actorUuid: s.userUuid });
    const circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit!.consecutiveAutomatedCount).toBe(0);
    expect(circuit!.pausedAt).toBeNull();
    const entered = await activitiesFor(t, "workflow_status_entered");
    const lastValue = entered[entered.length - 1].value as Record<string, unknown>;
    expect(lastValue.automationPaused).toBe(false);
    expect(await wakes(t)).toBe(1);

    // Agent move after recovery consumes budget again and wakes.
    await taskService.updateTask(t, { status: "to_verify" }, { actorType: "agent", actorUuid: d });
    const circuit2 = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit2!.consecutiveAutomatedCount).toBe(1);
    expect(circuit2!.pausedAt).toBeNull();
    expect(await wakes(t)).toBe(2);
  });

  // B1/B4 preservation: non-paused agent-driven legacy entries still wake the
  // bound agent, count toward the budget per move, and repeated entries keep
  // unique entryEventKeys (FR-7 retrigger stays intentional, now bounded).
  it("B1/B4 preserved: agent-driven legacy entries wake, count per move, unique entry keys", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier");
    const d = await makeAgent(s.companyUuid, s.userUuid, "dev");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await makeConnection(s.companyUuid, d, "h", "/r2");
    await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k("to_verify"), { primaryAgentUuid: v }, s.h);
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, {
      status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: d,
    });

    await taskService.updateTask(t, { status: "to_verify" }, { actorType: "agent", actorUuid: d });
    expect(await wakes(t)).toBe(1);
    let circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit!.consecutiveAutomatedCount).toBe(1);

    // Human move back out resets the counter...
    await taskService.updateTask(t, { status: "in_progress" }, { actorType: "user", actorUuid: s.userUuid });
    circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit!.consecutiveAutomatedCount).toBe(0);

    // ...and the next agent-driven entry wakes again (bounded, not blocked).
    await taskService.updateTask(t, { status: "to_verify" }, { actorType: "agent", actorUuid: d });
    expect(await wakes(t)).toBe(2);
    circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit!.consecutiveAutomatedCount).toBe(1);

    // Every entry event key is unique (dedupe-safe retrigger).
    const entered = await activitiesFor(t, "workflow_status_entered");
    const keys = entered.map((a) => (a.value as Record<string, unknown>).entryEventKey);
    expect(keys.every(Boolean)).toBe(true);
    expect(new Set(keys).size).toBe(keys.length);
  });

  // System/unknown actor lane: neither counts toward nor resets the circuit;
  // the wake is not suppressed (only agent-driven entries are budget-bound).
  it("system actor legacy move neither counts nor resets the circuit and still wakes", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k("to_verify"), { primaryAgentUuid: v }, s.h);
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, {
      status: "in_progress", workflowStatusUuid: s.k("in_progress"),
    });
    await db.workflowAutomationCircuit.create({
      data: { companyUuid: s.companyUuid, taskUuid: t, consecutiveAutomatedCount: 3 },
    });

    await taskService.updateTask(t, { status: "to_verify" }, { actorType: "system", actorUuid: s.userUuid });

    const circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit!.consecutiveAutomatedCount).toBe(3);
    expect(circuit!.pausedAt).toBeNull();
    const entered = await activitiesFor(t, "workflow_status_entered");
    const value = entered[entered.length - 1].value as Record<string, unknown>;
    expect(value.automationPaused).toBe(false);
    expect(value.stalledOutcome).toBeNull();
    expect(await wakes(t)).toBe(1);
  });

  // ===== Task-review round blocker B1: unbound columns must never consume
  // the automation budget. Only moves INTO a column with an enabled binding
  // (primary or backup agent) count toward / can pause the circuit; moves
  // into unbound columns must leave the counter untouched.

  // Q1-equivalent: a project with zero bindings — many agent moves must not
  // count, must not pause the circuit, and must emit no pause activity.
  it("B1 Q1: agent moves in a no-binding project never count or pause", async () => {
    const b = await seedBase(); // default workflow, no overrides, no bindings
    const a = await makeAgent(b.companyUuid, b.userUuid, "dev");
    const t = await makeTask(b.companyUuid, b.projectUuid, b.userUuid, {
      status: "in_progress", assigneeType: "agent", assigneeUuid: a,
    });

    for (let i = 0; i < 10; i++) {
      await taskService.updateTask(t, { status: i % 2 ? "to_verify" : "in_progress" }, { actorType: "agent", actorUuid: a });
    }

    // All 10 moves still succeed (last move i=9 → to_verify).
    const row = await db.task.findUniqueOrThrow({ where: { uuid: t } });
    expect(row.status).toBe("to_verify");

    // No count, no pause, no pause activity.
    const circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit === null || circuit.consecutiveAutomatedCount === 0).toBe(true);
    expect(circuit === null || circuit.pausedAt === null).toBe(true);
    const paused = await activitiesFor(t, "workflow_automation_paused");
    expect(paused.length).toBe(0);

    // No binding anywhere → nobody to wake.
    expect(await wakes(t)).toBe(0);
  }, 30_000);

  // Q2-equivalent: only 'done' is bound. Many unbound agent moves must not
  // exhaust the budget, so the first legitimate bound-column hand-off still
  // produces exactly one wake.
  it("B1 Q2: unbound moves do not exhaust the budget; the first bound entry still wakes", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier");
    const d = await makeAgent(s.companyUuid, s.userUuid, "dev");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await makeConnection(s.companyUuid, d, "h", "/r2");
    await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k("done"), { primaryAgentUuid: v }, s.h);
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, {
      status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: d,
    });

    // 9 agent moves between unbound columns: no budget consumed, no wakes.
    for (let i = 0; i < 9; i++) {
      await taskService.updateTask(t, { status: i % 2 ? "in_progress" : "to_verify" }, { actorType: "agent", actorUuid: d });
    }
    expect(await wakes(t)).toBe(0);

    // The first legitimate bound-column hand-off must still wake (was 0 at
    // commit fc9a5a1 because unbound moves had already paused the circuit).
    await taskService.updateTask(t, { status: "done" }, { actorType: "agent", actorUuid: d });
    expect(await wakes(t)).toBe(1);

    // The single bound entry counts once; nothing is paused.
    const circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit!.consecutiveAutomatedCount).toBe(1);
    expect(circuit!.pausedAt).toBeNull();
    const paused = await activitiesFor(t, "workflow_automation_paused");
    expect(paused.length).toBe(0);

    // Final state committed.
    const row = await db.task.findUniqueOrThrow({ where: { uuid: t } });
    expect(row.status).toBe("done");
    expect(row.workflowStatusUuid).toBe(s.k("done"));
  }, 30_000);

  // A disabled binding triggers no automation: entries into the column neither
  // count toward the budget nor wake anyone, even across many moves that would
  // previously have exhausted the budget (9 bound-column entries at budget 8).
  it("B1: a disabled binding does not trigger automation or consume budget", async () => {
    const s = await setup();
    const v = await makeAgent(s.companyUuid, s.userUuid, "verifier");
    const d = await makeAgent(s.companyUuid, s.userUuid, "dev");
    await makeConnection(s.companyUuid, v, "h", "/r");
    await makeConnection(s.companyUuid, d, "h", "/r2");
    await workflowService.upsertProjectWorkflowStatusBinding(s.companyUuid, s.projectUuid, s.k("to_verify"), { primaryAgentUuid: v }, s.h);
    await db.workflowStatusAgentBinding.updateMany({
      where: { companyUuid: s.companyUuid, projectUuid: s.projectUuid, statusUuid: s.k("to_verify") },
      data: { enabled: false },
    });
    const t = await makeTask(s.companyUuid, s.projectUuid, s.userUuid, {
      status: "in_progress", workflowStatusUuid: s.k("in_progress"), assigneeType: "agent", assigneeUuid: d,
    });

    // 18 alternating moves = 9 entries into the (disabled) bound column —
    // more than the default budget of 8.
    for (let i = 0; i < 18; i++) {
      await taskService.updateTask(t, { status: i % 2 ? "in_progress" : "to_verify" }, { actorType: "agent", actorUuid: d });
    }

    const circuit = await db.workflowAutomationCircuit.findFirst({ where: { taskUuid: t } });
    expect(circuit === null || circuit.consecutiveAutomatedCount === 0).toBe(true);
    expect(circuit === null || circuit.pausedAt === null).toBe(true);
    const paused = await activitiesFor(t, "workflow_automation_paused");
    expect(paused.length).toBe(0);
    expect(await wakes(t)).toBe(0); // disabled binding → no recipient → no wake
  }, 30_000);
});