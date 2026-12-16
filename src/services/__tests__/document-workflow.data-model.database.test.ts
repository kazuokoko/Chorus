import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";
vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));

// The real Prisma client, injected as the service's `prisma` so the active-run
// guard runs against the actual PostgreSQL (PGlite) engine + partial index.
const state = vi.hoisted(() => ({ db: null as unknown as PrismaClient }));
vi.mock("@/lib/prisma", () => ({ get prisma() { return state.db; } }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: { emit: vi.fn(), emitChange: vi.fn(), emitProjectAccessChanged: vi.fn() },
}));

const DOCUMENT_WORKFLOW_MIGRATION = "20261216010000_document_first_workflow";

describe("document-first workflow data model against isolated in-memory PostgreSQL", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let directory: string;
  let pool: pg.Pool;
  let db: PrismaClient;
  let documentWorkflow: typeof import("../document-workflow.service");

  const companyUuid = "company-legacy";
  const projectUuid = "project-legacy";
  const legacyIdeaUuid = "idea-legacy";
  const legacyRoundUuid = "round-legacy";
  const legacyDocumentUuid = "doc-legacy";

  beforeAll(async () => {
    database = new PGlite();
    const migrations = (await readdir("prisma/migrations"))
      .filter((name) => /^\d/.test(name))
      .sort();
    const myIndex = migrations.findIndex((m) => m.startsWith(DOCUMENT_WORKFLOW_MIGRATION));
    expect(myIndex).toBeGreaterThanOrEqual(0);

    // Phase 1 — every migration BEFORE this one: an empty database evolved to the
    // legacy idea-first schema (this also proves the prior chain applies cleanly).
    for (const migration of migrations.slice(0, myIndex)) {
      await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
    }

    // Seed legacy idea-first rows as raw SQL (the generated Prisma client already
    // reflects the post-migration schema, so it cannot write pre-migration rows).
    await database.exec(`
      INSERT INTO "Company" ("uuid", "name", "updatedAt") VALUES ('${companyUuid}', 'Legacy Co', now());
      INSERT INTO "Project" ("uuid", "companyUuid", "name", "updatedAt") VALUES ('${projectUuid}', '${companyUuid}', 'Legacy Project', now());
      INSERT INTO "Idea" ("uuid", "companyUuid", "projectUuid", "title", "createdByUuid", "updatedAt") VALUES ('${legacyIdeaUuid}', '${companyUuid}', '${projectUuid}', 'Legacy Idea', 'user-legacy', now());
      INSERT INTO "ElaborationRound" ("uuid", "companyUuid", "ideaUuid", "roundNumber", "status", "createdByType", "createdByUuid", "updatedAt") VALUES ('${legacyRoundUuid}', '${companyUuid}', '${legacyIdeaUuid}', 1, 'answered', 'agent', 'agent-legacy', now());
      INSERT INTO "Document" ("uuid", "companyUuid", "projectUuid", "type", "title", "content", "version", "createdByUuid", "updatedAt") VALUES ('${legacyDocumentUuid}', '${companyUuid}', '${projectUuid}', 'prd', 'Legacy Doc', '# legacy', 1, 'user-legacy', now());
    `);

    // Phase 2 — apply the document-first migration (its ElaborationRound backfill
    // runs here against the legacy rows). This proves the migration applies
    // cleanly on a database containing legacy elaboration/document rows.
    await database.exec(
      await readFile(join("prisma/migrations", DOCUMENT_WORKFLOW_MIGRATION, "migration.sql"), "utf8"),
    );

    directory = await mkdtemp(join(tmpdir(), "chorus-dwf-test-"));
    server = new PGLiteSocketServer({ db: database, path: join(directory, ".s.PGSQL.5432") });
    await server.start();
    pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 1 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    state.db = db;
    documentWorkflow = await import("../document-workflow.service");
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
    await server?.stop();
    await database?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  async function createDocument(title: string, type = "prd") {
    return db.document.create({
      data: {
        companyUuid,
        projectUuid,
        type,
        title,
        content: `# ${title}`,
        createdByUuid: "user-legacy",
      },
    });
  }

  const startParams = (documentUuid: string) => ({
    companyUuid,
    documentUuid,
    surveyScope: "document_only",
    assigneeType: "agent",
    assigneeUuid: "agent-legacy",
    createdByType: "agent",
    createdByUuid: "agent-legacy",
  });

  // ===== ElaborationRound backfill (tech design §4.5 / §10) =====

  it("backfills legacy ElaborationRound rows to targetType='idea' + targetUuid=ideaUuid, preserving ideaUuid", async () => {
    const round = await db.elaborationRound.findUnique({ where: { uuid: legacyRoundUuid } });
    expect(round).toMatchObject({
      ideaUuid: legacyIdeaUuid, // original value preserved
      targetType: "idea",
      targetUuid: legacyIdeaUuid,
    });
  });

  it("enforces targetUuid as required for new ElaborationRound rows", async () => {
    await expect(
      database.exec(`
        INSERT INTO "ElaborationRound" ("uuid", "companyUuid", "ideaUuid", "roundNumber", "status", "createdByType", "createdByUuid", "updatedAt")
        VALUES ('round-no-target', '${companyUuid}', '${legacyIdeaUuid}', 2, 'pending_answers', 'agent', 'agent-legacy', now())
      `),
    ).rejects.toThrow(/targetUuid/);
  });

  // ===== Additive defaults on legacy rows (no rewrite of existing data) =====

  it("defaults Document.sourceType/sourceMetadata and Project workflow fields on legacy rows", async () => {
    const doc = await db.document.findUnique({ where: { uuid: legacyDocumentUuid } });
    expect(doc!.sourceType).toBe("internal");
    expect(doc!.sourceMetadata).toBeNull();

    const project = await db.project.findUnique({ where: { uuid: projectUuid } });
    expect(project!.defaultWorkflowType).toBe("idea_first");
    expect(project!.documentFirstEnabled).toBe(false);
  });

  // ===== Active-run uniqueness: service guard + partial unique index =====

  it("starts a run with a survey_input snapshot, rejects a second active run via the service guard, and the partial unique index backstops raw concurrent inserts", async () => {
    const doc = await createDocument("Guard Doc");
    const first = await documentWorkflow.startDocumentWorkflowRun(startParams(doc.uuid));

    expect(first.status).toBe("surveying");
    expect(first.workflowType).toBe("document_first");
    expect(first.inputDocumentVersion).toBe(1);
    expect(first.inputDocumentVersionUuid).toBeTruthy();
    expect(first.inputContentHash).toMatch(/^[0-9a-f]{64}$/);

    // survey_input snapshot written + denormalized fields captured.
    const snapshot = await db.documentVersion.findUnique({
      where: { uuid: first.inputDocumentVersionUuid },
    });
    expect(snapshot).toMatchObject({
      documentUuid: doc.uuid,
      snapshotReason: "survey_input",
      documentTitle: "Guard Doc",
      documentType: "prd",
      version: 1,
    });

    // Layer 1 — service guard rejects a second non-terminal run.
    await expect(
      documentWorkflow.startDocumentWorkflowRun(startParams(doc.uuid)),
    ).rejects.toThrow(/active document workflow run already exists/i);

    // Layer 2 — partial unique index rejects a raw second non-terminal insert
    // that bypasses the service guard (the concurrent-race backstop).
    await expect(
      database.exec(`
        INSERT INTO "DocumentWorkflowRun"
          ("uuid", "companyUuid", "projectUuid", "documentUuid", "surveyScope", "assigneeType", "assigneeUuid", "inputDocumentVersion", "inputDocumentVersionUuid", "inputContentHash", "createdByType", "createdByUuid", "updatedAt")
        VALUES
          ('run-race', '${companyUuid}', '${projectUuid}', '${doc.uuid}', 'document_only', 'agent', 'agent-legacy', 1, 'snap-race', 'hash', 'agent', 'agent-legacy', now())
      `),
    ).rejects.toThrow(/document_workflow_run_one_active/);
  });

  it("does not block a new run after the previous run is done or cancelled", async () => {
    // done run does not block
    const docA = await createDocument("Done Doc");
    const runA = await documentWorkflow.startDocumentWorkflowRun(startParams(docA.uuid));
    await db.documentWorkflowRun.update({ where: { uuid: runA.uuid }, data: { status: "done" } });
    const runA2 = await documentWorkflow.startDocumentWorkflowRun(startParams(docA.uuid));
    expect(runA2.uuid).not.toBe(runA.uuid);
    expect(runA2.status).toBe("surveying");

    // cancelled run does not block
    const docB = await createDocument("Cancelled Doc");
    const runB = await documentWorkflow.startDocumentWorkflowRun(startParams(docB.uuid));
    await db.documentWorkflowRun.update({ where: { uuid: runB.uuid }, data: { status: "cancelled" } });
    const runB2 = await documentWorkflow.startDocumentWorkflowRun(startParams(docB.uuid));
    expect(runB2.uuid).not.toBe(runB.uuid);
  });

  // ===== DocumentVersion weak-reference retention (tech design §4.2) =====

  it("retains DocumentVersion snapshots after the source Document is deleted, but cascades on project delete", async () => {
    // Snapshot survives the source document's delete (weak scalar ref, no cascade).
    const doc = await createDocument("Retention Doc");
    const run = await documentWorkflow.startDocumentWorkflowRun(startParams(doc.uuid));
    const snapshotUuid = run.inputDocumentVersionUuid;

    await db.document.delete({ where: { uuid: doc.uuid } });
    const snapshot = await db.documentVersion.findUnique({ where: { uuid: snapshotUuid } });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.documentUuid).toBe(doc.uuid);
    expect(snapshot!.documentTitle).toBe("Retention Doc"); // denormalized, still queryable
    expect(snapshot!.documentType).toBe("prd");
    expect(snapshot!.contentHash).toMatch(/^[0-9a-f]{64}$/);

    // Project-level retention: deleting the project cascades versions + runs.
    const project = await db.project.create({
      data: { companyUuid, name: "Cascade Project", createdByUuid: "user-legacy" },
    });
    const doc2 = await db.document.create({
      data: { companyUuid, projectUuid: project.uuid, type: "spec", title: "Cascade Doc", content: "# c", createdByUuid: "user-legacy" },
    });
    const run2 = await documentWorkflow.startDocumentWorkflowRun(startParams(doc2.uuid));
    const snapshotUuid2 = run2.inputDocumentVersionUuid;

    await db.project.delete({ where: { uuid: project.uuid } });
    expect(await db.documentVersion.findUnique({ where: { uuid: snapshotUuid2 } })).toBeNull();
    expect(await db.documentWorkflowRun.findUnique({ where: { uuid: run2.uuid } })).toBeNull();
    expect(await db.document.findUnique({ where: { uuid: doc2.uuid } })).toBeNull();
  });
});
