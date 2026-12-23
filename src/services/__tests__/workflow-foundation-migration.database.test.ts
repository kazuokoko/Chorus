// Migration acceptance for 20261221090000_workflow_foundation.
//
// The main workflow E2E suite starts from an empty fully-migrated database and
// therefore proves runtime behavior, not the upgrade path for installations
// that already had companies, projects, and tasks. This suite deliberately
// stops before the workflow migration, seeds legacy rows, applies the real
// migration SQL, and inspects the resulting template/config/backfill directly.

import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const WORKFLOW_MIGRATION = "20261221090000_workflow_foundation";

let database: PGlite;
let migrations: string[];

async function applyMigration(name: string) {
  await database.exec(await readFile(join("prisma/migrations", name, "migration.sql"), "utf8"));
}

async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await database.query(sql, params);
  return result.rows as T[];
}

beforeAll(async () => {
  database = new PGlite();
  migrations = (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
  const workflowIndex = migrations.indexOf(WORKFLOW_MIGRATION);
  expect(workflowIndex).toBeGreaterThan(0);
  for (const migration of migrations.slice(0, workflowIndex)) {
    await applyMigration(migration);
  }
}, 60_000);

afterAll(async () => {
  await database?.close();
});

describe("20261221090000_workflow_foundation migration", () => {
  it("seeds the default workflow for existing companies/projects and backfills existing tasks", async () => {
    const companyUuid = randomUUID();
    const projectUuid = randomUUID();
    const now = "2026-12-20T00:00:00Z";

    await database.query(
      `INSERT INTO "Company" ("uuid", "name", "createdAt", "updatedAt") VALUES ($1, $2, $3, $3)`,
      [companyUuid, "legacy migration company", now],
    );
    await database.query(
      `INSERT INTO "Project" ("uuid", "companyUuid", "name", "visibility", "createdByUuid", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, 'public', $4, $5, $5)`,
      [projectUuid, companyUuid, "legacy migration project", "legacy-user", now],
    );

    const taskStatuses = ["open", "assigned", "in_progress", "to_verify", "done", "closed"] as const;
    const taskUuids = new Map<string, string>();
    for (const status of taskStatuses) {
      const taskUuid = randomUUID();
      taskUuids.set(status, taskUuid);
      await database.query(
        `INSERT INTO "Task" (
          "uuid", "companyUuid", "projectUuid", "title", "status", "priority",
          "createdByUuid", "createdAt", "updatedAt"
        ) VALUES ($1, $2, $3, $4, $5, 'medium', 'legacy-user', $6, $6)`,
        [taskUuid, companyUuid, projectUuid, `legacy ${status}`, status, now],
      );
    }

    await applyMigration(WORKFLOW_MIGRATION);

    const templates = await query<{
      uuid: string;
      companyUuid: string;
      isDefault: boolean;
      revision: number;
    }>(
      `SELECT "uuid", "companyUuid", "isDefault", "revision" FROM "WorkflowTemplate" WHERE "companyUuid" = $1`,
      [companyUuid],
    );
    expect(templates).toHaveLength(1);
    expect(templates[0]).toMatchObject({ companyUuid, isDefault: true, revision: 1 });

    const statuses = await query<{
      key: string;
      sortOrder: number;
      lifecycleCategory: string;
      isInitial: boolean;
      isTerminal: boolean;
      isSystemSeeded: boolean;
    }>(
      `SELECT "key", "sortOrder", "lifecycleCategory", "isInitial", "isTerminal", "isSystemSeeded"
       FROM "WorkflowStatus" WHERE "companyUuid" = $1 AND "scopeType" = 'template' ORDER BY "sortOrder"`,
      [companyUuid],
    );
    expect(statuses).toEqual([
      expect.objectContaining({ key: "todo", sortOrder: 0, lifecycleCategory: "todo", isInitial: true, isTerminal: false, isSystemSeeded: true }),
      expect.objectContaining({ key: "in_progress", sortOrder: 1, lifecycleCategory: "in_progress", isInitial: false, isTerminal: false, isSystemSeeded: true }),
      expect.objectContaining({ key: "to_verify", sortOrder: 2, lifecycleCategory: "verification", isInitial: false, isTerminal: false, isSystemSeeded: true }),
      expect.objectContaining({ key: "done", sortOrder: 3, lifecycleCategory: "done", isInitial: false, isTerminal: true, isSystemSeeded: true }),
    ]);

    const transitions = await query<{
      key: string;
      fromKey: string;
      toKey: string;
    }>(
      `SELECT wt."key", sf."key" AS "fromKey", st."key" AS "toKey"
       FROM "WorkflowTransition" wt
       JOIN "WorkflowStatus" sf ON sf."uuid" = wt."fromStatusUuid"
       JOIN "WorkflowStatus" st ON st."uuid" = wt."toStatusUuid"
       WHERE wt."companyUuid" = $1 AND wt."scopeType" = 'template'
       ORDER BY wt."key"`,
      [companyUuid],
    );
    expect(transitions).toEqual([
      { key: "reopen", fromKey: "to_verify", toKey: "in_progress" },
      { key: "start", fromKey: "todo", toKey: "in_progress" },
      { key: "submit", fromKey: "in_progress", toKey: "to_verify" },
      { key: "verify", fromKey: "to_verify", toKey: "done" },
    ]);

    const configs = await query<{
      projectUuid: string;
      templateUuid: string;
      mode: string;
      automationMode: string;
      automationMaxConsecutive: number;
    }>(
      `SELECT "projectUuid", "templateUuid", "mode", "automationMode", "automationMaxConsecutive"
       FROM "ProjectWorkflowConfig" WHERE "projectUuid" = $1`,
      [projectUuid],
    );
    expect(configs).toEqual([
      expect.objectContaining({
        projectUuid,
        templateUuid: templates[0].uuid,
        mode: "inherit",
        automationMode: "manual_gates",
        automationMaxConsecutive: 8,
      }),
    ]);

    const expectedWorkflowKey: Record<string, string> = {
      open: "todo",
      assigned: "todo",
      in_progress: "in_progress",
      to_verify: "to_verify",
      done: "done",
      closed: "done",
    };
    const tasks = await query<{
      uuid: string;
      status: string;
      workflowKey: string | null;
      scopeType: string | null;
      scopeUuid: string | null;
    }>(
      `SELECT tk."uuid", tk."status", ws."key" AS "workflowKey", ws."scopeType", ws."scopeUuid"
       FROM "Task" tk
       LEFT JOIN "WorkflowStatus" ws ON ws."uuid" = tk."workflowStatusUuid"
       WHERE tk."projectUuid" = $1
       ORDER BY tk."status"`,
      [projectUuid],
    );
    expect(tasks).toHaveLength(taskStatuses.length);
    for (const task of tasks) {
      expect(task.workflowKey).toBe(expectedWorkflowKey[task.status]);
      expect(task.scopeType).toBe("template");
      expect(task.scopeUuid).toBe(templates[0].uuid);
      // The migration only fills the workflow pointer; the core lifecycle value
      // is byte-for-byte preserved.
      expect(task.uuid).toBe(taskUuids.get(task.status));
    }
  }, 60_000);
});
