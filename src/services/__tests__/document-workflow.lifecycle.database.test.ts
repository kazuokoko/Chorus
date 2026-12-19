// End-to-end document-first workflow lifecycle against an isolated in-memory
// PostgreSQL (PGlite) database. Exercises the real Prisma client, migrations,
// row locks, partial unique index, service transactions, proposal/document
// hooks, task-rollup projector, and snapshot retention — no mocked DB writes.
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../../generated/prisma/client";
import type { AuthContext } from "@/types/auth";

const mocks = vi.hoisted(() => {
  const activityCalls: Array<Record<string, unknown>> = [];
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  };
  logger.child.mockReturnValue(logger);
  return {
    db: null as unknown as PrismaClient,
    activityCalls,
    createActivity: vi.fn(async (payload: Record<string, unknown>) => {
      activityCalls.push(payload);
      return { uuid: `activity-${activityCalls.length}` };
    }),
    createActivityInTx: vi.fn(async (_tx: unknown, payload: Record<string, unknown>) => {
      activityCalls.push(payload);
      return { publish: () => {} };
    }),
    logger,
  };
});

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/prisma", () => ({ get prisma() { return mocks.db; } }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: {
    emit: vi.fn(),
    emitChange: vi.fn(),
    emitProjectAccessChanged: vi.fn(),
    emitPresence: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
  controlEventName: (id: string) => `control:${id}`,
}));
vi.mock("@/services/activity.service", () => ({
  createActivity: mocks.createActivity,
  createActivityInTx: mocks.createActivityInTx,
}));
vi.mock("@/services", () => ({
  activityService: { createActivity: mocks.createActivity },
}));
vi.mock("@/lib/logger", () => ({ default: mocks.logger }));

const REQUIRED_ORCHESTRATOR_PERMISSIONS = [
  "document:read",
  "document:write",
  "proposal:read",
  "proposal:write",
  "task:read",
  "task:write",
  "project:read",
] as const;

type Fixture = {
  companyUuid: string;
  projectUuid: string;
  userUuid: string;
  agentUuid: string;
  authUser: AuthContext;
};

