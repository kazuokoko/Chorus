// End-to-end document-first integration checkpoint.
//
// Drives the REAL chain over an isolated in-memory PostgreSQL (PGlite) database:
//   REST route / service -> DB transaction + Activity
//   -> notification-listener.handleActivity (real)
//   -> notification.service.createBatch (real)
//   -> notification-turn.createTurnAndResolveTarget (real)
//   -> DaemonSession + DaemonSessionTurn (real)
//   -> resource-graph.service + REST read routes (real)
//
// Why re-feed captured activity events into handleActivity: the production
// EventBus listener is fire-and-forget, so replaying the exact emitted payload
// deterministically awaits the same real listener + notification chokepoint.
// Only external side effects are mocked: EventBus transport, deliverTurnPing
// control ping, auth context extraction (so REST routes can be called directly),
// and logger output.

import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PrismaClient } from "../../generated/prisma/client";
import type { AuthContext, AgentAuthContext } from "@/types/auth";

const mocks = vi.hoisted(() => {
  const activities: Array<Record<string, unknown>> = [];
  const auth: { current: AuthContext | null } = { current: null };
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
    activities,
    auth,
    deliverTurnPing: vi.fn(),
    logger,
  };
});

vi.mock("@/generated/prisma/client", async () => import("../../generated/prisma/client"));
vi.mock("@/lib/prisma", () => ({ get prisma() { return mocks.db; } }));
vi.mock("@/lib/event-bus", () => ({
  eventBus: {
    emit: vi.fn((name: string, payload: Record<string, unknown>) => {
      if (name === "activity") mocks.activities.push(payload);
    }),
    emitChange: vi.fn(),
    emitProjectAccessChanged: vi.fn(),
    emitPresence: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
  controlEventName: (connectionUuid: string) => `control:${connectionUuid}`,
}));
vi.mock("@/services/daemon-instruction.service", () => ({
  deliverTurnPing: mocks.deliverTurnPing,
}));
vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getAuthContext: vi.fn(async () => (mocks.auth.current ? { ...mocks.auth.current } : null)),
  };
});
vi.mock("@/services/orchestrator.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/orchestrator.service")>()),
  resolveResourceOrchestrator: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/logger", () => ({
  default: mocks.logger,
  createRequestLogger: () => mocks.logger,
}));

import { handleActivity } from "@/services/notification-listener";
import * as documentService from "@/services/document.service";
import * as documentWorkflow from "@/services/document-workflow.service";
import * as proposalService from "@/services/proposal.service";
import * as taskService from "@/services/task.service";
import { getProjectResourceGraph } from "@/services/resource-graph.service";
import { loadDocumentWorkflowPanelData } from "@/app/(dashboard)/projects/[uuid]/documents/document-workflow-view";

import { POST as importDocumentRoute } from "@/app/api/projects/[uuid]/documents/import/route";
import { POST as startRunRoute } from "@/app/api/projects/[uuid]/documents/[documentUuid]/workflow-runs/route";
import { GET as currentRunRoute } from "@/app/api/projects/[uuid]/documents/[documentUuid]/workflow-runs/current/route";
import { GET as getRunRoute } from "@/app/api/document-workflow-runs/[runUuid]/route";
import { GET as getElaborationRoute } from "@/app/api/document-workflow-runs/[runUuid]/elaboration/route";
import { POST as answerElaborationRoute } from "@/app/api/document-workflow-runs/[runUuid]/elaboration/answers/route";
import { POST as approveSurveyRoute } from "@/app/api/document-workflow-runs/[runUuid]/survey/approve/route";
import { POST as requestChangesRoute } from "@/app/api/document-workflow-runs/[runUuid]/survey/request-changes/route";
import { POST as cancelRunRoute } from "@/app/api/document-workflow-runs/[runUuid]/cancel/route";
import { GET as getProposalRoute } from "@/app/api/proposals/[uuid]/route";
import { POST as approveProposalRoute } from "@/app/api/proposals/[uuid]/approve/route";
import { POST as rejectProposalRoute } from "@/app/api/proposals/[uuid]/reject/route";
import { POST as closeProposalRoute } from "@/app/api/proposals/[uuid]/close/route";
import { POST as revokeProposalRoute } from "@/app/api/proposals/[uuid]/revoke/route";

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
  instanceUuid: string | null;
  connectionUuid: string | null;
  host: string;
  cwd: string;
  userAuth: AuthContext;
  agentAuth: AgentAuthContext;
};

let database: PGlite;
let server: PGLiteSocketServer;
let directory: string;
let pool: pg.Pool;
let db: PrismaClient;
let activityCursor = 0;

function routeContext<T extends Record<string, string>>(params: T) {
  return { params: Promise.resolve(params) };
}

