/**
 * Deleting projects, groups and companies that hold workflow data.
 *
 * Every projected status change creates a WorkflowAutomationCircuit row, so a
 * project with two or more moved tasks is the normal case. Prisma emulates
 * cascades (relationMode = "prisma"), which only a real database exercises.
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
  directory = await mkdtemp(join(tmpdir(), "chorus-wf-delete-"));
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

/** A project on its own workflow override with two tasks that both changed column. */
async function seed(groupUuid?: (companyUuid: string, userUuid: string) => Promise<string>) {
  const workflow = await import("../workflow.service");
  const tasks = await import("../task.service");
  const company = await db.company.create({ data: { name: `wf-del-${randomUUID().slice(0, 8)}` } });
  const companyUuid = company.uuid;
  const userUuid = (await db.user.create({ data: { companyUuid, oidcSub: randomUUID(), name: "Owner" } })).uuid;
  const group = groupUuid ? await groupUuid(companyUuid, userUuid) : null;
  const projectUuid = (await db.project.create({
    data: { companyUuid, name: "p", visibility: "public", createdByUuid: userUuid, groupUuid: group },
  })).uuid;
  await workflow.ensureCompanyDefaultTemplate(companyUuid, userUuid);
  await workflow.ensureProjectWorkflowConfig(companyUuid, projectUuid, userUuid);
  await workflow.materializeProjectWorkflowOverride(companyUuid, projectUuid, {}, {
    actorType: "user", actorUuid: userUuid,
  });
  const agentUuid = (await db.agent.create({ data: { companyUuid, ownerUuid: userUuid, name: "a", roles: [] } })).uuid;
  for (const title of ["one", "two"]) {
    const task = await db.task.create({
      data: { companyUuid, projectUuid, title, status: "in_progress", createdByUuid: userUuid, assigneeType: "agent", assigneeUuid: agentUuid },
    });
    await tasks.updateTask(task.uuid, { status: "to_verify" }, { actorType: "agent", actorUuid: agentUuid });
  }
  expect(await db.workflowAutomationCircuit.count({ where: { companyUuid } })).toBe(2);
  return { company, companyUuid, userUuid, projectUuid, group };
}

const owner = (companyUuid: string, userUuid: string) =>
  ({ type: "user", companyUuid, actorUuid: userUuid, workspaceAdmin: true }) as never;

async function expectNoProjectWorkflowRows(companyUuid: string, projectUuid: string) {
  expect(await db.task.count({ where: { projectUuid } })).toBe(0);
  expect(await db.workflowAutomationCircuit.count({ where: { companyUuid } })).toBe(0);
  expect(await db.projectWorkflowConfig.count({ where: { projectUuid } })).toBe(0);
  expect(await db.workflowStatus.count({ where: { scopeType: "project", scopeUuid: projectUuid } })).toBe(0);
  expect(await db.workflowTransition.count({ where: { scopeType: "project", scopeUuid: projectUuid } })).toBe(0);
}

describe("deleting entities that hold workflow data", () => {
  it("deletes a project whose tasks have automation circuits", async () => {
    const s = await seed();
    const { deleteProject } = await import("../project.service");
    expect(await deleteProject(s.companyUuid, s.projectUuid, owner(s.companyUuid, s.userUuid))).toBe(true);
    expect(await db.project.count({ where: { uuid: s.projectUuid } })).toBe(0);
    await expectNoProjectWorkflowRows(s.companyUuid, s.projectUuid);
  });

  it("deletes a project group together with such projects", async () => {
    const s = await seed(async (companyUuid, userUuid) =>
      (await db.projectGroup.create({ data: { companyUuid, name: "g", createdByUuid: userUuid } as never })).uuid);
    const { deleteProjectGroup } = await import("../project-group.service");
    expect(await deleteProjectGroup(s.companyUuid, s.group!, true, owner(s.companyUuid, s.userUuid))).toBe(true);
    await expectNoProjectWorkflowRows(s.companyUuid, s.projectUuid);
  });

  it("deletes a company with templates, overrides and circuits", async () => {
    const s = await seed();
    const { deleteCompany } = await import("../company.service");
    await deleteCompany(s.company.id);
    expect(await db.company.count({ where: { uuid: s.companyUuid } })).toBe(0);
    await expectNoProjectWorkflowRows(s.companyUuid, s.projectUuid);
    expect(await db.workflowTemplate.count({ where: { companyUuid: s.companyUuid } })).toBe(0);
    expect(await db.workflowStatus.count({ where: { companyUuid: s.companyUuid } })).toBe(0);
  });
});
