/** Resetting a project workflow to the company template, against a real database. */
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
vi.stubEnv("REDIS_URL", "");
vi.stubEnv("REDIS_HOST", "");

let database: PGlite;
let server: PGLiteSocketServer;
let directory: string;
let pool: pg.Pool;
let db: PrismaClient;

beforeAll(async () => {
  database = new PGlite();
  const migrations = (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
  for (const migration of migrations) {
    await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
  }
  directory = await mkdtemp(join(tmpdir(), "chorus-wf-reset-"));
  server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
  await server.start();
  pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
  db = new PrismaClient({ adapter: new PrismaPg(pool) });
  state.db = db;
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await pool?.end();
  await server?.stop();
  await database?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

const CORE: Record<string, string> = { todo: "open", in_progress: "in_progress", verification: "to_verify", done: "done", closed: "closed" };

async function seed() {
  const workflow = await import("../workflow.service");
  const companyUuid = (await db.company.create({ data: { name: `wf-reset-${randomUUID().slice(0, 8)}` } })).uuid;
  const userUuid = (await db.user.create({ data: { companyUuid, oidcSub: randomUUID(), name: "Owner" } })).uuid;
  const projectUuid = (await db.project.create({ data: { companyUuid, name: "p", createdByUuid: userUuid } })).uuid;
  const actor = { actorType: "user", actorUuid: userUuid };
  const template = await workflow.ensureCompanyDefaultTemplate(companyUuid, userUuid);
  await workflow.ensureProjectWorkflowConfig(companyUuid, projectUuid, userUuid);
  await workflow.materializeProjectWorkflowOverride(companyUuid, projectUuid, {}, actor);
  const statusUuid = async (scopeUuid: string, key: string) =>
    (await db.workflowStatus.findFirstOrThrow({ where: { scopeUuid, key } })).uuid;
  const addTasks = async (key: string, count: number) => {
    const status = await db.workflowStatus.findFirstOrThrow({ where: { scopeUuid: projectUuid, key } });
    await db.task.createMany({ data: Array.from({ length: count }, (_, i) => ({
      companyUuid, projectUuid, title: `${key}-${i}`, status: CORE[status.lifecycleCategory], createdByUuid: userUuid, workflowStatusUuid: status.uuid,
    })) });
  };
  const addColumn = (key: string, lifecycleCategory: string) =>
    workflow.createProjectWorkflowStatus(companyUuid, projectUuid, { key, label: key, lifecycleCategory, sortOrder: 9 }, actor);
  const plan = () => workflow.getProjectWorkflowResetPlan(companyUuid, projectUuid, userUuid);
  // Exactly what the dialog submits when the user accepts the defaults.
  const resetWithDefaults = async () => {
    const { columns } = await plan();
    const map = Object.fromEntries(columns.filter((c) => c.defaultTargetUuid).map((c) => [c.uuid, c.defaultTargetUuid!]));
    return workflow.resetProjectWorkflowToTemplate(companyUuid, projectUuid, map, actor);
  };
  const tasksIn = (uuid: string) => db.task.count({ where: { projectUuid, workflowStatusUuid: uuid } });
  return { companyUuid, projectUuid, template, statusUuid, addTasks, addColumn, plan, resetWithDefaults, tasksIn };
}

describe("reset project workflow to template", () => {
  it("resets a large board with custom columns using the previewed defaults", async () => {
    const s = await seed();
    await s.addColumn("reopened", "in_progress");
    await s.addTasks("todo", 500);
    await s.addTasks("reopened", 5);
    await s.addTasks("done", 300);
    const plan = await s.plan();
    expect(plan.canReset).toBe(true);
    expect(plan.columns.find((c) => c.key === "todo")?.taskCount).toBe(500);

    const result = await s.resetWithDefaults();
    expect(result).toMatchObject({ reset: true, migratedTaskCount: 805 });
    expect(await s.tasksIn(await s.statusUuid(s.template.uuid, "todo"))).toBe(500);
    expect(await s.tasksIn(await s.statusUuid(s.template.uuid, "in_progress"))).toBe(5);
    expect(await s.tasksIn(await s.statusUuid(s.template.uuid, "done"))).toBe(300);
    expect(await db.workflowStatus.count({ where: { scopeType: "project", scopeUuid: s.projectUuid } })).toBe(0);
  }, 30_000);

  it("moves closed tasks to Done when the template has no Closed column", async () => {
    const s = await seed();
    await s.addColumn("cancelled", "closed");
    await s.addTasks("cancelled", 2);
    expect((await s.plan()).canReset).toBe(true);
    await s.resetWithDefaults();
    expect(await s.tasksIn(await s.statusUuid(s.template.uuid, "done"))).toBe(2);
    expect(await db.task.count({ where: { projectUuid: s.projectUuid, status: "closed" } })).toBe(2);
  });

  it("counts, moves and protects tasks that are not linked to a column yet", async () => {
    const s = await seed();
    const template = await s.statusUuid(s.template.uuid, "to_verify");
    await s.addTasks("to_verify", 3);
    const own = { projectUuid: s.projectUuid };
    const [first, second] = await db.task.findMany({ where: own });
    await db.task.update({ where: { uuid: first.uuid }, data: { workflowStatusUuid: null } });
    await db.task.update({ where: { uuid: second.uuid }, data: { workflowStatusUuid: randomUUID() } });
    const verify = (plan: Awaited<ReturnType<typeof s.plan>>) => plan.columns.find((c) => c.key === "to_verify");

    expect(verify(await s.plan())).toMatchObject({ taskCount: 3, blocked: false });
    await db.workflowStatus.update({ where: { uuid: template }, data: { archivedAt: new Date() } });
    expect(verify(await s.plan())).toMatchObject({ taskCount: 3, blocked: true });
    await db.workflowStatus.update({ where: { uuid: template }, data: { archivedAt: null } });

    expect(await s.resetWithDefaults()).toMatchObject({ migratedTaskCount: 3 });
    expect(await s.tasksIn(template)).toBe(3);
  });

  it("reports a column the template cannot receive, and changes nothing if forced", async () => {
    const s = await seed();
    await s.addTasks("to_verify", 3);
    const before = await s.statusUuid(s.projectUuid, "to_verify");
    // The company template no longer has a verification column.
    await db.workflowTransition.deleteMany({ where: { scopeUuid: s.template.uuid } });
    await db.workflowStatus.updateMany({ where: { scopeUuid: s.template.uuid, key: "to_verify" }, data: { archivedAt: new Date() } });

    const plan = await s.plan();
    expect(plan).toMatchObject({ canReset: false, templateError: null });
    expect(plan.columns.filter((c) => c.blocked)).toEqual([expect.objectContaining({ key: "to_verify", taskCount: 3, targets: [] })]);
    await expect(s.resetWithDefaults()).rejects.toMatchObject({ code: "missing_status_migration" });
    expect(await s.tasksIn(before)).toBe(3);
    expect((await db.projectWorkflowConfig.findUniqueOrThrow({ where: { projectUuid: s.projectUuid } })).mode).toBe("override");
  });

  it("reports an invalid company template before anything is submitted", async () => {
    const s = await seed();
    await db.workflowStatus.updateMany({ where: { scopeUuid: s.template.uuid }, data: { isTerminal: false } });
    const plan = await s.plan();
    expect(plan.canReset).toBe(false);
    expect(plan.templateError).toMatch(/terminal/);
  });
});