function jsonRequest(url: string, body?: unknown) {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function getRequest(url: string) {
  return new NextRequest(url, { method: "GET" });
}

async function readJson(response: Response) {
  return (await response.json()) as {
    success: boolean;
    data?: Record<string, unknown>;
    error?: { code?: string; message?: string } | string;
  };
}

async function flushActivities() {
  while (activityCursor < mocks.activities.length) {
    const event = mocks.activities[activityCursor++];
    await handleActivity(event as never);
  }
}

async function seedFixture(
  label: string,
  options: { online?: boolean; responseText?: string } = {},
): Promise<Fixture> {
  const suffix = randomUUID().slice(0, 8);
  const online = options.online ?? true;
  const host = "host-e2e";
  const cwd = `/work/${label.toLowerCase()}-${suffix}`;
  const company = await db.company.create({ data: { name: `${label} Co ${suffix}` } });
  const user = await db.user.create({
    data: {
      companyUuid: company.uuid,
      oidcSub: `sub-${suffix}`,
      email: `${label.toLowerCase()}-${suffix}@example.com`,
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
      visibility: "public",
      documentFirstEnabled: true,
      defaultWorkflowType: "document_first",
    },
  });

  let instanceUuid: string | null = null;
  let connectionUuid: string | null = null;
  if (online) {
    const instance = await db.agentInstance.create({
      data: { companyUuid: company.uuid, agentUuid: agent.uuid, host, cwd },
    });
    const now = new Date();
    const connection = await db.daemonConnection.create({
      data: {
        companyUuid: company.uuid,
        agentUuid: agent.uuid,
        clientType: "claude_code",
        host,
        cwd,
        status: "online",
        connectedAt: now,
        lastSeenAt: now,
        agentInstanceUuid: instance.uuid,
      },
    });
    instanceUuid = instance.uuid;
    connectionUuid = connection.uuid;
  }

  const userAuth: AuthContext = {
    type: "user",
    companyUuid: company.uuid,
    actorUuid: user.uuid,
  };
  const agentAuth: AgentAuthContext = {
    type: "agent",
    companyUuid: company.uuid,
    actorUuid: agent.uuid,
    ownerUuid: user.uuid,
    roles: ["developer"],
    permissions: [...REQUIRED_ORCHESTRATOR_PERMISSIONS],
    agentName: `${label} Orchestrator`,
  };
  return {
    companyUuid: company.uuid,
    projectUuid: project.uuid,
    userUuid: user.uuid,
    agentUuid: agent.uuid,
    instanceUuid,
    connectionUuid,
    host,
    cwd,
    userAuth,
    agentAuth,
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

async function normalizeAndSubmitSurvey(
  fx: Fixture,
  documentUuid: string,
  runUuid: string,
  type: "tech_design" | "spec" = "tech_design",
) {
  await documentService.updateDocument(documentUuid, {
    type,
    content: `# Normalized ${type}\n\nDetailed approved requirements for ${runUuid}.`,
    incrementVersion: true,
    createdByType: "agent",
    createdByUuid: fx.agentUuid,
  });
  await documentWorkflow.recordDocumentSurvey({
    companyUuid: fx.companyUuid,
    runUuid,
    actorUuid: fx.agentUuid,
    findings: { contradictions: [] },
    surveyReport: `# Survey report\n\nNormalized ${type}.`,
  });
  return documentWorkflow.submitDocumentSurvey({
    companyUuid: fx.companyUuid,
    runUuid,
    actorUuid: fx.agentUuid,
  });
}

async function readyForProposal(fx: Fixture, label: string) {
  const doc = await createDoc(fx, `${label} design`, "prd");
  const run = await startRun(fx, doc.uuid);
  await flushActivities();
  await normalizeAndSubmitSurvey(fx, doc.uuid, run.uuid);
  await flushActivities();
  await documentWorkflow.approveDocumentSurvey({
    companyUuid: fx.companyUuid,
    runUuid: run.uuid,
    actorUuid: fx.userUuid,
    actorType: "user",
    note: "Approved",
  });
  await flushActivities();
  return { doc, runUuid: run.uuid };
}

function taskDrafts(label: string) {
  const firstUuid = randomUUID();
  const secondUuid = randomUUID();
  return [
    {
      uuid: firstUuid,
      title: `${label} implement core`,
      description: "Implement the normalized design slice.",
      kind: "implementation" as const,
      priority: "high",
      storyPoints: 3,
      acceptanceCriteriaItems: [
        { description: `${label} core behavior implemented`, required: true },
        { description: `${label} regression test added`, required: true },
      ],
    },
    {
      uuid: secondUuid,
      title: `${label} verify integration`,
      description: "Verify the implementation end to end.",
      kind: "verification" as const,
      priority: "medium",
      storyPoints: 2,
      dependsOnDraftUuids: [firstUuid],
      acceptanceCriteriaItems: [
        { description: `${label} integration checkpoint passes`, required: true },
      ],
    },
  ];
}

async function createLinkedProposal(
  fx: Fixture,
  docUuid: string,
  runUuid: string,
  label: string,
  extra: Record<string, unknown> = {},
) {
  return proposalService.createProposal({
    companyUuid: fx.companyUuid,
    projectUuid: fx.projectUuid,
    title: `${label} proposal`,
    description: "Implementation proposal bound to the normalized design snapshot.",
    inputType: "document",
    inputUuids: [docUuid],
    documentWorkflowRunUuid: runUuid,
    workflowType: "document_first",
    taskDrafts: taskDrafts(label),
    createdByUuid: fx.agentUuid,
    createdByType: "agent",
    ...extra,
  } as never);
}

async function sessionTurnsForCompany(companyUuid: string) {
  const sessions = await db.daemonSession.findMany({ where: { companyUuid } });
  const sessionUuids = sessions.map((s) => s.uuid);
  if (sessionUuids.length === 0) return [];
  return db.daemonSessionTurn.findMany({
    where: { sessionUuid: { in: sessionUuids } },
    orderBy: { createdAt: "asc" },
  });
}

async function notificationsFor(
  companyUuid: string,
  recipientType: "user" | "agent",
  recipientUuid: string,
) {
  return db.notification.findMany({
    where: { companyUuid, recipientType, recipientUuid },
    orderBy: { createdAt: "asc" },
  });
}

beforeAll(async () => {
  database = new PGlite();
  const migrations = (await readdir("prisma/migrations"))
    .filter((name) => /^\d/.test(name))
    .sort();
  for (const migration of migrations) {
    await database.exec(await readFile(join("prisma/migrations", migration, "migration.sql"), "utf8"));
  }
  directory = await mkdtemp(join(tmpdir(), "chorus-dwf-checkpoint-"));
  server = new PGLiteSocketServer({
    db: database,
    path: join(directory, ".s.PGSQL.5432"),
    maxConnections: 8,
  });
  await server.start();
  pool = new pg.Pool({ host: directory, port: 5432, database: "postgres", user: "postgres", max: 8 });
  db = new PrismaClient({ adapter: new PrismaPg(pool) });
  mocks.db = db;
}, 60_000);

afterAll(async () => {
  await db?.$disconnect();
  await pool?.end();
  await server?.stop();
  await database?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

beforeEach(() => {
  mocks.activities.length = 0;
  activityCursor = 0;
  mocks.auth.current = null;
  mocks.deliverTurnPing.mockClear();
  mocks.logger.error.mockClear();
});

// ===== AC-1 (plus AC-5 traceability): external document journey =====

describe("external document-first journey end-to-end (AC-1, AC-5)", () => {
  it("runs import .md -> document_and_code pinned instance -> finding/conflict elaboration -> human answer auto-resume wake -> normalized tech_design -> survey gates -> document-input proposal -> approval -> tasks/deps/AC -> exactly one implementation wake", async () => {
    const fx = await seedFixture("External", { online: true });
    mocks.auth.current = fx.userAuth;

    // 1. Import external .md through the real REST route.
    const importResponse = await importDocumentRoute(
      jsonRequest(`http://localhost/api/projects/${fx.projectUuid}/documents/import`, {
        title: "External Payments Spec",
        type: "spec",
        content: "# External Payments Spec\n\nPayment retries need an idempotency key.\n",
        sourceType: "external_upload",
        sourceFileName: "../incoming/external-payments.md",
        sourceName: "External design review",
        sourceUrl: "https://example.test/payments-spec",
        importNote: "Imported for checkpoint",
      }),
      routeContext({ uuid: fx.projectUuid }),
    );
    expect(importResponse.status).toBe(200);
    const importedBody = await readJson(importResponse);
    expect(importedBody.success).toBe(true);
    const importedDoc = importedBody.data as { uuid: string; version: number; sourceType: string; sourceMetadata: Record<string, unknown> };
    expect(importedDoc.sourceType).toBe("external_upload");
    expect(importedDoc.sourceMetadata).toMatchObject({
      originalFileName: "external-payments.md",
      name: "External design review",
      url: "https://example.test/payments-spec",
      importNote: "Imported for checkpoint",
      importedBy: fx.userUuid,
    });
    const importSnapshots = await db.documentVersion.findMany({ where: { documentUuid: importedDoc.uuid } });
    expect(importSnapshots).toHaveLength(1);
    expect(importSnapshots[0]).toMatchObject({ snapshotReason: "import", documentType: "spec", version: 1 });

    // 2. Start a document_and_code run pinned to the online agent_instance via REST.
    const startResponse = await startRunRoute(
      jsonRequest(`http://localhost/api/projects/${fx.projectUuid}/documents/${importedDoc.uuid}/workflow-runs`, {
        surveyScope: "document_and_code",
        assigneeType: "agent_instance",
        assigneeUuid: fx.instanceUuid,
        repoScanConfig: { include: ["src"], depth: 2 },
      }),
      routeContext({ uuid: fx.projectUuid, documentUuid: importedDoc.uuid }),
    );
    expect(startResponse.status).toBe(200);
    const startedBody = await readJson(startResponse);
    expect(startedBody.success).toBe(true);
    const run = startedBody.data as { uuid: string; status: string; cwdSource: string; cwdHost: string; runtimeCwd: string; inputDocumentVersionUuid: string };
    expect(run).toMatchObject({
      status: "surveying",
      workflowType: "document_first",
      surveyScope: "document_and_code",
      assigneeType: "agent_instance",
      assigneeUuid: fx.instanceUuid,
      cwdSource: "registered_instance",
      cwdHost: fx.host,
      runtimeCwd: fx.cwd,
    });
    await flushActivities();

    let turns = await sessionTurnsForCompany(fx.companyUuid);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      trigger: "document_workflow",
      status: "pending",
      wakeTargetConnectionUuid: fx.connectionUuid,
    });
    expect(mocks.deliverTurnPing).toHaveBeenCalledTimes(1);
    const docSession = await db.daemonSession.findFirstOrThrow({
      where: { companyUuid: fx.companyUuid, sessionId: `document:${importedDoc.uuid}` },
    });
    expect(docSession).toMatchObject({
      directIdeaUuid: null,
      originConnectionUuid: fx.connectionUuid,
    });
    const surveyNotif = await notificationsFor(fx.companyUuid, "agent", fx.agentUuid);
    expect(surveyNotif).toHaveLength(1);
    expect(surveyNotif[0]).toMatchObject({
      action: "document_workflow_survey_requested",
      entityType: "document_workflow_run",
      entityUuid: run.uuid,
    });
    expect(turns[0].wakeNotificationUuid).toBe(surveyNotif[0].uuid);

    // 3. Agent records findings + repo attestation and opens conflict elaboration.
    const findingsWithConflict = {
      scopeUnderstood: "Payment retry document",
      contradictions: ["Retry window conflicts with idempotency TTL"],
      repoScanAttestation: { commit: "abc123", branch: "main", manifestHash: "hash-e2e" },
    };
    await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      findings: findingsWithConflict,
      surveyReport: "# Draft survey\n\nOne conflict needs human input.",
      repoSnapshot: { host: fx.host, cwd: fx.cwd, commit: "abc123", branch: "main", scannedAt: new Date().toISOString() },
    });
    const round = await documentWorkflow.startDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      actorType: "agent",
      depth: "standard",
      questions: [
        {
          id: "q1",
          text: "Which retry window wins?",
          category: "technical_context",
          options: [
            { id: "a", label: "Idempotency TTL wins" },
            { id: "b", label: "Retry window wins" },
          ],
          required: true,
        },
      ] as never,
    });
    await flushActivities();

    // Human-only elaboration-requested notification; no extra agent turn.
    const humanNotifs = await notificationsFor(fx.companyUuid, "user", fx.userUuid);
    expect(humanNotifs.at(-1)).toMatchObject({
      action: "document_workflow_elaboration_requested",
      entityUuid: run.uuid,
    });
    expect(await sessionTurnsForCompany(fx.companyUuid)).toHaveLength(1);

    // 4. Human answers via REST -> auto-resume to surveying + agent wake.
    const answerResponse = await answerElaborationRoute(
      jsonRequest(`http://localhost/api/document-workflow-runs/${run.uuid}/elaboration/answers`, {
        roundUuid: round.uuid,
        answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }],
      }),
      routeContext({ runUuid: run.uuid }),
    );
    expect(answerResponse.status).toBe(200);
    const answerBody = await readJson(answerResponse);
    expect(answerBody.data).toMatchObject({ runStatus: "surveying", status: "answered" });
    await flushActivities();
    turns = await sessionTurnsForCompany(fx.companyUuid);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toMatchObject({ trigger: "document_workflow", seq: 2 });
    const agentNotifsAfterAnswer = await notificationsFor(fx.companyUuid, "agent", fx.agentUuid);
    expect(agentNotifsAfterAnswer.map((n) => n.action)).toEqual([
      "document_workflow_survey_requested",
      "document_workflow_elaboration_answered",
    ]);
    expect(turns[1].wakeNotificationUuid).toBe(agentNotifsAfterAnswer[1].uuid);
    const elaborationViewResponse = await getElaborationRoute(
      getRequest(`http://localhost/api/document-workflow-runs/${run.uuid}/elaboration`),
      routeContext({ runUuid: run.uuid }),
    );
    const elaborationData = (await readJson(elaborationViewResponse)).data as {
      summary: { pendingRound: number | null; answeredQuestions: number; totalQuestions: number };
    };
    expect(elaborationData.summary).toMatchObject({ pendingRound: null, answeredQuestions: 1, totalQuestions: 1 });

    // 5. Normalize to tech_design (type update snapshot) + submit survey.
    const submitted = await normalizeAndSubmitSurvey(fx, importedDoc.uuid, run.uuid, "tech_design");
    expect(submitted.status).toBe("survey_review");
    expect(submitted.normalizedDocumentVersion).toBe(2);
    expect(submitted.inputSnapshot).toMatchObject({ snapshotReason: "survey_input", version: 1 });
    expect(submitted.normalizedSnapshot).toMatchObject({
      snapshotReason: "normalized_output",
      documentType: "tech_design",
      version: 2,
    });
    expect(await db.documentVersion.count({
      where: { documentUuid: importedDoc.uuid, snapshotReason: "normalized_output" },
    })).toBe(1);
    await flushActivities();
    // Survey submitted is human-only: no 3rd agent wake yet.
    expect(await sessionTurnsForCompany(fx.companyUuid)).toHaveLength(2);
    expect((await notificationsFor(fx.companyUuid, "user", fx.userUuid)).at(-1)).toMatchObject({
      action: "document_workflow_survey_submitted",
    });

    // 6. Human approves survey via REST -> planning + agent wake.
    const approveSurveyResponse = await approveSurveyRoute(
      jsonRequest(`http://localhost/api/document-workflow-runs/${run.uuid}/survey/approve`, {
        reviewNote: "Approved normalized tech design",
      }),
      routeContext({ runUuid: run.uuid }),
    );
    expect(approveSurveyResponse.status).toBe(200);
    const approvedSurvey = (await readJson(approveSurveyResponse)).data as { status: string; surveyReviewNote: string };
    expect(approvedSurvey).toMatchObject({ status: "planning", surveyReviewNote: "Approved normalized tech design" });
    await flushActivities();
    turns = await sessionTurnsForCompany(fx.companyUuid);
    expect(turns).toHaveLength(3);
    const agentNotifsAfterApprove = await notificationsFor(fx.companyUuid, "agent", fx.agentUuid);
    expect(agentNotifsAfterApprove.at(-1)?.action).toBe("document_workflow_survey_approved");

    // 7. Document-input proposal with dependency + AC; validate + submit.
    const drafts = taskDrafts("Payments");
    const proposal = await proposalService.createProposal({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      title: "Payments implementation plan",
      description: "Plan derived from the approved normalized tech design snapshot.",
      inputType: "document",
      inputUuids: [importedDoc.uuid],
      documentWorkflowRunUuid: run.uuid,
      workflowType: "document_first",
      documentDrafts: [],
      taskDrafts: drafts,
      createdByUuid: fx.agentUuid,
      createdByType: "agent",
    } as never);
    expect(proposal).toMatchObject({
      workflowType: "document_first",
      documentWorkflowRunUuid: run.uuid,
      inputType: "document",
      status: "draft",
    });
    const validation = await proposalService.validateProposal(fx.companyUuid, proposal.uuid);
    expect(validation.valid).toBe(true);
    expect(validation.issues.filter((i) => i.level === "error")).toEqual([]);
    const submittedProposal = await proposalService.submitProposal(proposal.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    expect(submittedProposal.status).toBe("pending");
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: run.uuid } })).status).toBe(
      "proposal_review",
    );
    await flushActivities();
    expect(await sessionTurnsForCompany(fx.companyUuid)).toHaveLength(3); // proposal submitted is human-only

    // 8. Approve proposal via REST (emits run implementation wake + generic approved activity).
    const approveProposalResponse = await approveProposalRoute(
      jsonRequest(`http://localhost/api/proposals/${proposal.uuid}/approve`, { reviewNote: "Ship it" }),
      routeContext({ uuid: proposal.uuid }),
    );
    expect(approveProposalResponse.status).toBe(200);
    const approveProposalBody = await readJson(approveProposalResponse);
    expect(approveProposalBody.success).toBe(true);
    const approvalData = approveProposalBody.data as {
      status: string;
      materializedTasks: Array<{ uuid: string; title: string; draftUuid: string }>;
    };
    expect(approvalData.status).toBe("approved");
    expect(approvalData.materializedTasks).toHaveLength(2);
    await flushActivities();

    // Exactly one implementation wake, no duplicate generic proposal_approved wake.
    const agentNotifsAfterApproval = await notificationsFor(fx.companyUuid, "agent", fx.agentUuid);
    expect(agentNotifsAfterApproval.map((n) => n.action)).toEqual([
      "document_workflow_survey_requested",
      "document_workflow_elaboration_answered",
      "document_workflow_survey_approved",
      "document_workflow_implementation_started",
    ]);
    expect(agentNotifsAfterApproval.filter((n) => n.action === "proposal_approved")).toHaveLength(0);
    turns = await sessionTurnsForCompany(fx.companyUuid);
    expect(turns).toHaveLength(4);
    expect(turns[3]).toMatchObject({ trigger: "document_workflow", seq: 4 });
    expect(mocks.deliverTurnPing).toHaveBeenCalledTimes(4);

    // Tasks materialized with dependency + acceptance criteria.
    const tasks = await db.task.findMany({
      where: { proposalUuid: proposal.uuid },
      orderBy: { title: "asc" },
      include: { acceptanceCriteriaItems: true, dependsOn: true },
    });
    expect(tasks).toHaveLength(2);
    const rootTask = tasks.find((t) => t.title.includes("implement core"))!;
    const dependentTask = tasks.find((t) => t.title.includes("verify integration"))!;
    expect(rootTask.acceptanceCriteriaItems).toHaveLength(2);
    expect(dependentTask.acceptanceCriteriaItems).toHaveLength(1);
    expect(dependentTask.dependsOn.map((d) => d.dependsOnUuid)).toEqual([rootTask.uuid]);
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: run.uuid } }))).toMatchObject({
      status: "implementing",
      proposalUuid: proposal.uuid,
    });

    // No synthetic Idea row.
    expect(await db.idea.count({ where: { companyUuid: fx.companyUuid } })).toBe(0);

    // API trace: Document -> run -> Proposal -> Tasks.
    const runResponse = await getRunRoute(
      getRequest(`http://localhost/api/document-workflow-runs/${run.uuid}`),
      routeContext({ runUuid: run.uuid }),
    );
    expect(runResponse.status).toBe(200);
    const runBody = (await readJson(runResponse)).data as Record<string, unknown>;
    expect(runBody).toMatchObject({
      uuid: run.uuid,
      documentUuid: importedDoc.uuid,
      proposalUuid: proposal.uuid,
      workflowType: "document_first",
      status: "implementing",
    });
    expect((runBody.inputSnapshot as { uuid: string }).uuid).toBe(run.inputDocumentVersionUuid);
    expect((runBody.normalizedSnapshot as { documentType: string }).documentType).toBe("tech_design");
    const currentRunResponse = await currentRunRoute(
      getRequest(`http://localhost/api/projects/${fx.projectUuid}/documents/${importedDoc.uuid}/workflow-runs/current`),
      routeContext({ uuid: fx.projectUuid, documentUuid: importedDoc.uuid }),
    );
    expect(currentRunResponse.status).toBe(200);
    expect((await readJson(currentRunResponse)).data?.uuid).toBe(run.uuid);
    const proposalResponse = await getProposalRoute(
      getRequest(`http://localhost/api/proposals/${proposal.uuid}`),
      routeContext({ uuid: proposal.uuid }),
    );
    expect(proposalResponse.status).toBe(200);
    const proposalBody = (await readJson(proposalResponse)).data as Record<string, unknown>;
    expect(proposalBody).toMatchObject({
      uuid: proposal.uuid,
      inputType: "document",
      workflowType: "document_first",
      documentWorkflowRunUuid: run.uuid,
      status: "approved",
    });
    expect(proposalBody.inputUuids).toEqual([importedDoc.uuid]);

    // Resource graph: compact Document -> Proposal edge, no run node, no Idea.
    const graph = await getProjectResourceGraph(fx.companyUuid, fx.projectUuid);
    expect(graph.nodes.some((n) => n.type === "idea")).toBe(false);
    expect(graph.nodes.some((n) => (n.type as string) === "document_workflow_run")).toBe(false);
    expect(graph.edges).toContainEqual({ from: importedDoc.uuid, to: proposal.uuid, kind: "derive" });
    expect(graph.edges).toContainEqual({ from: proposal.uuid, to: rootTask.uuid, kind: "derive" });
    expect(graph.edges).toContainEqual({ from: rootTask.uuid, to: dependentTask.uuid, kind: "depends" });

    // Proposal approval must not duplicate the normalized input document.
    const projectDocs = await db.document.findMany({ where: { companyUuid: fx.companyUuid, projectUuid: fx.projectUuid } });
    expect(projectDocs).toHaveLength(1);
    expect(projectDocs[0].uuid).toBe(importedDoc.uuid);
    expect(await db.document.count({ where: { proposalUuid: proposal.uuid } })).toBe(0);

    // An in-place edit at the same version (e.g. REST PATCH without
    // incrementVersion) still diverges via contentHash comparison.
    await documentService.updateDocument(importedDoc.uuid, {
      content: "# Same-version post-gate edit",
      createdByType: "user",
      createdByUuid: fx.userUuid,
    });
    const sameVersionEditRun = (await readJson(
      await getRunRoute(
        getRequest(`http://localhost/api/document-workflow-runs/${run.uuid}`),
        routeContext({ runUuid: run.uuid }),
      ),
    )).data as {
      currentDocument: { version: number; divergedFromNormalized: boolean; contentHash: string };
    };
    expect(sameVersionEditRun.currentDocument).toMatchObject({
      version: 2,
      divergedFromNormalized: true,
    });

    // Agent binding: post-gate edits diverge, but the approved plan still binds to normalized snapshot v2.
    await documentService.updateDocument(importedDoc.uuid, {
      content: "# Post-gate edit that must not rewrite the approved plan",
      incrementVersion: true,
      createdByType: "user",
      createdByUuid: fx.userUuid,
    });
    const afterEditResponse = await getRunRoute(
      getRequest(`http://localhost/api/document-workflow-runs/${run.uuid}`),
      routeContext({ runUuid: run.uuid }),
    );
    const afterEditRun = (await readJson(afterEditResponse)).data as {
      normalizedSnapshot: { version: number; content: string };
      currentDocument: { version: number; divergedFromNormalized: boolean };
    };
    expect(afterEditRun.normalizedSnapshot).toMatchObject({
      version: 2,
      documentType: "tech_design",
    });
    expect(afterEditRun.normalizedSnapshot.content).toContain("Normalized tech_design");
    expect(afterEditRun.currentDocument).toMatchObject({ version: 3, divergedFromNormalized: true });
  });
});