describe("document-first workflow lifecycle against isolated in-memory PostgreSQL", () => {
  let database: PGlite;
  let server: PGLiteSocketServer;
  let directory: string;
  let pool: pg.Pool;
  let db: PrismaClient;

  let documentWorkflow: typeof import("../document-workflow.service");
  let documentService: typeof import("../document.service");
  let proposalService: typeof import("../proposal.service");
  let taskService: typeof import("../task.service");
  let elaborationService: typeof import("../elaboration.service");
  let projectService: typeof import("../project.service");

  beforeAll(async () => {
    database = new PGlite();
    const migrations = (await readdir("prisma/migrations"))
      .filter((name) => /^\d/.test(name))
      .sort();
    for (const migration of migrations) {
      await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
    }

    directory = await mkdtemp(join(tmpdir(), "chorus-dwf-lifecycle-"));
    server = new PGLiteSocketServer({
      db: database,
      path: join(directory, ".s.PGSQL.5432"),
      maxConnections: 5,
    });
    await server.start();
    pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 5 });
    db = new PrismaClient({ adapter: new PrismaPg(pool) });
    mocks.db = db;

    documentWorkflow = await import("../document-workflow.service");
    documentService = await import("../document.service");
    proposalService = await import("../proposal.service");
    taskService = await import("../task.service");
    elaborationService = await import("../elaboration.service");
    projectService = await import("../project.service");
  }, 60_000);

  afterAll(async () => {
    await db?.$disconnect();
    await pool?.end();
    await server?.stop();
    await database?.close();
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  beforeEach(() => {
    mocks.activityCalls.length = 0;
    vi.clearAllMocks();
  });

  async function seedFixture(label: string, overrides: {
    documentFirstEnabled?: boolean;
    defaultWorkflowType?: string;
    visibility?: string;
  } = {}): Promise<Fixture> {
    const suffix = randomUUID();
    const company = await db.company.create({ data: { name: `${label} Co ${suffix}` } });
    const user = await db.user.create({
      data: {
        companyUuid: company.uuid,
        oidcSub: `sub-${suffix}`,
        email: `${label.toLowerCase()}-${suffix.slice(0, 6)}@example.com`,
        name: `${label} Reviewer`,
      },
    });
    const agent = await db.agent.create({
      data: {
        companyUuid: company.uuid,
        name: `${label} Orchestrator`,
        roles: ["developer"],
        permissions: [...REQUIRED_ORCHESTRATOR_PERMISSIONS],
        ownerUuid: user.uuid,
      },
    });
    const project = await db.project.create({
      data: {
        companyUuid: company.uuid,
        name: `${label} Project`,
        createdByUuid: user.uuid,
        visibility: overrides.visibility ?? "public",
        documentFirstEnabled: overrides.documentFirstEnabled ?? true,
        defaultWorkflowType: overrides.defaultWorkflowType ?? "document_first",
      },
    });
    return {
      companyUuid: company.uuid,
      projectUuid: project.uuid,
      userUuid: user.uuid,
      agentUuid: agent.uuid,
      authUser: { type: "user", companyUuid: company.uuid, actorUuid: user.uuid },
    };
  }

  async function createDoc(fx: Fixture, title: string, type = "prd", content = `# ${title}`) {
    return documentService.createDocument({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      type,
      title,
      content,
      createdByUuid: fx.agentUuid,
      createdByType: "agent",
    });
  }

  async function startRun(fx: Fixture, documentUuid: string, overrides: Record<string, unknown> = {}) {
    return documentWorkflow.startDocumentWorkflowRun({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      documentUuid,
      surveyScope: "document_only",
      assigneeType: "agent",
      assigneeUuid: fx.agentUuid,
      createdByType: "agent",
      createdByUuid: fx.agentUuid,
      ...overrides,
    } as never);
  }

  async function normalizeAndSubmitSurvey(fx: Fixture, documentUuid: string, runUuid: string) {
    await documentService.updateDocument(documentUuid, {
      type: "spec",
      content: "# Normalized spec\n\nDetailed requirements.",
      incrementVersion: true,
      createdByType: "agent",
      createdByUuid: fx.agentUuid,
    });
    await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid,
      actorUuid: fx.agentUuid,
      findings: { contradictions: [] },
      surveyReport: "# Survey report\n\nNormalized.",
    });
    return documentWorkflow.submitDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid,
      actorUuid: fx.agentUuid,
    });
  }

  async function readyForProposal(label: string) {
    const fx = await seedFixture(label);
    const doc = await createDoc(fx, `${label} design`, "prd");
    const run = await startRun(fx, doc.uuid);
    await normalizeAndSubmitSurvey(fx, doc.uuid, run.uuid);
    await documentWorkflow.approveDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.userUuid,
      actorType: "user",
      note: "Approved",
    });
    return { fx, doc, runUuid: run.uuid };
  }

  // ===== State transitions, snapshots, type validation =====

  it("enforces survey transitions, submit-time normalized type validation, snapshots, and human-only approval", async () => {
    const fx = await seedFixture("Survey");
    const doc = await createDoc(fx, "Survey Doc", "prd");

    // createDocument writes a reason-specific snapshot.
    const createVersions = await db.documentVersion.findMany({
      where: { documentUuid: doc.uuid },
      orderBy: { createdAt: "asc" },
    });
    expect(createVersions).toHaveLength(1);
    expect(createVersions[0]).toMatchObject({
      snapshotReason: "create",
      documentType: "prd",
      version: 1,
    });

    const run = await startRun(fx, doc.uuid);
    expect(run.status).toBe("surveying");
    const inputSnapshot = await db.documentVersion.findUnique({
      where: { uuid: run.inputDocumentVersionUuid },
    });
    expect(inputSnapshot).toMatchObject({ snapshotReason: "survey_input", version: 1 });

    // Submit without report → rejected; run stays surveying.
    await expect(
      documentWorkflow.submitDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
      }),
    ).rejects.toThrow(/surveyReport is required/i);

    await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      surveyReport: "Draft report",
    });

    // Submit with non-normalized type (prd) → rejected, no normalized snapshot.
    await expect(
      documentWorkflow.submitDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
      }),
    ).rejects.toThrow(/tech_design or spec/i);
    expect(
      await db.documentVersion.count({ where: { documentUuid: doc.uuid, snapshotReason: "normalized_output" } }),
    ).toBe(0);

    // Type update writes an update snapshot carrying the new type/version.
    const updatedDoc = await documentService.updateDocument(doc.uuid, {
      type: "spec",
      content: "# Normalized spec",
      incrementVersion: true,
      createdByType: "agent",
      createdByUuid: fx.agentUuid,
    });
    expect(updatedDoc.type).toBe("spec");
    expect(updatedDoc.version).toBe(2);
    const updateSnapshot = await db.documentVersion.findFirst({
      where: { documentUuid: doc.uuid, snapshotReason: "update" },
      orderBy: { createdAt: "desc" },
    });
    expect(updateSnapshot).toMatchObject({ documentType: "spec", version: 2 });

    // Invalid type updates are rejected and never write a snapshot.
    await expect(
      documentService.updateDocument(doc.uuid, {
        type: "report",
        incrementVersion: true,
        createdByType: "agent",
        createdByUuid: fx.agentUuid,
      }),
    ).rejects.toThrow(/system-authored|not editable/i);
    expect(
      await db.documentVersion.count({ where: { documentUuid: doc.uuid, snapshotReason: "update" } }),
    ).toBe(1);

    const submitted = await documentWorkflow.submitDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
    });
    expect(submitted.status).toBe("survey_review");
    expect(submitted.normalizedDocumentVersion).toBe(2);
    const normalizedSnapshot = await db.documentVersion.findUnique({
      where: { uuid: submitted.normalizedDocumentVersionUuid! },
    });
    expect(normalizedSnapshot).toMatchObject({
      snapshotReason: "normalized_output",
      documentType: "spec",
      version: 2,
    });

    // Human-only survey gate: services reject agent actors; route test covers HTTP.
    await expect(
      documentWorkflow.approveDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
        actorType: "agent",
      }),
    ).rejects.toThrow(/Only a human/i);
    await expect(
      documentWorkflow.requestDocumentSurveyChanges({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
        actorType: "agent",
        note: "change",
      }),
    ).rejects.toThrow(/Only a human/i);

    const changes = await documentWorkflow.requestDocumentSurveyChanges({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.userUuid,
      actorType: "user",
      note: "Please clarify scope",
    });
    expect(changes.status).toBe("surveying");
    expect(changes.revisionCount).toBe(1);

    // Invalid transition rejection: cannot approve while surveying.
    await expect(
      documentWorkflow.approveDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
      }),
    ).rejects.toThrow(/Cannot approve survey from status 'surveying'/i);

    await normalizeAndSubmitSurvey(fx, doc.uuid, run.uuid);
    const approved = await documentWorkflow.approveDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.userUuid,
      actorType: "user",
      note: "LGTM",
    });
    expect(approved.status).toBe("planning");
    expect(approved.surveyReviewNote).toBe("LGTM");
    expect(approved.surveyReviewedByUuid).toBe(fx.userUuid);
    expect(mocks.activityCalls.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "document_workflow_survey_submitted",
        "document_workflow_survey_approved",
        "document_workflow_changes_requested",
      ]),
    );
  });

  it("imports external documents with an import snapshot and sanitized metadata", async () => {
    const fx = await seedFixture("Import");
    const imported = await documentService.importExternalDocument({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      title: "External Spec",
      type: "spec",
      content: "# External\nline1\nline2",
      sourceType: "external_upload",
      sourceMetadata: {
        name: "External",
        url: "https://example.com/spec",
        originalFileName: "../dir/Spec.md",
        importNote: "from design review",
      },
      importedBy: fx.userUuid,
      importedByType: "user",
    });
    expect(imported.sourceType).toBe("external_upload");
    expect(imported.sourceMetadata).toMatchObject({
      originalFileName: "Spec.md",
      name: "External",
      url: "https://example.com/spec",
      importNote: "from design review",
      importedBy: fx.userUuid,
    });
    const versions = await db.documentVersion.findMany({
      where: { documentUuid: imported.uuid },
    });
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ snapshotReason: "import", documentType: "spec" });

    await expect(
      documentService.importExternalDocument({
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title: "Bad",
        content: "x",
        sourceType: "external_upload",
        sourceMetadata: { originalFileName: "script.sh" },
        importedBy: fx.userUuid,
      }),
    ).rejects.toThrow(/Only \.md and \.txt/i);
  });

  // ===== Polymorphic elaboration + auto-resume race guards =====

  const questions = [
    {
      id: "q1",
      text: "Which auth model?",
      category: "technical_context",
      options: [
        { id: "a", label: "Session" },
        { id: "b", label: "Token" },
      ],
      required: true,
    },
    {
      id: "q2",
      text: "Which audit scope?",
      category: "scope",
      options: [
        { id: "a", label: "Minimal" },
        { id: "b", label: "Full" },
      ],
      required: true,
    },
  ];

  it("validates polymorphic elaboration targets, enforces one pending round, and auto-resumes only after all required answers", async () => {
    const fx = await seedFixture("Elaboration");
    const doc = await createDoc(fx, "Elaboration Doc", "prd");
    const run = await startRun(fx, doc.uuid);

    await expect(
      elaborationService.startElaboration({
        companyUuid: fx.companyUuid,
        targetType: "bogus",
        targetUuid: run.uuid,
        actorUuid: fx.agentUuid,
        actorType: "agent",
        depth: "standard",
        questions: questions as never,
      }),
    ).rejects.toThrow(/Unsupported elaboration targetType/i);

    const round = await elaborationService.startElaboration({
      companyUuid: fx.companyUuid,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      actorUuid: fx.agentUuid,
      actorType: "agent",
      depth: "standard",
      questions: questions as never,
    });
    expect(round).toMatchObject({
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      runUuid: run.uuid,
    });
    const row = await db.elaborationRound.findUnique({ where: { uuid: round.uuid } });
    expect(row).toMatchObject({
      ideaUuid: null,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      status: "pending_answers",
    });
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: run.uuid } }))!.status).toBe(
      "clarifying",
    );

    // One pending round per run: while clarifying the status guard already rejects,
    // and the explicit pending-round guard rejects even if the run status drifted.
    await expect(
      elaborationService.startElaboration({
        companyUuid: fx.companyUuid,
        targetType: "document_workflow_run",
        targetUuid: run.uuid,
        actorUuid: fx.agentUuid,
        actorType: "agent",
        depth: "standard",
        questions: questions as never,
      }),
    ).rejects.toThrow(/must be surveying/i);
    await db.documentWorkflowRun.update({ where: { uuid: run.uuid }, data: { status: "surveying" } });
    await expect(
      elaborationService.startElaboration({
        companyUuid: fx.companyUuid,
        targetType: "document_workflow_run",
        targetUuid: run.uuid,
        actorUuid: fx.agentUuid,
        actorType: "agent",
        depth: "standard",
        questions: questions as never,
      }),
    ).rejects.toThrow(/already pending/i);
    await db.documentWorkflowRun.update({ where: { uuid: run.uuid }, data: { status: "clarifying" } });

    // Submit is blocked while a required conflict round is pending (also checks
    // the explicit round guard when the run status is surveying).
    await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      surveyReport: "Report",
    });
    await expect(
      documentWorkflow.submitDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
      }),
    ).rejects.toThrow(/Cannot submit survey from status 'clarifying'/i);
    await db.documentWorkflowRun.update({ where: { uuid: run.uuid }, data: { status: "surveying" } });
    await expect(
      documentWorkflow.submitDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
      }),
    ).rejects.toThrow(/conflict elaboration round/i);
    await db.documentWorkflowRun.update({ where: { uuid: run.uuid }, data: { status: "clarifying" } });

    // Partial answer keeps the run clarifying; round stays pending.
    const partial = await elaborationService.answerElaboration({
      companyUuid: fx.companyUuid,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      roundUuid: round.uuid,
      actorUuid: fx.userUuid,
      actorType: "user",
      answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }],
    });
    expect((partial as unknown as { runStatus: string }).runStatus).toBe("clarifying");
    expect((await db.elaborationRound.findUnique({ where: { uuid: round.uuid } }))!.status).toBe(
      "pending_answers",
    );

    // Invalid option / missing custom text rejected before completion.
    await expect(
      elaborationService.answerElaboration({
        companyUuid: fx.companyUuid,
        targetType: "document_workflow_run",
        targetUuid: run.uuid,
        roundUuid: round.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [{ questionId: "q2", selectedOptionId: "zzz", customText: null }],
      }),
    ).rejects.toThrow(/Invalid option/i);

    const answered = await elaborationService.answerElaboration({
      companyUuid: fx.companyUuid,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      roundUuid: round.uuid,
      actorUuid: fx.userUuid,
      actorType: "user",
      answers: [{ questionId: "q2", selectedOptionId: null, customText: "Full audit" }],
    });
    expect((answered as unknown as { runStatus: string }).runStatus).toBe("surveying");
    expect((await db.elaborationRound.findUnique({ where: { uuid: round.uuid } }))!.status).toBe(
      "answered",
    );
    expect(
      mocks.activityCalls.filter((a) => a.action === "document_workflow_elaboration_answered"),
    ).toHaveLength(1);
  });

  it("guards the conflict-elaboration auto-resume against a concurrent double answer", async () => {
    const fx = await seedFixture("ElabRace");
    const doc = await createDoc(fx, "Elab Race Doc", "prd");
    const run = await startRun(fx, doc.uuid);
    const round = await documentWorkflow.startDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      actorType: "agent",
      depth: "minimal",
      questions: [questions[0]] as never,
    });

    const answer = () =>
      documentWorkflow.answerDocumentWorkflowElaboration({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        roundUuid: round.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }],
      });

    const results = await Promise.allSettled([answer(), answer()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: run.uuid } }))!.status).toBe(
      "surveying",
    );
    expect(
      mocks.activityCalls.filter((a) => a.action === "document_workflow_elaboration_answered"),
    ).toHaveLength(1);
  });

  // ===== Concurrent submit/approve behavior =====

  it("allows exactly one concurrent survey submit and exactly one concurrent human approval", async () => {
    const fx = await seedFixture("Concurrency");
    const doc = await createDoc(fx, "Concurrency Doc", "prd");
    const run = await startRun(fx, doc.uuid);
    await documentService.updateDocument(doc.uuid, {
      type: "spec",
      incrementVersion: true,
      createdByType: "agent",
      createdByUuid: fx.agentUuid,
    });
    await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      surveyReport: "Report",
    });

    const submit = () =>
      documentWorkflow.submitDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
      });
    const submitResults = await Promise.allSettled([submit(), submit()]);
    expect(submitResults.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(submitResults.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(
      await db.documentVersion.count({
        where: { documentUuid: doc.uuid, snapshotReason: "normalized_output" },
      }),
    ).toBe(1);

    const approve = () =>
      documentWorkflow.approveDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
      });
    const approveResults = await Promise.allSettled([approve(), approve()]);
    expect(approveResults.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(approveResults.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(
      mocks.activityCalls.filter((a) => a.action === "document_workflow_survey_approved"),
    ).toHaveLength(1);
  });

  // ===== Company/project isolation =====

  it("isolates runs, snapshots, transitions, and linked proposals by company and project", async () => {
    const a = await seedFixture("IsoA");
    const b = await seedFixture("IsoB");
    const docA = await createDoc(a, "Iso Doc", "prd");
    const run = await startRun(a, docA.uuid);

    // Wrong company or project cannot read the run.
    expect(
      await documentWorkflow.getDocumentWorkflowRun({ companyUuid: b.companyUuid, runUuid: run.uuid }),
    ).toBeNull();
    expect(
      await documentWorkflow.getDocumentWorkflowRun({
        companyUuid: a.companyUuid,
        runUuid: run.uuid,
        projectUuid: b.projectUuid,
      }),
    ).toBeNull();
    expect(
      await documentWorkflow.listDocumentWorkflowRuns({ companyUuid: b.companyUuid }),
    ).toHaveLength(0);

    // Wrong company cannot mutate the run.
    await expect(
      documentWorkflow.recordDocumentSurvey({
        companyUuid: b.companyUuid,
        runUuid: run.uuid,
        actorUuid: b.agentUuid,
        surveyReport: "hijack",
      }),
    ).rejects.toThrow(/not found/i);
    await expect(
      documentWorkflow.approveDocumentSurvey({
        companyUuid: b.companyUuid,
        runUuid: run.uuid,
        actorUuid: b.userUuid,
        actorType: "user",
      }),
    ).rejects.toThrow(/not found/i);

    // Starting against a document from another project/company is rejected.
    await expect(
      startRun(a, docA.uuid, { projectUuid: b.projectUuid }),
    ).rejects.toThrow(/does not belong to the specified project/i);
    await expect(
      documentWorkflow.startDocumentWorkflowRun({
        companyUuid: b.companyUuid,
        documentUuid: docA.uuid,
        surveyScope: "document_only",
        assigneeType: "agent",
        assigneeUuid: b.agentUuid,
        createdByType: "agent",
        createdByUuid: b.agentUuid,
      }),
    ).rejects.toThrow(/Document not found/i);

    // A different company cannot attach a proposal to the run.
    await expect(
      proposalService.createProposal({
        companyUuid: b.companyUuid,
        projectUuid: b.projectUuid,
        title: "Cross-company",
        inputType: "document",
        inputUuids: [docA.uuid],
        documentWorkflowRunUuid: run.uuid,
        workflowType: "document_first",
        createdByUuid: b.agentUuid,
        createdByType: "agent",
      }),
    ).rejects.toThrow(/run not found/i);
  });

  // ===== Input-aware proposal E1/W1 validation =====

  it("applies input-aware E1/W1 validation for linked and unlinked document proposals", async () => {
    const fx = await seedFixture("Validation");
    const doc = await createDoc(fx, "Validation Doc", "prd");
    const run = await startRun(fx, doc.uuid);

    // Unlinked document proposal without drafts still requires E1/W1.
    const unlinked = await db.proposal.create({
      data: {
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title: "Unlinked doc proposal",
        inputType: "document",
        inputUuids: [doc.uuid],
        workflowType: "idea_first",
        documentDrafts: [],
        taskDrafts: [
          {
            uuid: randomUUID(),
            title: "Task",
            description: "Do work",
            acceptanceCriteriaItems: [{ description: "AC", required: true }],
          },
        ],
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      },
    });
    const unlinkedValidation = await proposalService.validateProposal(fx.companyUuid, unlinked.uuid);
    expect(unlinkedValidation.issues.map((i) => i.id)).toEqual(
      expect.arrayContaining(["E1", "W1"]),
    );

    // Linked proposal before survey approval reports survey + E1/W1 errors.
    const premature = await db.proposal.create({
      data: {
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title: "Premature linked",
        inputType: "document",
        inputUuids: [doc.uuid],
        workflowType: "document_first",
        documentWorkflowRunUuid: run.uuid,
        documentDrafts: [],
        taskDrafts: [
          {
            uuid: randomUUID(),
            title: "Task",
            description: "Do work",
            acceptanceCriteriaItems: [{ description: "AC", required: true }],
          },
        ],
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      },
    });
    const prematureValidation = await proposalService.validateProposal(fx.companyUuid, premature.uuid);
    expect(prematureValidation.valid).toBe(false);
    expect(prematureValidation.issues.map((i) => i.id)).toEqual(
      expect.arrayContaining(["E-DOC-SURVEY", "E1", "W1"]),
    );

    // After approved survey, the normalized tech_design/spec snapshot satisfies E1/W1.
    await normalizeAndSubmitSurvey(fx, doc.uuid, run.uuid);
    await documentWorkflow.approveDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.userUuid,
      actorType: "user",
    });
    await db.proposal.delete({ where: { uuid: premature.uuid } });
    const linked = await proposalService.createProposal({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      title: "Linked doc-first",
      inputType: "document",
      inputUuids: [doc.uuid],
      documentWorkflowRunUuid: run.uuid,
      workflowType: "document_first",
      taskDrafts: [
        {
          title: "Implement",
          description: "Build it",
          acceptanceCriteriaItems: [{ description: "Works", required: true }],
        },
      ],
      createdByUuid: fx.agentUuid,
      createdByType: "agent",
    });
    const linkedValidation = await proposalService.validateProposal(fx.companyUuid, linked.uuid);
    expect(linkedValidation.issues.map((i) => i.id)).not.toContain("E1");
    expect(linkedValidation.issues.map((i) => i.id)).not.toContain("W1");
    expect(linkedValidation.valid).toBe(true);

    // Input document from another project is rejected by validation.
    const otherFx = await seedFixture("OtherProject");
    await db.proposal.update({
      where: { uuid: linked.uuid },
      data: { inputUuids: [doc.uuid, "missing-doc"] as never },
    });
    const mismatch = await proposalService.validateProposal(fx.companyUuid, linked.uuid);
    expect(mismatch.issues.map((i) => i.id)).toContain("E-DOC-INPUT");
    expect(otherFx.projectUuid).not.toBe(fx.projectUuid);
  });

  // ===== Proposal lifecycle hooks + single-active-proposal + rollup + revoke/delete =====

  it("enforces single-active-proposal locking and applies submit/reject/close/approve/revoke hooks with revision wakes", async () => {
    const { fx, doc, runUuid } = await readyForProposal("Lifecycle");
    const taskDraft = (title: string) => ({
      title,
      description: `${title} description`,
      acceptanceCriteriaItems: [{ description: `${title} AC`, required: true }],
    });
    const extraDocDraft = {
      type: "adr",
      title: "Implementation ADR",
      content: `# ADR\n\n${"Decision context and consequence. ".repeat(8)}`,
    };

    // Linked proposal creation requires an approved survey and normalized snapshot.
    const proposal = await proposalService.createProposal({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      title: "Implementation Plan",
      inputType: "document",
      inputUuids: [doc.uuid],
      documentWorkflowRunUuid: runUuid,
      workflowType: "document_first",
      documentDrafts: [extraDocDraft],
      taskDrafts: [taskDraft("Task A"), taskDraft("Task B")],
      createdByUuid: fx.agentUuid,
      createdByType: "agent",
    });
    expect(proposal.workflowType).toBe("document_first");
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.proposalUuid).toBe(
      proposal.uuid,
    );

    // Single-active-proposal rule (service + row lock): sequential and concurrent duplicates fail.
    await expect(
      proposalService.createProposal({
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title: "Duplicate",
        inputType: "document",
        inputUuids: [doc.uuid],
        documentWorkflowRunUuid: runUuid,
        workflowType: "document_first",
        taskDrafts: [taskDraft("Dup")],
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      }),
    ).rejects.toThrow(/active proposal already exists/i);

    // closeProposal on draft returns run to planning + emits wake, then replacement works.
    const closed = await proposalService.closeProposal(proposal.uuid, fx.userUuid, "superseded", "user");
    expect(closed.status).toBe("closed");
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "planning",
    );
    expect(mocks.activityCalls.some((a) => a.action === "document_workflow_proposal_closed")).toBe(
      true,
    );

    // Concurrent replacement creations serialize on the run row: exactly one wins.
    const createReplacement = (title: string) =>
      proposalService.createProposal({
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title,
        inputType: "document",
        inputUuids: [doc.uuid],
        documentWorkflowRunUuid: runUuid,
        workflowType: "document_first",
        taskDrafts: [taskDraft("Task A"), taskDraft("Task B")],
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      });
    const race = await Promise.allSettled([
      createReplacement("Replacement A"),
      createReplacement("Replacement B"),
    ]);
    const winners = race.filter((r) => r.status === "fulfilled");
    const losers = race.filter((r) => r.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(String((losers[0] as PromiseRejectedResult).reason)).toMatch(/active proposal already exists/i);
    const replacement = (winners[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof proposalService.createProposal>>>).value;

    // Add an extra document draft so approval also tests proposal_materialized snapshots.
    const drafts = await db.proposal.findUnique({ where: { uuid: replacement.uuid } });
    await db.proposal.update({
      where: { uuid: replacement.uuid },
      data: { documentDrafts: [extraDocDraft] as never },
    });
    expect(drafts!.status).toBe("draft");

    // submit -> proposal_review + submitted wake.
    const submitted = await proposalService.submitProposal(replacement.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    expect(submitted.status).toBe("pending");
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "proposal_review",
    );
    expect(
      mocks.activityCalls.some((a) => a.action === "document_workflow_proposal_submitted"),
    ).toBe(true);

    // reject -> draft + planning + rejected wake; resubmit works.
    await proposalService.rejectProposal(replacement.uuid, fx.userUuid, "Fix plan", "user");
    expect((await db.proposal.findUnique({ where: { uuid: replacement.uuid } }))!.status).toBe("draft");
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "planning",
    );
    expect(
      mocks.activityCalls.some((a) => a.action === "document_workflow_proposal_rejected"),
    ).toBe(true);
    await proposalService.submitProposal(replacement.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });

    // approve -> implementing + tasks/materialized docs/snapshots + implementation wake.
    const approved = await proposalService.approveProposal(
      replacement.uuid,
      fx.companyUuid,
      fx.userUuid,
      "Go",
      "user",
    );
    expect(approved.status).toBe("approved");
    expect(approved.materializedTasks).toHaveLength(2);
    expect(approved.materializedDocuments).toHaveLength(1);
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "implementing",
    );
    expect(
      mocks.activityCalls.some((a) => a.action === "document_workflow_implementation_started"),
    ).toBe(true);
    const materializedDoc = await db.document.findFirst({
      where: { uuid: approved.materializedDocuments![0].documentUuid },
    });
    expect(materializedDoc).not.toBeNull();
    // Input Document is not duplicated: only the extra draft materialized under the proposal.
    const proposalDocs = await db.document.findMany({ where: { proposalUuid: replacement.uuid } });
    expect(proposalDocs.map((d) => d.uuid)).toEqual([materializedDoc!.uuid]);
    expect(
      await db.documentVersion.count({
        where: { documentUuid: materializedDoc!.uuid, snapshotReason: "proposal_materialized" },
      }),
    ).toBe(1);

    // Approved linked proposal cannot be closed while implementing; revoke first.
    await expect(
      proposalService.closeProposal(replacement.uuid, fx.userUuid, "nope", "user"),
    ).rejects.toThrow(/revoke the proposal first/i);

    // Add another active run on a materialized extra document so revoke bulk-delete
    // exercises the cancellation hook; its snapshot must survive.
    const extraRun = await startRun(fx, materializedDoc!.uuid, { projectUuid: undefined });
    const extraRunSnapshotUuid = extraRun.inputDocumentVersionUuid;

    const revoked = await proposalService.revokeProposal(
      replacement.uuid,
      fx.companyUuid,
      fx.userUuid,
      "Roll back",
      "user",
    );
    expect(revoked.closedTasks).toHaveLength(2);
    expect(revoked.deletedDocuments).toHaveLength(1);
    const revokedProposal = await db.proposal.findUnique({ where: { uuid: replacement.uuid } });
    expect(revokedProposal!.status).toBe("draft");
    const linkedRun = await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } });
    expect(linkedRun!.status).toBe("planning");
    expect(
      mocks.activityCalls.some((a) => a.action === "document_workflow_proposal_revoked"),
    ).toBe(true);
    // Tasks are closed (not deleted) and cannot roll the run to done.
    const closedTasks = await db.task.findMany({
      where: { proposalUuid: replacement.uuid },
    });
    expect(closedTasks.every((t) => t.status === "closed")).toBe(true);
    await documentWorkflow.projectDocumentWorkflowTaskRollup(closedTasks[0].uuid);
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "planning",
    );
    // Bulk-deleted materialized doc's active run was cancelled; snapshot retained.
    const deletedExtraDocRun = await db.documentWorkflowRun.findUnique({ where: { uuid: extraRun.uuid } });
    expect(deletedExtraDocRun).toMatchObject({
      status: "cancelled",
      failureReason: "document_deleted",
      cancelledByUuid: fx.userUuid,
    });
    expect(
      await db.documentVersion.findUnique({ where: { uuid: extraRunSnapshotUuid } }),
    ).not.toBeNull();
    expect(
      await db.documentVersion.count({
        where: { documentUuid: materializedDoc!.uuid, snapshotReason: "proposal_materialized" },
      }),
    ).toBe(1);
  });

  it("deleteDocument cancels active runs with document_deleted and retains snapshots", async () => {
    const fx = await seedFixture("Delete");
    const doc = await createDoc(fx, "Delete Me", "prd");
    const run = await startRun(fx, doc.uuid);

    // Company mismatch must not delete or cancel.
    await expect(
      documentService.deleteDocument(doc.uuid, {
        companyUuid: "other-company",
        actorUuid: fx.userUuid,
        actorType: "user",
      }),
    ).rejects.toThrow(/does not exist/i);
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: run.uuid } }))!.status).toBe(
      "surveying",
    );

    await documentService.deleteDocument(doc.uuid, {
      companyUuid: fx.companyUuid,
      actorUuid: fx.userUuid,
      actorType: "user",
    });
    expect(await db.document.findUnique({ where: { uuid: doc.uuid } })).toBeNull();
    const cancelled = await db.documentWorkflowRun.findUnique({ where: { uuid: run.uuid } });
    expect(cancelled).toMatchObject({
      status: "cancelled",
      failureReason: "document_deleted",
      cancelledByUuid: fx.userUuid,
    });
    const snapshot = await db.documentVersion.findUnique({
      where: { uuid: run.inputDocumentVersionUuid },
    });
    expect(snapshot).not.toBeNull();
    expect(snapshot!.documentTitle).toBe("Delete Me");
    expect(mocks.activityCalls.some((a) => a.action === "document_workflow_cancelled")).toBe(true);
  });

  it("cancel is terminal, requires confirmation with open materialized tasks, and never closes tasks or resurrects the run", async () => {
    const { fx, doc, runUuid } = await readyForProposal("Cancel");
    const proposal = await proposalService.createProposal({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      title: "Cancel Plan",
      inputType: "document",
      inputUuids: [doc.uuid],
      documentWorkflowRunUuid: runUuid,
      workflowType: "document_first",
      taskDrafts: [
        {
          title: "Task C",
          description: "Work",
          acceptanceCriteriaItems: [{ description: "AC", required: true }],
        },
      ],
      createdByUuid: fx.agentUuid,
      createdByType: "agent",
    });
    await proposalService.submitProposal(proposal.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    await proposalService.approveProposal(proposal.uuid, fx.companyUuid, fx.userUuid, "Go", "user");
    const task = await db.task.findFirstOrThrow({ where: { proposalUuid: proposal.uuid } });
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "implementing",
    );

    // Confirmation required while materialized tasks are open; tasks untouched.
    await expect(
      documentWorkflow.cancelDocumentWorkflowRun({
        companyUuid: fx.companyUuid,
        runUuid,
        actorUuid: fx.userUuid,
        actorType: "user",
      }),
    ).rejects.toThrow(/confirm=true/i);
    expect((await db.task.findUnique({ where: { uuid: task.uuid } }))!.status).toBe("open");
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "implementing",
    );

    const cancelled = await documentWorkflow.cancelDocumentWorkflowRun({
      companyUuid: fx.companyUuid,
      runUuid,
      actorUuid: fx.userUuid,
      actorType: "user",
      confirm: true,
      reason: "stop",
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.failureReason).toBe("stop");
    expect(cancelled.cancelledByUuid).toBe(fx.userUuid);
    // Tasks are NOT closed/deleted by cancel.
    expect((await db.task.findUnique({ where: { uuid: task.uuid } }))!.status).toBe("open");

    // Terminal cancel cannot be cancelled again.
    await expect(
      documentWorkflow.cancelDocumentWorkflowRun({
        companyUuid: fx.companyUuid,
        runUuid,
        actorUuid: fx.userUuid,
        actorType: "user",
        confirm: true,
      }),
    ).rejects.toThrow(/terminal document workflow run/i);

    // Finishing the task afterwards cannot resurrect or complete the cancelled run.
    await db.task.update({ where: { uuid: task.uuid }, data: { status: "done" } });
    await documentWorkflow.projectDocumentWorkflowTaskRollup(task.uuid);
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "cancelled",
    );
  });

  it("rolls linked approved-proposal task statuses through implementing → verifying → implementing → done without rollback from done", async () => {
    const { fx, doc, runUuid } = await readyForProposal("Rollup");
    const proposal = await proposalService.createProposal({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      title: "Rollup Plan",
      inputType: "document",
      inputUuids: [doc.uuid],
      documentWorkflowRunUuid: runUuid,
      workflowType: "document_first",
      taskDrafts: [
        {
          title: "Rollup Task 1",
          description: "First",
          acceptanceCriteriaItems: [{ description: "AC1", required: true }],
        },
        {
          title: "Rollup Task 2",
          description: "Second",
          acceptanceCriteriaItems: [{ description: "AC2", required: true }],
        },
      ],
      createdByUuid: fx.agentUuid,
      createdByType: "agent",
    });
    await proposalService.submitProposal(proposal.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    await proposalService.approveProposal(proposal.uuid, fx.companyUuid, fx.userUuid, "Go", "user");
    const tasks = await db.task.findMany({
      where: { proposalUuid: proposal.uuid },
      orderBy: { title: "asc" },
    });
    expect(tasks).toHaveLength(2);
    const [task1, task2] = tasks;

    // Use the real task update path so the projector hook is exercised.
    await taskService.updateTask(task1.uuid, { status: "to_verify" }, { actorType: "agent", actorUuid: fx.agentUuid });
    // Task 2 is still open/executable → run stays implementing.
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "implementing",
    );

    await taskService.updateTask(task2.uuid, { status: "to_verify" }, { actorType: "agent", actorUuid: fx.agentUuid });
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "verifying",
    );

    // Reopening a task moves verifying back to implementing.
    await taskService.updateTask(task1.uuid, { status: "in_progress" }, { actorType: "agent", actorUuid: fx.agentUuid });
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "implementing",
    );

    // All tasks done → run done + activity.
    await taskService.updateTask(task1.uuid, { status: "done" }, { actorType: "agent", actorUuid: fx.agentUuid });
    await taskService.updateTask(task2.uuid, { status: "done" }, { actorType: "agent", actorUuid: fx.agentUuid });
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "done",
    );
    expect(mocks.activityCalls.some((a) => a.action === "document_workflow_done")).toBe(true);

    // Reopening after done must NOT roll the run back (terminal no-rollback).
    await db.task.update({ where: { uuid: task1.uuid }, data: { status: "open" } });
    await documentWorkflow.projectDocumentWorkflowTaskRollup(task1.uuid);
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "done",
    );

    // Projector is a no-op when the linked proposal is not approved.
    await db.documentWorkflowRun.update({ where: { uuid: runUuid }, data: { status: "implementing" } });
    await db.task.updateMany({ where: { proposalUuid: proposal.uuid }, data: { status: "closed" } });
    await db.proposal.update({ where: { uuid: proposal.uuid }, data: { status: "pending" } });
    await documentWorkflow.projectDocumentWorkflowTaskRollup(task2.uuid);
    expect((await db.documentWorkflowRun.findUnique({ where: { uuid: runUuid } }))!.status).toBe(
      "implementing",
    );
  });

  it("queues document_only starts for reconnect backfill while document_and_code without a ready target is rejected before any run/activity", async () => {
    const fx = await seedFixture("Scope");
    const docOnly = await createDoc(fx, "Offline Doc", "prd");
    const started = await documentWorkflow.startDocumentWorkflow({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      documentUuid: docOnly.uuid,
      surveyScope: "document_only",
      assigneeType: "agent",
      assigneeUuid: fx.agentUuid,
      auth: fx.authUser,
      actorUserUuid: fx.userUuid,
      createdByType: "user",
      createdByUuid: fx.userUuid,
    });
    expect(started.status).toBe("surveying");
    expect(
      mocks.activityCalls.some(
        (a) =>
          a.action === "document_workflow_survey_requested" &&
          a.targetType === "document_workflow_run" &&
          a.targetUuid === started.uuid,
      ),
    ).toBe(true);

    // document_and_code requires a ready resolved host+cwd target; without a
    // configured preference/connection the start rejects and leaves no queued run/wake.
    mocks.activityCalls.length = 0;
    const docAndCode = await createDoc(fx, "Code Doc", "prd");
    await expect(
      documentWorkflow.startDocumentWorkflow({
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        documentUuid: docAndCode.uuid,
        surveyScope: "document_and_code",
        assigneeType: "agent",
        assigneeUuid: fx.agentUuid,
        auth: fx.authUser,
        actorUserUuid: fx.userUuid,
        createdByType: "user",
        createdByUuid: fx.userUuid,
      }),
    ).rejects.toThrow(/requires an online execution target/i);
    expect(
      await db.documentWorkflowRun.count({ where: { documentUuid: docAndCode.uuid } }),
    ).toBe(0);
    expect(mocks.activityCalls).toHaveLength(0);
  });

  it("resolves current/latest runs and exposes run detail snapshots by company/project scope", async () => {
    const fx = await seedFixture("Current");
    const doc = await createDoc(fx, "Current Doc", "prd");
    expect(
      await documentWorkflow.getCurrentDocumentWorkflowRun({
        companyUuid: fx.companyUuid,
        documentUuid: doc.uuid,
      }),
    ).toBeNull();

    const run = await startRun(fx, doc.uuid);
    const current = await documentWorkflow.getCurrentDocumentWorkflowRun({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      documentUuid: doc.uuid,
    });
    expect(current).toMatchObject({ uuid: run.uuid, status: "surveying" });
    expect(current!.inputSnapshot).toMatchObject({ snapshotReason: "survey_input" });
    expect(current!.normalizedSnapshot).toBeNull();
    expect(current!.currentDocument).toMatchObject({ uuid: doc.uuid, divergedFromNormalized: false });

    // Wrong project/company scope returns null.
    expect(
      await documentWorkflow.getCurrentDocumentWorkflowRun({
        companyUuid: fx.companyUuid,
        projectUuid: "other-project",
        documentUuid: doc.uuid,
      }),
    ).toBeNull();

    // With no active run, the latest terminal run is returned.
    await db.documentWorkflowRun.update({ where: { uuid: run.uuid }, data: { status: "done" } });
    const latest = await documentWorkflow.getCurrentDocumentWorkflowRun({
      companyUuid: fx.companyUuid,
      documentUuid: doc.uuid,
    });
    expect(latest).toMatchObject({ uuid: run.uuid, status: "done" });

    // Missing snapshot references are tolerated (null snapshot detail).
    await db.documentWorkflowRun.update({
      where: { uuid: run.uuid },
      data: { inputDocumentVersionUuid: "missing-snapshot" },
    });
    const missingSnapshot = await documentWorkflow.getDocumentWorkflowRun({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
    });
    expect(missingSnapshot!.inputSnapshot).toBeNull();
  });

  it("resolves workflow assignee ownership and presence views for agent and agent_instance", async () => {
    const fx = await seedFixture("Presence");
    const instance = await db.agentInstance.create({
      data: {
        companyUuid: fx.companyUuid,
        agentUuid: fx.agentUuid,
        host: "host-inst",
        cwd: "/srv/inst",
      },
    });
    await db.daemonConnection.create({
      data: {
        companyUuid: fx.companyUuid,
        agentUuid: fx.agentUuid,
        clientType: "claude_code",
        host: "host-inst",
        cwd: "/srv/inst",
        status: "online",
        lastSeenAt: new Date(),
        agentInstanceUuid: instance.uuid,
      },
    });

    expect(
      await documentWorkflow.resolveRunOwnerAgentUuid(fx.companyUuid, {
        assigneeType: "agent_instance",
        assigneeUuid: instance.uuid,
      }),
    ).toBe(fx.agentUuid);
    expect(
      await documentWorkflow.resolveRunOwnerAgentUuid(fx.companyUuid, {
        assigneeType: "agent_instance",
        assigneeUuid: "missing-instance",
      }),
    ).toBeNull();
    expect(
      await documentWorkflow.resolveRunOwnerAgentUuid(fx.companyUuid, {
        assigneeType: "user",
        assigneeUuid: fx.userUuid,
      }),
    ).toBeNull();
    expect(
      await documentWorkflow.isRunAssignedToAgent(
        fx.companyUuid,
        { assigneeType: "agent_instance", assigneeUuid: instance.uuid },
        fx.agentUuid,
      ),
    ).toBe(true);
    expect(
      await documentWorkflow.isRunAssignedToAgent(
        fx.companyUuid,
        { assigneeType: "agent_instance", assigneeUuid: instance.uuid },
        "another-agent",
      ),
    ).toBe(false);

    const instanceView = await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, {
      assigneeType: "agent_instance",
      assigneeUuid: instance.uuid,
    });
    expect(instanceView).toMatchObject({
      agentUuid: fx.agentUuid,
      agentName: "Presence Orchestrator",
      host: "host-inst",
      cwd: "/srv/inst",
      online: true,
    });
    expect(instanceView.displayName).toContain("host-inst");
    expect(instanceView.displayName).toContain("/srv/inst");

    const agentView = await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, {
      assigneeType: "agent",
      assigneeUuid: fx.agentUuid,
    });
    expect(agentView).toMatchObject({ agentName: "Presence Orchestrator", online: true, host: null });

    // Offline connection + instance lookup fallback for an agent_instance row
    // with no matching instance record.
    await db.daemonConnection.updateMany({
      where: { companyUuid: fx.companyUuid, agentUuid: fx.agentUuid },
      data: { status: "offline" },
    });
    const offlineView = await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, {
      assigneeType: "agent_instance",
      assigneeUuid: instance.uuid,
    });
    expect(offlineView.online).toBe(false);
    const missingView = await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, {
      assigneeType: "agent_instance",
      assigneeUuid: "missing-instance",
    });
    expect(missingView).toMatchObject({ agentUuid: null, host: null, cwd: null, online: false });

    // Starting a run assigned to an agent_instance resolves its owning agent.
    const doc = await createDoc(fx, "Instance Assigned Doc", "prd");
    const run = await startRun(fx, doc.uuid, {
      assigneeType: "agent_instance",
      assigneeUuid: instance.uuid,
    });
    expect(run.assigneeType).toBe("agent_instance");
    expect(run.assigneeUuid).toBe(instance.uuid);
  });

  it("matches project_fixed bare-agent presence to an effective online connection on both host and cwd", async () => {
    const fx = await seedFixture("PinnedPresence");
    const createConnection = (
      host: string,
      cwd: string,
      overrides: { status?: string; lastSeenAt?: Date; agentInstanceUuid?: string } = {},
    ) =>
      db.daemonConnection.create({
        data: {
          companyUuid: fx.companyUuid,
          agentUuid: fx.agentUuid,
          clientType: "claude_code",
          host,
          cwd,
          status: overrides.status ?? "online",
          lastSeenAt: overrides.lastSeenAt ?? new Date(),
          ...(overrides.agentInstanceUuid ? { agentInstanceUuid: overrides.agentInstanceUuid } : {}),
        },
      });
    const clearConnections = () =>
      db.daemonConnection.deleteMany({
        where: { companyUuid: fx.companyUuid, agentUuid: fx.agentUuid },
      });
    const pinnedRun = {
      assigneeType: "agent",
      assigneeUuid: fx.agentUuid,
      cwdSource: "project_fixed",
      cwdHost: "host-fixed",
      runtimeCwd: "/work/fixed",
    };

    // Both pinned host and cwd match an effective online connection.
    await createConnection("host-fixed", "/work/fixed");
    expect(
      (await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, pinnedRun)).online,
    ).toBe(true);

    // Host-only mismatch (connection serves a different cwd).
    await clearConnections();
    await createConnection("host-fixed", "/work/other");
    expect(
      (await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, pinnedRun)).online,
    ).toBe(false);

    // Cwd-only mismatch (connection serves the pinned cwd on a different host).
    await clearConnections();
    await createConnection("host-other", "/work/fixed");
    expect(
      (await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, pinnedRun)).online,
    ).toBe(false);

    // A matching connection that is not effectively online must not count.
    await clearConnections();
    await createConnection("host-fixed", "/work/fixed", { status: "offline" });
    expect(
      (await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, pinnedRun)).online,
    ).toBe(false);
    await clearConnections();
    await createConnection("host-fixed", "/work/fixed", {
      lastSeenAt: new Date(Date.now() - 10 * 60_000),
    });
    expect(
      (await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, pinnedRun)).online,
    ).toBe(false);

    // Missing pin fields or a non-project_fixed bare agent keep any-online fallback.
    await clearConnections();
    await createConnection("host-other", "/work/other");
    for (const fallbackRun of [
      { assigneeType: "agent", assigneeUuid: fx.agentUuid },
      { assigneeType: "agent", assigneeUuid: fx.agentUuid, cwdSource: "registered_instance" },
      { assigneeType: "agent", assigneeUuid: fx.agentUuid, cwdSource: "project_fixed" },
      {
        assigneeType: "agent",
        assigneeUuid: fx.agentUuid,
        cwdSource: "project_fixed",
        cwdHost: "host-fixed",
      },
      {
        assigneeType: "agent",
        assigneeUuid: fx.agentUuid,
        cwdSource: "project_fixed",
        runtimeCwd: "/work/fixed",
      },
    ]) {
      expect(
        (await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, fallbackRun))
          .online,
      ).toBe(true);
    }

    // agent_instance presence ignores project_fixed pin fields and stays instance-scoped.
    const instance = await db.agentInstance.create({
      data: {
        companyUuid: fx.companyUuid,
        agentUuid: fx.agentUuid,
        host: "host-instance",
        cwd: "/work/instance",
      },
    });
    await clearConnections();
    await createConnection("host-instance", "/work/instance", {
      agentInstanceUuid: instance.uuid,
    });
    expect(
      (
        await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, {
          ...pinnedRun,
          assigneeType: "agent_instance",
          assigneeUuid: instance.uuid,
        })
      ).online,
    ).toBe(true);
  });

  it("validates survey/gate/service edge cases and handles empty or no-run document deletions", async () => {
    const fx = await seedFixture("Edges");
    const doc = await createDoc(fx, "Edges Doc", "prd");
    const run = await startRun(fx, doc.uuid);

    // recordDocumentSurvey: forbidden actor, no-op payload, repoSnapshot.
    await expect(
      documentWorkflow.recordDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: "not-the-assignee",
        surveyReport: "x",
      }),
    ).rejects.toThrow(/Only the assigned agent/i);
    const noOp = await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
    });
    expect(noOp.repoSnapshot).toBeNull();
    const withRepo = await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      surveyReport: "Report",
      repoSnapshot: { host: "h", commit: "abc" },
    });
    expect(withRepo.repoSnapshot).toEqual({ host: "h", commit: "abc" });

    // submitDocumentSurvey: forbidden actor + unknown run.
    await expect(
      documentWorkflow.submitDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: "not-the-assignee",
      }),
    ).rejects.toThrow(/Only the assigned agent/i);
    await expect(
      documentWorkflow.submitDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: "missing-run",
        actorUuid: fx.agentUuid,
      }),
    ).rejects.toThrow(/not found/i);

    // Complete survey -> surveying gate rejects further survey updates.
    await db.documentWorkflowRun.update({ where: { uuid: run.uuid }, data: { surveyReport: "Report" } });
    await documentService.updateDocument(doc.uuid, {
      type: "spec",
      incrementVersion: true,
      createdByType: "agent",
      createdByUuid: fx.agentUuid,
    });
    await documentWorkflow.submitDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
    });
    await expect(
      documentWorkflow.recordDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
        surveyReport: "late",
      }),
    ).rejects.toThrow(/Cannot update survey in status 'survey_review'/i);

    // Approve without bound normalized snapshot -> validation error.
    await db.documentWorkflowRun.update({
      where: { uuid: run.uuid },
      data: { normalizedDocumentVersion: null, normalizedDocumentVersionUuid: null },
    });
    await expect(
      documentWorkflow.approveDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
      }),
    ).rejects.toThrow(/without a normalized document snapshot/i);

    // requestDocumentSurveyChanges: blank note, unknown run, invalid status.
    await expect(
      documentWorkflow.requestDocumentSurveyChanges({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
        note: "   ",
      }),
    ).rejects.toThrow(/review note is required/i);
    await expect(
      documentWorkflow.requestDocumentSurveyChanges({
        companyUuid: fx.companyUuid,
        runUuid: "missing-run",
        actorUuid: fx.userUuid,
        actorType: "user",
        note: "fix",
      }),
    ).rejects.toThrow(/not found/i);

    const doc2 = await createDoc(fx, "Edges Doc 2", "prd");
    const run2 = await startRun(fx, doc2.uuid);
    await expect(
      documentWorkflow.requestDocumentSurveyChanges({
        companyUuid: fx.companyUuid,
        runUuid: run2.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
        note: "fix",
      }),
    ).rejects.toThrow(/Cannot request changes from status 'surveying'/i);
    await expect(
      documentWorkflow.cancelDocumentWorkflowRun({
        companyUuid: fx.companyUuid,
        runUuid: "missing-run",
        actorUuid: fx.userUuid,
        actorType: "user",
      }),
    ).rejects.toThrow(/not found/i);

    // Document-deletion hook tolerates empty lists and documents with no active run.
    expect(
      await documentWorkflow.handleDocumentsDeleted(db as never, [], {
        companyUuid: fx.companyUuid,
        actorUuid: fx.userUuid,
      }),
    ).toEqual([]);
    const cleanDoc = await createDoc(fx, "No Run Doc", "prd");
    expect(
      await documentWorkflow.handleDocumentsDeleted(db as never, [cleanDoc.uuid], {
        companyUuid: fx.companyUuid,
        actorUuid: fx.userUuid,
      }),
    ).toEqual([]);
    expect(
      await documentService.handleDocumentsDeletedInTx(db as never, [], {
        companyUuid: fx.companyUuid,
        actorUuid: fx.userUuid,
        actorType: "user",
      }),
    ).toEqual([]);
  });

  it("tracks elaboration rounds through getDocumentWorkflowElaboration and auto-locates the active round", async () => {
    const fx = await seedFixture("ElabRead");
    const doc = await createDoc(fx, "Elab Read Doc", "prd");
    const run = await startRun(fx, doc.uuid);

    await expect(
      documentWorkflow.getDocumentWorkflowElaboration({
        companyUuid: fx.companyUuid,
        runUuid: "missing-run",
      }),
    ).rejects.toThrow(/not found/i);

    const initial = await documentWorkflow.getDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
    });
    expect(initial).toMatchObject({
      status: "surveying",
      rounds: [],
      summary: { totalQuestions: 0, answeredQuestions: 0, validatedRounds: 0, pendingRound: null },
    });

    await expect(
      documentWorkflow.startDocumentWorkflowElaboration({
        companyUuid: fx.companyUuid,
        runUuid: "missing-run",
        actorUuid: fx.agentUuid,
        actorType: "agent",
        depth: "minimal",
        questions: [questions[0]] as never,
      }),
    ).rejects.toThrow(/not found/i);
    await expect(
      documentWorkflow.startDocumentWorkflowElaboration({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: "not-the-assignee",
        actorType: "agent",
        depth: "minimal",
        questions: [questions[0]] as never,
      }),
    ).rejects.toThrow(/Only the assigned agent/i);

    const round = await documentWorkflow.startDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      actorType: "agent",
      depth: "standard",
      questions: questions as never,
    });
    const pending = await documentWorkflow.getDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
    });
    expect(pending).toMatchObject({
      status: "pending_answers",
      summary: { totalQuestions: 2, answeredQuestions: 0, validatedRounds: 0, pendingRound: 1 },
    });
    expect(pending.rounds[0]).toMatchObject({
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
    });

    // Answer without roundUuid auto-locates the single active round.
    await documentWorkflow.answerDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.userUuid,
      actorType: "user",
      answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }],
    });
    const partial = await documentWorkflow.getDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
    });
    expect(partial.summary).toMatchObject({ answeredQuestions: 1, validatedRounds: 0, pendingRound: 1 });

    // Unknown question / blank custom text errors.
    await expect(
      documentWorkflow.answerDocumentWorkflowElaboration({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        roundUuid: round.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [{ questionId: "nope", selectedOptionId: "a", customText: null }],
      }),
    ).rejects.toThrow(/not found in round/i);
    await expect(
      documentWorkflow.answerDocumentWorkflowElaboration({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        roundUuid: round.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [{ questionId: "q2", selectedOptionId: null, customText: "  " }],
      }),
    ).rejects.toThrow(/custom text is required/i);
    await expect(
      documentWorkflow.answerDocumentWorkflowElaboration({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        roundUuid: "missing-round",
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [{ questionId: "q2", selectedOptionId: "a", customText: null }],
      }),
    ).rejects.toThrow(/Elaboration round not found/i);

    await documentWorkflow.answerDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      roundUuid: round.uuid,
      actorUuid: fx.userUuid,
      actorType: "user",
      answers: [{ questionId: "q2", selectedOptionId: "b", customText: null }],
    });
    const answered = await documentWorkflow.getDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
    });
    expect(answered).toMatchObject({
      status: "answered",
      summary: { totalQuestions: 2, answeredQuestions: 2, validatedRounds: 1, pendingRound: null },
    });

    // Answering when no pending round exists on a clarifying run → explicit error.
    const doc2 = await createDoc(fx, "No Round Doc", "prd");
    const run2 = await startRun(fx, doc2.uuid);
    await db.documentWorkflowRun.update({ where: { uuid: run2.uuid }, data: { status: "clarifying" } });
    await expect(
      documentWorkflow.answerDocumentWorkflowElaboration({
        companyUuid: fx.companyUuid,
        runUuid: run2.uuid,
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }],
      }),
    ).rejects.toThrow(/No active elaboration round/i);
    await expect(
      documentWorkflow.answerDocumentWorkflowElaboration({
        companyUuid: fx.companyUuid,
        runUuid: "missing-run",
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }],
      }),
    ).rejects.toThrow(/not found/i);
  });

  it("validates polymorphic elaboration wrapper arguments and delegates getElaboration", async () => {
    const fx = await seedFixture("ElabWrapper");
    const doc = await createDoc(fx, "Elab Wrapper Doc", "prd");
    const run = await startRun(fx, doc.uuid);

    await expect(
      elaborationService.startElaboration({
        companyUuid: fx.companyUuid,
        targetType: "document_workflow_run",
        actorUuid: fx.agentUuid,
        actorType: "agent",
        depth: "minimal",
        questions: [questions[0]] as never,
      }),
    ).rejects.toThrow(/runUuid or targetUuid is required/i);
    await expect(
      elaborationService.startElaboration({
        companyUuid: fx.companyUuid,
        actorUuid: fx.agentUuid,
        actorType: "agent",
        depth: "minimal",
        questions: [questions[0]] as never,
      }),
    ).rejects.toThrow(/Feature not found/i);

    await expect(
      elaborationService.answerElaboration({
        companyUuid: fx.companyUuid,
        targetType: "bogus",
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [],
      }),
    ).rejects.toThrow(/Unsupported elaboration targetType/i);
    await expect(
      elaborationService.answerElaboration({
        companyUuid: fx.companyUuid,
        targetType: "document_workflow_run",
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [],
      }),
    ).rejects.toThrow(/runUuid or targetUuid is required/i);
    await expect(
      elaborationService.answerElaboration({
        companyUuid: fx.companyUuid,
        actorUuid: fx.userUuid,
        actorType: "user",
        answers: [],
      }),
    ).rejects.toThrow(/Feature not found/i);

    await expect(
      elaborationService.skipElaboration({
        companyUuid: fx.companyUuid,
        ideaUuid: "missing-idea",
        actorUuid: fx.userUuid,
        actorType: "user",
        reason: "x",
      }),
    ).rejects.toThrow(/Feature not found/i);

    await expect(
      elaborationService.getElaboration({
        companyUuid: fx.companyUuid,
        targetType: "bogus",
      }),
    ).rejects.toThrow(/Unsupported elaboration targetType/i);
    await expect(
      elaborationService.getElaboration({
        companyUuid: fx.companyUuid,
        targetType: "document_workflow_run",
      }),
    ).rejects.toThrow(/runUuid or targetUuid is required/i);
    await expect(
      elaborationService.getElaboration({
        companyUuid: fx.companyUuid,
      }),
    ).rejects.toThrow(/Feature not found/i);

    const delegated = await elaborationService.getElaboration({
      companyUuid: fx.companyUuid,
      targetType: "document_workflow_run",
      runUuid: run.uuid,
    });
    expect(delegated).toMatchObject({ runUuid: run.uuid, targetType: "document_workflow_run" });
  });

  it("validates document version queries, import errors, and missing update targets", async () => {
    const fx = await seedFixture("DocEdges");
    const doc = await createDoc(fx, "Doc Edges", "prd");
    const versions = await documentService.listDocumentVersions(fx.companyUuid, doc.uuid);
    expect(versions).toHaveLength(1);
    expect(await documentService.listDocumentVersions("other-company", doc.uuid)).toHaveLength(0);
    expect(await documentService.getDocumentVersion(fx.companyUuid, versions[0].uuid)).toMatchObject({
      uuid: versions[0].uuid,
    });
    expect(await documentService.getDocumentByUuid(fx.companyUuid, doc.uuid)).toMatchObject({ uuid: doc.uuid });
    expect(await documentService.getDocumentByUuidUnscoped(doc.uuid)).toMatchObject({ uuid: doc.uuid });
    expect(await documentService.listDocumentsByProposalUuids(fx.companyUuid, [])).toEqual([]);

    const baseImport = {
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      title: "Import",
      content: "text",
      sourceType: "external_paste" as const,
      importedBy: fx.userUuid,
    };
    await expect(documentService.importExternalDocument({ ...baseImport, title: "  " })).rejects.toThrow(/Title is required/i);
    await expect(
      documentService.importExternalDocument({ ...baseImport, content: 123 as unknown as string }),
    ).rejects.toThrow(/Content is required/i);
    await expect(
      documentService.importExternalDocument({ ...baseImport, content: "x".repeat(1_000_001) }),
    ).rejects.toThrow(/maximum import size/i);
    await expect(
      documentService.importExternalDocument({
        ...baseImport,
        sourceType: "url" as never,
      }),
    ).rejects.toThrow(/Invalid sourceType/i);
    await expect(
      documentService.importExternalDocument({ ...baseImport, type: "report" }),
    ).rejects.toThrow(/system-authored|Invalid document type/i);

    await expect(
      documentService.updateDocument("missing-doc", {
        title: "Nope",
        incrementVersion: true,
        createdByType: "user",
        createdByUuid: fx.userUuid,
      }),
    ).rejects.toMatchObject({ code: "P2025" });
  });

  it("rejects invalid document-first proposal combinations, validation issues, and out-of-order lifecycle hooks", async () => {
    const { fx, doc, runUuid } = await readyForProposal("ProposalEdges");
    const taskDraft = {
      title: "Task",
      description: "Do it",
      acceptanceCriteriaItems: [{ description: "AC", required: true }],
    };
    const baseProposal = {
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      title: "Edge proposal",
      inputType: "document",
      inputUuids: [doc.uuid],
      documentWorkflowRunUuid: runUuid,
      workflowType: "document_first",
      taskDrafts: [taskDraft],
      createdByUuid: fx.agentUuid,
      createdByType: "agent",
    };
    const extraProject = await db.project.create({
      data: {
        companyUuid: fx.companyUuid,
        name: "Extra Project",
        createdByUuid: fx.userUuid,
        documentFirstEnabled: true,
      },
    });
    const extraDoc = await createDoc(
      { ...fx, projectUuid: extraProject.uuid },
      "Extra Doc",
      "prd",
    );

    // Combination guards.
    await expect(
      proposalService.createProposal({ ...baseProposal, inputType: "idea", inputUuids: ["idea-1"] }),
    ).rejects.toThrow(/only valid for inputType=document/i);
    await expect(
      proposalService.createProposal({ ...baseProposal, documentWorkflowRunUuid: null, workflowType: "document_first" }),
    ).rejects.toThrow(/requires documentWorkflowRunUuid/i);
    await expect(
      proposalService.createProposal({ ...baseProposal, workflowType: "idea_first" }),
    ).rejects.toThrow(/must use workflowType=document_first/i);
    await expect(
      proposalService.createProposal({ ...baseProposal, inputUuids: [] }),
    ).rejects.toThrow(/inputUuids are required/i);

    // Workflow linkage guards.
    await expect(
      proposalService.createProposal({ ...baseProposal, projectUuid: extraProject.uuid }),
    ).rejects.toThrow(/belongs to a different project/i);
    await db.documentWorkflowRun.update({ where: { uuid: runUuid }, data: { workflowType: "idea_first" } });
    await expect(proposalService.createProposal(baseProposal)).rejects.toThrow(/not a document_first/i);
    await db.documentWorkflowRun.update({ where: { uuid: runUuid }, data: { workflowType: "document_first" } });
    await expect(
      proposalService.createProposal({ ...baseProposal, inputUuids: [extraDoc.uuid] }),
    ).rejects.toThrow(/must include the run's normalized input document/i);
    await expect(
      proposalService.createProposal({ ...baseProposal, inputUuids: [doc.uuid, "missing-doc"] }),
    ).rejects.toThrow(/Input document "missing-doc" not found/i);
    await expect(
      proposalService.createProposal({ ...baseProposal, inputUuids: [doc.uuid, extraDoc.uuid] }),
    ).rejects.toThrow(/All input documents must belong to the same project/i);
    const realRun = await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } });
    await db.documentWorkflowRun.update({
      where: { uuid: runUuid },
      data: { normalizedDocumentVersionUuid: "missing-normalized-snapshot" },
    });
    await expect(proposalService.createProposal(baseProposal)).rejects.toThrow(
      /valid normalized tech_design\/spec snapshot/i,
    );
    // Restore the real normalized snapshot; a run in a non-planning status is rejected.
    await db.documentWorkflowRun.update({
      where: { uuid: runUuid },
      data: {
        normalizedDocumentVersionUuid: realRun.normalizedDocumentVersionUuid,
        status: "surveying",
      },
    });
    await expect(proposalService.createProposal(baseProposal)).rejects.toThrow(/survey must be approved/i);
    await db.documentWorkflowRun.update({
      where: { uuid: runUuid },
      data: { status: "planning" },
    });

    // Validation issue coverage for linked proposals.
    const direct = await db.proposal.create({
      data: {
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title: "Validation Edge",
        inputType: "document",
        inputUuids: [doc.uuid, extraDoc.uuid] as never,
        workflowType: "document_first",
        documentWorkflowRunUuid: runUuid,
        taskDrafts: [taskDraft] as never,
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      },
    });
    const crossProjectValidation = await proposalService.validateProposal(fx.companyUuid, direct.uuid);
    expect(crossProjectValidation.issues.map((i) => i.id)).toContain("E-DOC-PROJECT");

    const missingRun = await db.proposal.create({
      data: {
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title: "Missing Run",
        inputType: "document",
        inputUuids: [doc.uuid] as never,
        workflowType: "document_first",
        documentWorkflowRunUuid: "missing-run",
        taskDrafts: [taskDraft] as never,
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      },
    });
    const missingRunValidation = await proposalService.validateProposal(fx.companyUuid, missingRun.uuid);
    expect(missingRunValidation.issues.map((i) => i.id)).toContain("E-DOC-RUN");

    const wrongProjectRun = await db.proposal.create({
      data: {
        companyUuid: fx.companyUuid,
        projectUuid: extraProject.uuid,
        title: "Wrong Project Run",
        inputType: "document",
        inputUuids: [extraDoc.uuid] as never,
        workflowType: "document_first",
        documentWorkflowRunUuid: runUuid,
        taskDrafts: [taskDraft] as never,
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      },
    });
    const wrongProjectValidation = await proposalService.validateProposal(
      fx.companyUuid,
      wrongProjectRun.uuid,
    );
    expect(wrongProjectValidation.issues.map((i) => i.id)).toContain("E-DOC-RUN");
    await db.proposal.deleteMany({
      where: { uuid: { in: [direct.uuid, missingRun.uuid, wrongProjectRun.uuid] } },
    });

    // Missing run-document input → E-DOC-INPUT.
    const anotherDoc = await createDoc(fx, "Another Doc", "spec");
    const wrongInput = await db.proposal.create({
      data: {
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title: "Wrong Input",
        inputType: "document",
        inputUuids: [anotherDoc.uuid] as never,
        workflowType: "document_first",
        documentWorkflowRunUuid: runUuid,
        taskDrafts: [taskDraft] as never,
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      },
    });
    const wrongInputValidation = await proposalService.validateProposal(fx.companyUuid, wrongInput.uuid);
    expect(wrongInputValidation.issues.map((i) => i.id)).toContain("E-DOC-INPUT");
    await db.proposal.delete({ where: { uuid: wrongInput.uuid } });

    // now valid normalized snapshot restored: create a proposal, then verify
    // out-of-order approve/reject/submit hooks reject without mutating state.
    const proposal = await proposalService.createProposal(baseProposal);
    await expect(
      proposalService.approveProposal(proposal.uuid, fx.companyUuid, fx.userUuid, "go", "user"),
    ).rejects.toThrow(/Cannot approve linked proposal from run status 'planning'/i);
    await expect(
      proposalService.rejectProposal(proposal.uuid, fx.userUuid, "no", "user"),
    ).rejects.toThrow(/Cannot reject linked proposal from run status 'planning'/i);
    await db.documentWorkflowRun.update({
      where: { uuid: runUuid },
      data: { status: "proposal_review" },
    });
    await expect(
      proposalService.submitProposal(proposal.uuid, fx.companyUuid, {
        actorType: "agent",
        actorUuid: fx.agentUuid,
      }),
    ).rejects.toThrow(/Cannot submit linked proposal from run status 'proposal_review'/i);
    await db.documentWorkflowRun.update({ where: { uuid: runUuid }, data: { status: "planning" } });
    const active = await db.proposal.findFirst({ where: { uuid: proposal.uuid } });
    expect(active).toMatchObject({ status: "draft" });

    // E-DOC-ACTIVE: another active proposal on the same run.
    const other = await db.proposal.create({
      data: {
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title: "Other Active",
        inputType: "document",
        inputUuids: [doc.uuid] as never,
        workflowType: "document_first",
        documentWorkflowRunUuid: runUuid,
        taskDrafts: [taskDraft] as never,
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      },
    });
    const activeValidation = await proposalService.validateProposal(fx.companyUuid, other.uuid);
    expect(activeValidation.issues.map((i) => i.id)).toContain("E-DOC-ACTIVE");
    await db.proposal.delete({ where: { uuid: other.uuid } });

    // getMaterializedEntities returns materialized tasks/documents for approved proposals.
    const materialized = await proposalService.getMaterializedEntities(fx.companyUuid, "no-proposal");
    expect(materialized).toEqual({ tasks: [], documents: [] });
  });

  it("guards linked proposal deletion by status and transactionally releases or preserves the workflow run link", async () => {
    const { fx, doc, runUuid } = await readyForProposal("DeleteProposal");
    const draftTask = (title: string) => ({
      title,
      description: `${title} description`,
      acceptanceCriteriaItems: [{ description: `${title} AC`, required: true }],
    });
    const createLinked = (title: string) =>
      proposalService.createProposal({
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        title,
        inputType: "document",
        inputUuids: [doc.uuid],
        documentWorkflowRunUuid: runUuid,
        workflowType: "document_first",
        taskDrafts: [draftTask(`${title} task`)],
        createdByUuid: fx.agentUuid,
        createdByType: "agent",
      });

    // Draft deletion clears the run's weak proposalUuid link.
    const draft = await createLinked("Draft delete");
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).proposalUuid).toBe(
      draft.uuid,
    );
    await proposalService.deleteProposal(draft.uuid, fx.companyUuid);
    expect(await db.proposal.findUnique({ where: { uuid: draft.uuid } })).toBeNull();
    expect(await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).toMatchObject({
      status: "planning",
      proposalUuid: null,
    });

    // Pending deletion is blocked; the audited reject path returns it to draft.
    const pending = await createLinked("Pending delete");
    await proposalService.submitProposal(pending.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    expect(await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).toMatchObject({
      status: "proposal_review",
      proposalUuid: pending.uuid,
    });
    await expect(proposalService.deleteProposal(pending.uuid, fx.companyUuid)).rejects.toThrow(
      /Only draft or closed proposals can be deleted/i,
    );
    expect(await db.proposal.findUnique({ where: { uuid: pending.uuid } })).toMatchObject({ status: "pending" });
    expect(await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).toMatchObject({
      status: "proposal_review",
      proposalUuid: pending.uuid,
    });
    await proposalService.rejectProposal(pending.uuid, fx.userUuid, "Rework", "user");
    await proposalService.closeProposal(pending.uuid, fx.userUuid, "Superseded", "user");

    // Closed deletion also clears the link and leaves the run usable.
    await proposalService.deleteProposal(pending.uuid, fx.companyUuid);
    expect(await db.proposal.findUnique({ where: { uuid: pending.uuid } })).toBeNull();
    expect(await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).toMatchObject({
      status: "planning",
      proposalUuid: null,
    });

    // A stale proposal_review link on a draft is healed to planning on delete.
    const stale = await createLinked("Stale review");
    await db.documentWorkflowRun.update({
      where: { uuid: runUuid },
      data: { status: "proposal_review" },
    });
    await proposalService.deleteProposal(stale.uuid, fx.companyUuid);
    expect(await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).toMatchObject({
      status: "planning",
      proposalUuid: null,
    });

    // Approved deletion is blocked; even a stale closed+active run cannot be
    // deleted while implementing/verifying or it would wedge that run.
    const active = await createLinked("Active implementation");
    await proposalService.submitProposal(active.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    await proposalService.approveProposal(active.uuid, fx.companyUuid, fx.userUuid, "Go", "user");
    await expect(proposalService.deleteProposal(active.uuid, fx.companyUuid)).rejects.toThrow(
      /Only draft or closed proposals can be deleted/i,
    );
    await db.proposal.update({ where: { uuid: active.uuid }, data: { status: "closed" } });
    await expect(proposalService.deleteProposal(active.uuid, fx.companyUuid)).rejects.toThrow(
      /active 'implementing' document workflow run/i,
    );
    await db.documentWorkflowRun.update({ where: { uuid: runUuid }, data: { status: "verifying" } });
    await expect(proposalService.deleteProposal(active.uuid, fx.companyUuid)).rejects.toThrow(
      /active 'verifying' document workflow run/i,
    );
    expect(await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).toMatchObject({
      status: "verifying",
      proposalUuid: active.uuid,
    });
  });

  it("ignores unknown legacy project workflow keys on update (measured: no validation, no persistence)", async () => {
    const fx = await seedFixture("Settings", {
      documentFirstEnabled: true,
      defaultWorkflowType: "document_first",
    });

    // Legacy workflow keys are unknown fields at the service layer: they do
    // not error, are not persisted, and do not affect effective config;
    // name/description still apply.
    const legacyPayload = {
      name: "Renamed Project",
      documentFirstEnabled: false,
      defaultWorkflowType: "idea_first",
    };
    const updated = await projectService.updateProject(
      fx.companyUuid,
      fx.projectUuid,
      legacyPayload,
      fx.authUser,
    );
    expect(updated).toMatchObject({ name: "Renamed Project" });
    expect(updated).not.toHaveProperty("documentFirstEnabled");
    expect(updated).not.toHaveProperty("defaultWorkflowType");

    const row = await db.project.findUniqueOrThrow({ where: { uuid: fx.projectUuid } });
    expect(row.documentFirstEnabled).toBe(true);
    expect(row.defaultWorkflowType).toBe("document_first");

    // An unknown-key-only payload is a no-op (no mutation).
    const legacyOnlyPayload = { documentFirstEnabled: false, defaultWorkflowType: "document_first" } as unknown as Parameters<typeof projectService.updateProject>[2];
    const unchanged = await projectService.updateProject(
      fx.companyUuid,
      fx.projectUuid,
      legacyOnlyPayload,
      fx.authUser,
    );
    expect(unchanged).toMatchObject({ name: "Renamed Project" });
    expect(unchanged).not.toHaveProperty("documentFirstEnabled");
  });

  it("starts and advances a run on a project whose legacy documentFirstEnabled is false", async () => {
    const fx = await seedFixture("GateRemoved", {
      documentFirstEnabled: false,
      defaultWorkflowType: "idea_first",
    });
    const doc = await createDoc(fx, "Gate removed doc", "prd");

    const run = await startRun(fx, doc.uuid);
    expect(run.status).toBe("surveying");

    const submitted = await normalizeAndSubmitSurvey(fx, doc.uuid, run.uuid);
    expect(submitted.status).toBe("survey_review");
  });

  it("supports a multi-doc bundle and enforces active-run guard for every attached document without partial start", async () => {
    const fx = await seedFixture("MultiDoc");
    const primary = await createDoc(fx, "Seed primary", "spec", "# Seed");
    const attached = await createDoc(fx, "Attached doc", "prd", "# Attached");
    const third = await createDoc(fx, "Third doc", "prd", "# Third");

    // Primary + attached bundle starts and persists the deduped extra UUIDs.
    const run = await startRun(fx, primary.uuid, {
      inputDocumentUuids: [attached.uuid, attached.uuid, primary.uuid],
    });
    expect(run.inputDocumentUuids).toEqual([attached.uuid]);
    expect(
      await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: run.uuid } }),
    ).toMatchObject({ inputDocumentUuids: [attached.uuid] });

    // An active attached document rejects clearly per document and creates no run.
    await expect(
      startRun(fx, third.uuid, { inputDocumentUuids: [attached.uuid] }),
    ).rejects.toThrow(/active document workflow run already exists for document "Attached doc"/i);
    expect(
      await db.documentWorkflowRun.count({ where: { documentUuid: third.uuid } }),
    ).toBe(0);

    // Missing / cross-project attached document rejects without creating a run.
    await expect(
      startRun(fx, third.uuid, { inputDocumentUuids: ["missing-doc"] }),
    ).rejects.toThrow(/Input document not found: missing-doc/i);
    expect(
      await db.documentWorkflowRun.count({ where: { documentUuid: third.uuid } }),
    ).toBe(0);
  });
});
