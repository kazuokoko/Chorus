// Migration acceptance for converting ProjectDocumentType from project-scoped
// to company-scoped. Runs the real PostgreSQL migration sequence on PGlite,
// seeds legacy duplicate rows at the pre-migration schema, then applies the
// global-catalog migration and inspects the surviving rows directly.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const PROJECT_TYPES_MIGRATION = "20261218094500_project_document_types";
const GLOBAL_TYPES_MIGRATION = "20261219090000_global_document_types";

let database: PGlite;

async function applyMigration(name: string) {
  await database.exec(await readFile(join("prisma/migrations", name, "migration.sql"), "utf8"));
}

async function query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await database.query(sql, params);
  return result.rows as T[];
}

function insertLegacyType({
  uuid,
  companyUuid,
  projectUuid,
  key,
  label,
  purpose = "Purpose",
  sortOrder = 0,
  enabled = true,
  updatedAt,
}: {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  key: string;
  label: string;
  purpose?: string;
  sortOrder?: number;
  enabled?: boolean;
  updatedAt: string;
}) {
  return database.query(
    `INSERT INTO "ProjectDocumentType" (
      "uuid", "companyUuid", "projectUuid", "key", "label", "purpose",
      "color", "icon", "sortOrder", "enabled", "createdByUuid", "updatedByUuid",
      "createdAt", "updatedAt"
    ) VALUES ($1,$2,$3,$4,$5,$6,NULL,NULL,$7,$8,$9,$9,$10,$11)`,
    [uuid, companyUuid, projectUuid, key, label, purpose, sortOrder, enabled, "actor", updatedAt, updatedAt],
  );
}

beforeAll(async () => {
  database = new PGlite();
  const migrations = (await readdir("prisma/migrations")).filter((name) => /^\d/.test(name)).sort();
  for (const migration of migrations.slice(0, migrations.indexOf(PROJECT_TYPES_MIGRATION) + 1)) {
    await applyMigration(migration);
  }
}, 60_000);

afterAll(async () => {
  await database?.close();
});

describe("20261219090000_global_document_types migration", () => {
  it("merges duplicate keys deterministically without losing company catalogs", async () => {
    const company = "11111111-1111-4111-8111-111111111111";
    const otherCompany = "22222222-2222-4222-8222-222222222222";
    const projectA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const projectB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

    await insertLegacyType({
      uuid: "00000000-0000-4000-8000-000000000001",
      companyUuid: company,
      projectUuid: projectA,
      key: " RunBook ",
      label: "Older operations label",
      sortOrder: 7,
      enabled: false,
      updatedAt: "2026-12-18T08:00:00Z",
    });
    await insertLegacyType({
      uuid: "00000000-0000-4000-8000-000000000002",
      companyUuid: company,
      projectUuid: projectB,
      key: "runbook",
      label: "Current operations label",
      sortOrder: 2,
      enabled: true,
      updatedAt: "2026-12-18T09:00:00Z",
    });
    await insertLegacyType({
      uuid: "00000000-0000-4000-8000-000000000003",
      companyUuid: otherCompany,
      projectUuid: projectB,
      key: "runbook",
      label: "Other company label",
      sortOrder: 9,
      enabled: false,
      updatedAt: "2026-12-18T10:00:00Z",
    });
    await insertLegacyType({
      uuid: "00000000-0000-4000-8000-000000000004",
      companyUuid: company,
      projectUuid: projectA,
      key: "integration_req",
      label: "Integration requirements",
      sortOrder: 4,
      enabled: true,
      updatedAt: "2026-12-18T11:00:00Z",
    });

    await applyMigration(GLOBAL_TYPES_MIGRATION);

    const rows = await query<{
      uuid: string;
      companyUuid: string;
      key: string;
      label: string;
      sortOrder: number;
      enabled: boolean;
    }>('SELECT "uuid", "companyUuid", "key", "label", "sortOrder", "enabled" FROM "ProjectDocumentType" ORDER BY "companyUuid", "key"');
    expect(rows).toEqual([
      expect.objectContaining({
        uuid: "00000000-0000-4000-8000-000000000004",
        companyUuid: company,
        key: "integration_req",
        sortOrder: 4,
        enabled: true,
      }),
      expect.objectContaining({
        uuid: "00000000-0000-4000-8000-000000000002",
        companyUuid: company,
        key: "runbook",
        label: "Current operations label",
        sortOrder: 2,
        enabled: true,
      }),
      expect.objectContaining({
        uuid: "00000000-0000-4000-8000-000000000003",
        companyUuid: otherCompany,
        key: "runbook",
        label: "Other company label",
        sortOrder: 9,
        enabled: false,
      }),
    ]);

    const columns = await query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'ProjectDocumentType'`,
    );
    expect(columns.map((column) => column.column_name)).not.toContain("projectUuid");

    await expect(database.query(
      `INSERT INTO "ProjectDocumentType" (
        "uuid", "companyUuid", "key", "label", "purpose", "sortOrder", "enabled",
        "createdByUuid", "updatedByUuid", "createdAt", "updatedAt"
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$9)`,
      [
        "00000000-0000-4000-8000-000000000005",
        company,
        "runbook",
        "Duplicate",
        "Purpose",
        0,
        true,
        "actor",
        "2026-12-18T12:00:00Z",
      ],
    )).rejects.toThrow();
  });
});