// ===== AC-2: internal existing Document, document_only, no-code-scan, offline =====

describe("internal document_only run with offline orchestrator (AC-2)", () => {
  it("uses an existing internal Document, records explicit no-code-scan attestation, reaches survey_review without elaboration, and queues notify-only while offline", async () => {
    const fx = await seedFixture("InternalOffline", { online: false });
    const doc = await createDoc(fx, "Internal Billing Design", "spec", "# Internal billing design\n\nExisting internal content.");
    expect(doc.sourceType).toBe("internal");

    const started = await documentWorkflow.startDocumentWorkflow({
      companyUuid: fx.companyUuid,
      projectUuid: fx.projectUuid,
      documentUuid: doc.uuid,
      surveyScope: "document_only",
      assigneeType: "agent",
      assigneeUuid: fx.agentUuid,
      auth: fx.userAuth,
      actorUserUuid: fx.userUuid,
      createdByType: "user",
      createdByUuid: fx.userUuid,
    });
    expect(started.status).toBe("surveying");
    expect(started.surveyScope).toBe("document_only");
    expect(started.repoScanConfig).toBeNull();
    await flushActivities();

    // Offline policy: notification exists as plain record, no turn/session, no ping.
    const agentNotifs = await notificationsFor(fx.companyUuid, "agent", fx.agentUuid);
    expect(agentNotifs).toHaveLength(1);
    expect(agentNotifs[0].action).toBe("document_workflow_survey_requested");
    expect((await sessionTurnsForCompany(fx.companyUuid)).length).toBe(0);
    expect(mocks.deliverTurnPing).not.toHaveBeenCalled();

    const assigneeView = await documentWorkflow.resolveDocumentWorkflowAssigneeView(fx.companyUuid, started);
    expect(assigneeView).toMatchObject({
      assigneeType: "agent",
      online: false,
      agentUuid: fx.agentUuid,
    });

    // Explicit no-code-scan attestation recorded by agent (no repoSnapshot scan).
    const noCodeScanAttestation = {
      requested: false,
      scanPerformed: false,
      reason: "surveyScope=document_only — code scan not requested",
      attestedByAgentUuid: fx.agentUuid,
      attestedAt: new Date().toISOString(),
    };
    await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: started.uuid,
      actorUuid: fx.agentUuid,
      findings: {
        scopeUnderstood: "Internal billing design",
        contradictions: [],
        repoScanAttestation: noCodeScanAttestation,
      },
      surveyReport: "# Internal survey report\n\nDocument-only survey; no repository scan performed.",
    });
    // No conflict => no elaboration round opened; normalize + submit directly.
    const submitted = await documentWorkflow.submitDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: started.uuid,
      actorUuid: fx.agentUuid,
    });
    expect(submitted.status).toBe("survey_review");
    expect(submitted.normalizedSnapshot).toMatchObject({
      snapshotReason: "normalized_output",
      documentType: "spec",
    });
    expect((submitted.surveyFindings as Record<string, unknown>).repoScanAttestation).toEqual(
      noCodeScanAttestation,
    );
    expect(await db.elaborationRound.count({
      where: { companyUuid: fx.companyUuid, targetType: "document_workflow_run", targetUuid: started.uuid },
    })).toBe(0);
    expect((await sessionTurnsForCompany(fx.companyUuid)).length).toBe(0);

    // Panel payload from real services surfaces waiting/offline metadata.
    const panelData = await loadDocumentWorkflowPanelData({
      companyUuid: fx.companyUuid,
      run: submitted,
    });
    expect(panelData.assignee.online).toBe(false);
    expect(panelData.run).toMatchObject({ surveyScope: "document_only", status: "survey_review" });
    expect((panelData.run.surveyFindings as Record<string, unknown>).repoScanAttestation).toEqual(
      noCodeScanAttestation,
    );
  });
});

// ===== AC-3: negative paths =====

describe("negative paths and gate guards (AC-3)", () => {
  it("rejects document_and_code without online resolved host+cwd, assigneeType=user, and duplicate active runs", async () => {
    const fx = await seedFixture("PolicyNeg", { online: false });
    const doc = await createDoc(fx, "Policy Doc", "prd");
    const beforeActivities = mocks.activities.length;

    await expect(
      documentWorkflow.startDocumentWorkflow({
        companyUuid: fx.companyUuid,
        projectUuid: fx.projectUuid,
        documentUuid: doc.uuid,
        surveyScope: "document_and_code",
        assigneeType: "agent",
        assigneeUuid: fx.agentUuid,
        auth: fx.userAuth,
        actorUserUuid: fx.userUuid,
        createdByType: "user",
        createdByUuid: fx.userUuid,
      }),
    ).rejects.toThrow(/requires an online execution target/i);
    expect(await db.documentWorkflowRun.count({ where: { documentUuid: doc.uuid } })).toBe(0);
    expect(mocks.activities.length).toBe(beforeActivities);

    // assigneeType=user rejected by service AND REST route.
    await expect(
      startRun(fx, doc.uuid, { assigneeType: "user", assigneeUuid: fx.userUuid }),
    ).rejects.toThrow(/assigneeType=user is not supported/i);
    mocks.auth.current = fx.userAuth;
    const userAssigneeResponse = await startRunRoute(
      jsonRequest(`http://localhost/api/projects/${fx.projectUuid}/documents/${doc.uuid}/workflow-runs`, {
        surveyScope: "document_only",
        assigneeType: "user",
        assigneeUuid: fx.userUuid,
      }),
      routeContext({ uuid: fx.projectUuid, documentUuid: doc.uuid }),
    );
    expect(userAssigneeResponse.status).toBe(422);
    expect(await db.documentWorkflowRun.count({ where: { documentUuid: doc.uuid } })).toBe(0);

    // Duplicate active run rejected (service + route conflict).
    const first = await startRun(fx, doc.uuid, { surveyScope: "document_only" });
    await expect(startRun(fx, doc.uuid, { surveyScope: "document_only" })).rejects.toThrow(
      /active document workflow run already exists/i,
    );
    const duplicateResponse = await startRunRoute(
      jsonRequest(`http://localhost/api/projects/${fx.projectUuid}/documents/${doc.uuid}/workflow-runs`, {
        surveyScope: "document_only",
        assigneeType: "agent",
        assigneeUuid: fx.agentUuid,
      }),
      routeContext({ uuid: fx.projectUuid, documentUuid: doc.uuid }),
    );
    expect(duplicateResponse.status).toBe(409);
    expect(await db.documentWorkflowRun.count({ where: { documentUuid: doc.uuid } })).toBe(1);
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: first.uuid } })).status).toBe(
      "surveying",
    );
  });

  it("blocks survey submit while required elaboration is unanswered or normalized type is invalid; request-changes increments revisionCount and re-wakes", async () => {
    const fx = await seedFixture("GateNeg", { online: true });
    mocks.auth.current = fx.userAuth;
    const doc = await createDoc(fx, "Gate Doc", "prd");
    const run = await startRun(fx, doc.uuid);
    await flushActivities();

    await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      surveyReport: "Draft report",
    });
    // Invalid normalized type before any elaboration.
    await expect(
      documentWorkflow.submitDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
      }),
    ).rejects.toThrow(/tech_design or spec/i);
    expect(await db.documentVersion.count({
      where: { documentUuid: doc.uuid, snapshotReason: "normalized_output" },
    })).toBe(0);

    // Required elaboration pending blocks submit (both status guard and explicit round guard).
    const round = await documentWorkflow.startDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      actorType: "agent",
      depth: "minimal",
      questions: [
        {
          id: "q1",
          text: "Confirm scope?",
          category: "scope",
          options: [
            { id: "a", label: "Yes" },
            { id: "b", label: "No" },
          ],
          required: true,
        },
      ] as never,
    });
    await expect(
      documentWorkflow.submitDocumentSurvey({
        companyUuid: fx.companyUuid,
        runUuid: run.uuid,
        actorUuid: fx.agentUuid,
      }),
    ).rejects.toThrow(/Cannot submit survey from status 'clarifying'/i);
    await documentWorkflow.answerDocumentWorkflowElaboration({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      roundUuid: round.uuid,
      actorUuid: fx.userUuid,
      actorType: "user",
      answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }],
    });
    await flushActivities();

    await documentService.updateDocument(doc.uuid, {
      type: "spec",
      content: "# Normalized spec\n\nReady for review.",
      incrementVersion: true,
      createdByType: "agent",
      createdByUuid: fx.agentUuid,
    });
    await documentWorkflow.recordDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
      findings: { contradictions: [] },
      surveyReport: "Resolved report",
    });
    await documentWorkflow.submitDocumentSurvey({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
      actorUuid: fx.agentUuid,
    });
    await flushActivities();

    const turnsBefore = await sessionTurnsForCompany(fx.companyUuid);
    const changesResponse = await requestChangesRoute(
      jsonRequest(`http://localhost/api/document-workflow-runs/${run.uuid}/survey/request-changes`, {
        note: "Add rollback steps",
      }),
      routeContext({ runUuid: run.uuid }),
    );
    expect(changesResponse.status).toBe(200);
    const changesData = (await readJson(changesResponse)).data as { status: string; revisionCount: number };
    expect(changesData).toMatchObject({ status: "surveying", revisionCount: 1 });
    await flushActivities();
    const turnsAfter = await sessionTurnsForCompany(fx.companyUuid);
    expect(turnsAfter.length).toBe(turnsBefore.length + 1);
    expect(turnsAfter.at(-1)).toMatchObject({ trigger: "document_workflow" });
    expect((await notificationsFor(fx.companyUuid, "agent", fx.agentUuid)).at(-1)?.action).toBe(
      "document_workflow_changes_requested",
    );
  });

  it("closes a draft linked document-first proposal via REST, resets the run to planning, and records document_workflow_proposal_closed", async () => {
    const fx = await seedFixture("DraftClose", { online: true });
    mocks.auth.current = fx.userAuth;
    const { doc, runUuid } = await readyForProposal(fx, "DraftClose");
    const draft = await createLinkedProposal(fx, doc.uuid, runUuid, "DraftClose");
    expect(draft.status).toBe("draft");
    await flushActivities();

    const turnsBefore = (await sessionTurnsForCompany(fx.companyUuid)).length;
    const response = await closeProposalRoute(
      jsonRequest(`http://localhost/api/proposals/${draft.uuid}/close`, { reviewNote: "Superseded draft" }),
      routeContext({ uuid: draft.uuid }),
    );
    expect(response.status).toBe(200);
    expect((await db.proposal.findUniqueOrThrow({ where: { uuid: draft.uuid } })).status).toBe("closed");
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe("planning");
    await flushActivities();
    expect((await sessionTurnsForCompany(fx.companyUuid)).length).toBe(turnsBefore + 1);
    expect((await notificationsFor(fx.companyUuid, "agent", fx.agentUuid)).at(-1)?.action).toBe(
      "document_workflow_proposal_closed",
    );
  });

  it("rejects a second active proposal and returns the run to planning with the right revision wake on reject, close, and revoke", async () => {
    const fx = await seedFixture("ProposalNeg", { online: true });
    mocks.auth.current = fx.userAuth;
    const { doc, runUuid } = await readyForProposal(fx, "ProposalNeg");
    const proposal = await createLinkedProposal(fx, doc.uuid, runUuid, "ProposalNeg");

    // Second active proposal for same run is rejected.
    await expect(createLinkedProposal(fx, doc.uuid, runUuid, "Duplicate")).rejects.toThrow(
      /active proposal already exists/i,
    );
    await proposalService.submitProposal(proposal.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    await flushActivities();

    // Reject -> draft, run planning, rejected revision wake (and no generic proposal_rejected wake).
    const turnsBeforeReject = (await sessionTurnsForCompany(fx.companyUuid)).length;
    const rejectResponse = await rejectProposalRoute(
      jsonRequest(`http://localhost/api/proposals/${proposal.uuid}/reject`, { reviewNote: "Missing rollback plan" }),
      routeContext({ uuid: proposal.uuid }),
    );
    expect(rejectResponse.status).toBe(200);
    expect((await db.proposal.findUniqueOrThrow({ where: { uuid: proposal.uuid } })).status).toBe("draft");
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe("planning");
    await flushActivities();
    const turnsAfterReject = await sessionTurnsForCompany(fx.companyUuid);
    expect(turnsAfterReject.length).toBe(turnsBeforeReject + 1);
    expect((await notificationsFor(fx.companyUuid, "agent", fx.agentUuid)).at(-1)?.action).toBe(
      "document_workflow_proposal_rejected",
    );
    expect((await notificationsFor(fx.companyUuid, "agent", fx.agentUuid)).some((n) => n.action === "proposal_rejected")).toBe(false);

    // Re-submit then close -> run planning + closed revision wake.
    await proposalService.submitProposal(proposal.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    await flushActivities();
    const turnsBeforeClose = (await sessionTurnsForCompany(fx.companyUuid)).length;
    const closeResponse = await closeProposalRoute(
      jsonRequest(`http://localhost/api/proposals/${proposal.uuid}/close`, { reviewNote: "Superseded" }),
      routeContext({ uuid: proposal.uuid }),
    );
    expect(closeResponse.status).toBe(200);
    expect((await db.proposal.findUniqueOrThrow({ where: { uuid: proposal.uuid } })).status).toBe("closed");
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe("planning");
    await flushActivities();
    expect((await sessionTurnsForCompany(fx.companyUuid)).length).toBe(turnsBeforeClose + 1);
    expect((await notificationsFor(fx.companyUuid, "agent", fx.agentUuid)).at(-1)?.action).toBe(
      "document_workflow_proposal_closed",
    );

    // Replacement -> submit -> approve -> revoke returns to planning with revoked wake + tasks closed.
    const replacement = await createLinkedProposal(fx, doc.uuid, runUuid, "Replacement");
    await proposalService.submitProposal(replacement.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    await flushActivities();
    const approveResponse = await approveProposalRoute(
      jsonRequest(`http://localhost/api/proposals/${replacement.uuid}/approve`, { reviewNote: "Go" }),
      routeContext({ uuid: replacement.uuid }),
    );
    expect(approveResponse.status).toBe(200);
    await flushActivities();
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe(
      "implementing",
    );
    const turnsBeforeRevoke = (await sessionTurnsForCompany(fx.companyUuid)).length;
    const revokeResponse = await revokeProposalRoute(
      jsonRequest(`http://localhost/api/proposals/${replacement.uuid}/revoke`, { reviewNote: "Roll back" }),
      routeContext({ uuid: replacement.uuid }),
    );
    expect(revokeResponse.status).toBe(200);
    expect((await db.proposal.findUniqueOrThrow({ where: { uuid: replacement.uuid } })).status).toBe("draft");
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe("planning");
    await flushActivities();
    expect((await sessionTurnsForCompany(fx.companyUuid)).length).toBe(turnsBeforeRevoke + 1);
    expect((await notificationsFor(fx.companyUuid, "agent", fx.agentUuid)).at(-1)?.action).toBe(
      "document_workflow_proposal_revoked",
    );
    const replacementTasks = await db.task.findMany({ where: { proposalUuid: replacement.uuid } });
    expect(replacementTasks.every((t) => t.status === "closed")).toBe(true);
  });
});

// ===== AC-4: lifecycle/audit edge cases =====

describe("lifecycle and audit edge cases (AC-4)", () => {
  it("revoking an approved linked proposal closes materialized tasks, returns run to planning, and no rollup-to-done occurs", async () => {
    const fx = await seedFixture("RevokeAudit", { online: true });
    mocks.auth.current = fx.userAuth;
    const { doc, runUuid } = await readyForProposal(fx, "RevokeAudit");
    const proposal = await createLinkedProposal(fx, doc.uuid, runUuid, "RevokeAudit");
    await proposalService.submitProposal(proposal.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    await flushActivities();
    const approveResponse = await approveProposalRoute(
      jsonRequest(`http://localhost/api/proposals/${proposal.uuid}/approve`, { reviewNote: "Go" }),
      routeContext({ uuid: proposal.uuid }),
    );
    expect(approveResponse.status).toBe(200);
    await flushActivities();
    const tasksBefore = await db.task.findMany({ where: { proposalUuid: proposal.uuid } });
    expect(tasksBefore).toHaveLength(2);
    expect(tasksBefore.every((t) => t.status === "open")).toBe(true);

    const revokeResponse = await revokeProposalRoute(
      jsonRequest(`http://localhost/api/proposals/${proposal.uuid}/revoke`, { reviewNote: "Roll back plan" }),
      routeContext({ uuid: proposal.uuid }),
    );
    expect(revokeResponse.status).toBe(200);
    const revokeBody = (await readJson(revokeResponse)).data as {
      closedTasks: Array<{ uuid: string }>;
      deletedDocuments: Array<{ uuid: string }>;
    };
    expect(revokeBody.closedTasks).toHaveLength(2);
    expect(revokeBody.deletedDocuments).toHaveLength(0);
    const tasksAfter = await db.task.findMany({ where: { proposalUuid: proposal.uuid } });
    expect(tasksAfter.every((t) => t.status === "closed")).toBe(true);
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe("planning");
    await flushActivities();
    // Task rollup on closed tasks cannot mark the planning/draft-linked run done.
    await documentWorkflow.projectDocumentWorkflowTaskRollup(tasksAfter[0].uuid);
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe("planning");
    const activities = await db.activity.findMany({
      where: { companyUuid: fx.companyUuid, targetType: "document_workflow_run", targetUuid: runUuid },
    });
    expect(activities.filter((a) => a.action === "document_workflow_done")).toHaveLength(0);
  });

  it("manual cancel during implementation keeps materialized tasks open and task completion cannot resurrect the run", async () => {
    const fx = await seedFixture("CancelAudit", { online: true });
    mocks.auth.current = fx.userAuth;
    const { doc, runUuid } = await readyForProposal(fx, "CancelAudit");
    const proposal = await createLinkedProposal(fx, doc.uuid, runUuid, "CancelAudit");
    await proposalService.submitProposal(proposal.uuid, fx.companyUuid, {
      actorType: "agent",
      actorUuid: fx.agentUuid,
    });
    await flushActivities();
    await approveProposalRoute(
      jsonRequest(`http://localhost/api/proposals/${proposal.uuid}/approve`, { reviewNote: "Go" }),
      routeContext({ uuid: proposal.uuid }),
    );
    await flushActivities();
    const tasks = await db.task.findMany({ where: { proposalUuid: proposal.uuid } });
    expect(tasks).toHaveLength(2);

    // Without confirm=true -> 409 confirmation required; run/tasks unchanged.
    const noConfirmResponse = await cancelRunRoute(
      jsonRequest(`http://localhost/api/document-workflow-runs/${runUuid}/cancel`, { reason: "stop" }),
      routeContext({ runUuid }),
    );
    expect(noConfirmResponse.status).toBe(409);
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe(
      "implementing",
    );
    expect((await db.task.findMany({ where: { proposalUuid: proposal.uuid } })).every((t) => t.status === "open")).toBe(true);

    // Confirm cancel -> run cancelled, tasks remain open (not silently closed/deleted).
    const cancelResponse = await cancelRunRoute(
      jsonRequest(`http://localhost/api/document-workflow-runs/${runUuid}/cancel`, { reason: "stop", confirm: true }),
      routeContext({ runUuid }),
    );
    expect(cancelResponse.status).toBe(200);
    expect((await readJson(cancelResponse)).data).toMatchObject({ status: "cancelled", failureReason: "stop" });
    expect((await db.task.findMany({ where: { proposalUuid: proposal.uuid } })).every((t) => t.status === "open")).toBe(true);

    // Task completion afterwards cannot resurrect or complete the cancelled run.
    for (const task of tasks) {
      await taskService.updateTask(task.uuid, { status: "done" }, { actorType: "agent", actorUuid: fx.agentUuid });
    }
    expect((await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: runUuid } })).status).toBe("cancelled");
  });

  it("deleting a Document mid-run cancels the run while input and normalized snapshots remain readable", async () => {
    const fx = await seedFixture("DeleteAudit", { online: true });
    const doc = await createDoc(fx, "Delete Mid Run", "prd");
    const run = await startRun(fx, doc.uuid);
    await flushActivities();
    const submitted = await normalizeAndSubmitSurvey(fx, doc.uuid, run.uuid);
    await flushActivities();
    expect(submitted.status).toBe("survey_review");
    const inputSnapshotUuid = run.inputDocumentVersionUuid;
    const normalizedSnapshotUuid = submitted.normalizedDocumentVersionUuid!;
    expect(normalizedSnapshotUuid).toBeTruthy();

    await documentService.deleteDocument(doc.uuid, {
      companyUuid: fx.companyUuid,
      actorUuid: fx.userUuid,
      actorType: "user",
    });
    await flushActivities();
    expect(await db.document.findUnique({ where: { uuid: doc.uuid } })).toBeNull();
    const cancelledRun = await db.documentWorkflowRun.findUniqueOrThrow({ where: { uuid: run.uuid } });
    expect(cancelledRun).toMatchObject({
      status: "cancelled",
      failureReason: "document_deleted",
      cancelledByUuid: fx.userUuid,
    });
    const detail = await documentWorkflow.getDocumentWorkflowRun({
      companyUuid: fx.companyUuid,
      runUuid: run.uuid,
    });
    expect(detail).not.toBeNull();
    expect(detail!.currentDocument).toBeNull();
    expect(detail!.inputSnapshot).toMatchObject({
      uuid: inputSnapshotUuid,
      snapshotReason: "survey_input",
      documentTitle: "Delete Mid Run",
    });
    expect(detail!.normalizedSnapshot).toMatchObject({
      uuid: normalizedSnapshotUuid,
      snapshotReason: "normalized_output",
      documentType: "tech_design",
      documentTitle: "Delete Mid Run",
    });
    expect(detail!.normalizedSnapshot!.content).toContain("Normalized tech_design");
  });
});
