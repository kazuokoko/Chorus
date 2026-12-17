// Permission matrix + private-project non-enumeration for every new document-first
// REST endpoint. Access decisions run through the REAL project-access.service
// against an in-memory Prisma fixture; downstream business services are mocked
// so denied requests can be proven to never reach them.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { AuthContext } from "@/types/auth";
import type { Permission } from "@/lib/authz/types";

vi.mock("@/lib/logger", () => {
  const noop = () => {};
  const silent = { info: noop, warn: noop, error: noop, debug: noop, child: () => silent };
  return { default: silent, createRequestLogger: () => silent };
});

// ===== In-memory access fixture =====
const db = vi.hoisted(() => ({
  projects: [] as { uuid: string; companyUuid: string; name: string; visibility: string }[],
  members: [] as { projectUuid: string; userUuid: string; companyUuid: string; role: string }[],
  entities: {} as Record<string, { uuid: string; companyUuid: string; projectUuid: string }[]>,
}));

const mockPrisma = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const entityFinder = (type: string) => ({
  findFirst: vi.fn(async ({ where }: { where: { uuid: string; companyUuid: string } }) => {
    const e = (db.entities[type] ?? []).find(
      (x) => x.uuid === where.uuid && x.companyUuid === where.companyUuid,
    );
    return e ? { projectUuid: e.projectUuid } : null;
  }),
});

Object.assign(mockPrisma, {
  project: {
    findFirst: vi.fn(async ({ where }: { where: { uuid: string; companyUuid: string } }) => {
      const p = db.projects.find((x) => x.uuid === where.uuid && x.companyUuid === where.companyUuid);
      return p ? { ...p } : null;
    }),
  },
  projectMember: {
    findFirst: vi.fn(
      async ({ where }: { where: { companyUuid: string; projectUuid: string; role: string } }) =>
        db.members.find(
          (m) =>
            m.companyUuid === where.companyUuid &&
            m.projectUuid === where.projectUuid &&
            m.role === where.role,
        ) ?? null,
    ),
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: { companyUuid: string; projectUuid_userUuid: { projectUuid: string; userUuid: string } };
      }) => {
        const k = where.projectUuid_userUuid;
        const m = db.members.find(
          (x) =>
            x.companyUuid === where.companyUuid &&
            x.projectUuid === k.projectUuid &&
            x.userUuid === k.userUuid,
        );
        return m ? { role: m.role } : null;
      },
    ),
  },
  user: {
    findFirst: vi.fn(async ({ where }: { where: { companyUuid: string } }) =>
      where.companyUuid === "company-1" ? { uuid: "u-first" } : null,
    ),
  },
  idea: entityFinder("idea"),
  task: entityFinder("task"),
  proposal: entityFinder("proposal"),
  document: entityFinder("document"),
  documentWorkflowRun: entityFinder("document_workflow_run"),
  comment: { findFirst: vi.fn(async () => null) },
});

// ===== Auth =====
const authState = vi.hoisted(() => ({ current: null as AuthContext | null }));

vi.mock("@/lib/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth")>();
  return {
    ...actual,
    getAuthContext: vi.fn(async () =>
      authState.current ? { ...authState.current } : null,
    ),
  };
});

// ===== Downstream services =====
const svc = vi.hoisted(() => {
  const f = () => vi.fn();
  return {
    importExternalDocument: f(),
    getDocument: f(),
    getDocumentByUuid: f(),
    updateDocument: f(),
    startDocumentWorkflow: f(),
    getCurrentDocumentWorkflowRun: f(),
    getDocumentWorkflowRun: f(),
    cancelDocumentWorkflowRun: f(),
    getDocumentWorkflowElaboration: f(),
    answerDocumentWorkflowElaboration: f(),
    approveDocumentSurvey: f(),
    requestDocumentSurveyChanges: f(),
  };
});

vi.mock("@/services/document.service", () => ({
  importExternalDocument: svc.importExternalDocument,
  getDocument: svc.getDocument,
  getDocumentByUuid: svc.getDocumentByUuid,
  updateDocument: svc.updateDocument,
}));
vi.mock("@/services/document-workflow.service", () => ({
  startDocumentWorkflow: svc.startDocumentWorkflow,
  getCurrentDocumentWorkflowRun: svc.getCurrentDocumentWorkflowRun,
  getDocumentWorkflowRun: svc.getDocumentWorkflowRun,
  cancelDocumentWorkflowRun: svc.cancelDocumentWorkflowRun,
  getDocumentWorkflowElaboration: svc.getDocumentWorkflowElaboration,
  answerDocumentWorkflowElaboration: svc.answerDocumentWorkflowElaboration,
  approveDocumentSurvey: svc.approveDocumentSurvey,
  requestDocumentSurveyChanges: svc.requestDocumentSurveyChanges,
}));

import { POST as importDocumentRoute } from "@/app/api/projects/[uuid]/documents/import/route";
import { POST as startRunRoute } from "@/app/api/projects/[uuid]/documents/[documentUuid]/workflow-runs/route";
import { GET as currentRunRoute } from "@/app/api/projects/[uuid]/documents/[documentUuid]/workflow-runs/current/route";
import { GET as getRunRoute } from "@/app/api/document-workflow-runs/[runUuid]/route";
import { POST as cancelRunRoute } from "@/app/api/document-workflow-runs/[runUuid]/cancel/route";
import { GET as getElaborationRoute } from "@/app/api/document-workflow-runs/[runUuid]/elaboration/route";
import { POST as answerElaborationRoute } from "@/app/api/document-workflow-runs/[runUuid]/elaboration/answers/route";
import { POST as approveSurveyRoute } from "@/app/api/document-workflow-runs/[runUuid]/survey/approve/route";
import { POST as requestChangesRoute } from "@/app/api/document-workflow-runs/[runUuid]/survey/request-changes/route";
import { PATCH as patchDocumentRoute } from "@/app/api/documents/[uuid]/route";

const C = "company-1";
const PRIV = "11111111-1111-4111-8111-111111111111";
const PUB = "22222222-2222-4222-8222-222222222222";
const RUN_PRIV = "run-priv";
const RUN_PUB = "run-pub";
const DOC_PRIV = "doc-priv";
const DOC_PUB = "doc-pub";

const user = (uuid: string, companyUuid = C): AuthContext => ({
  type: "user",
  companyUuid,
  actorUuid: uuid,
});
const agent = (
  uuid: string,
  permissions: Permission[],
  ownerUuid: string,
  companyUuid = C,
): AuthContext =>
  ({
    type: "agent",
    companyUuid,
    actorUuid: uuid,
    ownerUuid,
    roles: [],
    permissions,
  }) as AuthContext;

const USERS = {
  outsider: () => user("u-out"),
  viewer: () => user("u-viewer"),
  editor: () => user("u-editor"),
  admin: () => user("u-admin"),
  otherCompany: () => user("u-editor", "company-2"),
} as const;
const AGENTS = {
  readEditor: () => agent("ag-read-editor", ["document:read"], "u-editor"),
  writeEditor: () =>
    agent("ag-write-editor", ["document:read", "document:write"], "u-editor"),
  writeOutsider: () =>
    agent("ag-write-out", ["document:read", "document:write"], "u-out"),
  noRead: () => agent("ag-no-read", ["document:write"], "u-editor"),
  noWrite: () => agent("ag-no-write", ["document:read"], "u-editor"),
  otherCompany: () =>
    agent("ag-other", ["document:read", "document:write"], "u-editor", "company-2"),
} as const;
type ActorFn = () => AuthContext;
type ActorName = keyof typeof USERS | keyof typeof AGENTS;
const ACTORS: Record<ActorName, ActorFn> = { ...USERS, ...AGENTS };

type Handler<P> = (
  req: NextRequest,
  ctx: { params: Promise<P> },
) => Promise<Response>;

async function call<P extends Record<string, string>>(
  actor: ActorName,
  handler: Handler<P>,
  path: string,
  params: P,
  method = "GET",
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  authState.current = ACTORS[actor]();
  const req = new NextRequest(new URL(`http://localhost${path}`), {
    method,
    ...(body !== undefined
      ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } }
      : {}),
  });
  const res = await handler(req, { params: Promise.resolve(params) });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : {} };
}

function resetMocks() {
  for (const fn of Object.values(svc)) fn.mockReset();
  svc.importExternalDocument.mockResolvedValue({ uuid: "doc-imported", version: 1 });
  svc.getDocumentByUuid.mockResolvedValue({ uuid: DOC_PRIV, type: "prd", title: "Doc" });
  svc.updateDocument.mockResolvedValue({ uuid: DOC_PRIV, type: "spec", version: 2 });
  svc.startDocumentWorkflow.mockResolvedValue({ uuid: "run-new", status: "surveying" });
  svc.getCurrentDocumentWorkflowRun.mockResolvedValue({ uuid: RUN_PRIV, status: "surveying" });
  svc.getDocumentWorkflowRun.mockResolvedValue({ uuid: RUN_PRIV, status: "surveying" });
  svc.cancelDocumentWorkflowRun.mockResolvedValue({ uuid: RUN_PRIV, status: "cancelled" });
  svc.getDocumentWorkflowElaboration.mockResolvedValue({
    runUuid: RUN_PRIV,
    rounds: [],
    summary: { totalQuestions: 0, answeredQuestions: 0, validatedRounds: 0, pendingRound: null },
  });
  svc.answerDocumentWorkflowElaboration.mockResolvedValue({ runUuid: RUN_PRIV, runStatus: "surveying" });
  svc.approveDocumentSurvey.mockResolvedValue({ uuid: RUN_PRIV, status: "planning" });
  svc.requestDocumentSurveyChanges.mockResolvedValue({ uuid: RUN_PRIV, status: "surveying" });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetMocks();
  db.projects = [
    { uuid: PRIV, companyUuid: C, name: "Private", visibility: "private" },
    { uuid: PUB, companyUuid: C, name: "Public", visibility: "public" },
  ];
  db.members = [
    { projectUuid: PRIV, userUuid: "u-viewer", companyUuid: C, role: "viewer" },
    { projectUuid: PRIV, userUuid: "u-editor", companyUuid: C, role: "editor" },
    { projectUuid: PRIV, userUuid: "u-admin", companyUuid: C, role: "admin" },
  ];
  db.entities = {
    document: [
      { uuid: DOC_PRIV, companyUuid: C, projectUuid: PRIV },
      { uuid: DOC_PUB, companyUuid: C, projectUuid: PUB },
    ],
    document_workflow_run: [
      { uuid: RUN_PRIV, companyUuid: C, projectUuid: PRIV },
      { uuid: RUN_PUB, companyUuid: C, projectUuid: PUB },
    ],
  };
  authState.current = null;
});

describe("document-first REST endpoints — private-project non-enumeration", () => {
  it("hides private-project runs/documents from non-members as 404 without calling services", async () => {
    const cases: Array<Promise<{ status: number }>> = [
      call("outsider", getRunRoute, `/api/document-workflow-runs/${RUN_PRIV}`, { runUuid: RUN_PRIV }),
      call("outsider", getElaborationRoute, `/api/document-workflow-runs/${RUN_PRIV}/elaboration`, { runUuid: RUN_PRIV }),
      call("outsider", cancelRunRoute, `/api/document-workflow-runs/${RUN_PRIV}/cancel`, { runUuid: RUN_PRIV }, "POST", { confirm: true }),
      call("outsider", answerElaborationRoute, `/api/document-workflow-runs/${RUN_PRIV}/elaboration/answers`, { runUuid: RUN_PRIV }, "POST", { answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }] }),
      call("outsider", approveSurveyRoute, `/api/document-workflow-runs/${RUN_PRIV}/survey/approve`, { runUuid: RUN_PRIV }, "POST", {}),
      call("outsider", requestChangesRoute, `/api/document-workflow-runs/${RUN_PRIV}/survey/request-changes`, { runUuid: RUN_PRIV }, "POST", { note: "fix" }),
      call("outsider", currentRunRoute, `/api/projects/${PRIV}/documents/${DOC_PRIV}/workflow-runs/current`, { uuid: PRIV, documentUuid: DOC_PRIV }),
      call("outsider", startRunRoute, `/api/projects/${PRIV}/documents/${DOC_PRIV}/workflow-runs`, { uuid: PRIV, documentUuid: DOC_PRIV }, "POST", { surveyScope: "document_only", assigneeType: "agent", assigneeUuid: "ag-write-editor" }),
      call("outsider", importDocumentRoute, `/api/projects/${PRIV}/documents/import`, { uuid: PRIV }, "POST", { title: "T", content: "x" }),
    ];
    const results = await Promise.all(cases);
    for (const result of results) expect(result.status).toBe(404);

    // Another company gets the same 404 (tenant isolation).
    const crossCompany = await call(
      "otherCompany",
      getRunRoute,
      `/api/document-workflow-runs/${RUN_PRIV}`,
      { runUuid: RUN_PRIV },
    );
    expect(crossCompany.status).toBe(404);

    // Missing runs/docs are indistinguishable from hidden ones.
    const missing = await call("editor", getRunRoute, "/api/document-workflow-runs/missing", {
      runUuid: "missing",
    });
    expect(missing.status).toBe(404);

    expect(svc.getDocumentWorkflowRun).not.toHaveBeenCalled();
    expect(svc.getDocumentWorkflowElaboration).not.toHaveBeenCalled();
    expect(svc.cancelDocumentWorkflowRun).not.toHaveBeenCalled();
    expect(svc.answerDocumentWorkflowElaboration).not.toHaveBeenCalled();
    expect(svc.approveDocumentSurvey).not.toHaveBeenCalled();
    expect(svc.requestDocumentSurveyChanges).not.toHaveBeenCalled();
    expect(svc.getCurrentDocumentWorkflowRun).not.toHaveBeenCalled();
    expect(svc.startDocumentWorkflow).not.toHaveBeenCalled();
    expect(svc.importExternalDocument).not.toHaveBeenCalled();
  });

  it("hides private-project objects from an agent whose owner is not a member", async () => {
    const read = await call("writeOutsider", getRunRoute, `/api/document-workflow-runs/${RUN_PRIV}`, {
      runUuid: RUN_PRIV,
    });
    expect(read.status).toBe(404);
    expect(svc.getDocumentWorkflowRun).not.toHaveBeenCalled();

    const start = await call(
      "writeOutsider",
      startRunRoute,
      `/api/projects/${PRIV}/documents/${DOC_PRIV}/workflow-runs`,
      { uuid: PRIV, documentUuid: DOC_PRIV },
      "POST",
      { surveyScope: "document_only", assigneeType: "agent", assigneeUuid: "ag-write-out" },
    );
    expect(start.status).toBe(404);
    expect(svc.startDocumentWorkflow).not.toHaveBeenCalled();

    // Public projects are still visible to non-members (editor floor).
    const publicRun = await call("outsider", getRunRoute, `/api/document-workflow-runs/${RUN_PUB}`, {
      runUuid: RUN_PUB,
    });
    expect(publicRun.status).toBe(200);
  });
});

describe("document-first REST endpoints — viewer/editor/admin matrix (users)", () => {
  const readCalls = (actor: ActorName) => [
    call(actor, getRunRoute, `/api/document-workflow-runs/${RUN_PRIV}`, { runUuid: RUN_PRIV }),
    call(actor, getElaborationRoute, `/api/document-workflow-runs/${RUN_PRIV}/elaboration`, { runUuid: RUN_PRIV }),
    call(actor, currentRunRoute, `/api/projects/${PRIV}/documents/${DOC_PRIV}/workflow-runs/current`, { uuid: PRIV, documentUuid: DOC_PRIV }),
  ];
  const writeCalls = (actor: ActorName) => [
    call(actor, importDocumentRoute, `/api/projects/${PRIV}/documents/import`, { uuid: PRIV }, "POST", { title: "Spec", content: "# spec" }),
    call(actor, startRunRoute, `/api/projects/${PRIV}/documents/${DOC_PRIV}/workflow-runs`, { uuid: PRIV, documentUuid: DOC_PRIV }, "POST", { surveyScope: "document_only", assigneeType: "agent", assigneeUuid: "ag-write-editor" }),
    call(actor, cancelRunRoute, `/api/document-workflow-runs/${RUN_PRIV}/cancel`, { runUuid: RUN_PRIV }, "POST", { confirm: true, reason: "stop" }),
    call(actor, answerElaborationRoute, `/api/document-workflow-runs/${RUN_PRIV}/elaboration/answers`, { runUuid: RUN_PRIV }, "POST", { answers: [{ questionId: "q1", selectedOptionId: "a", customText: null }] }),
  ];
  const gateCalls = (actor: ActorName) => [
    call(actor, approveSurveyRoute, `/api/document-workflow-runs/${RUN_PRIV}/survey/approve`, { runUuid: RUN_PRIV }, "POST", { note: "ok" }),
    call(actor, requestChangesRoute, `/api/document-workflow-runs/${RUN_PRIV}/survey/request-changes`, { runUuid: RUN_PRIV }, "POST", { note: "fix" }),
  ];

  it("viewer can read runs/elaboration but gets 403 on every write and gate", async () => {
    for (const r of await Promise.all(readCalls("viewer"))) expect(r.status).toBe(200);
    for (const r of await Promise.all(writeCalls("viewer"))) expect(r.status).toBe(403);
    for (const r of await Promise.all(gateCalls("viewer"))) expect(r.status).toBe(403);
    expect(svc.importExternalDocument).not.toHaveBeenCalled();
    expect(svc.startDocumentWorkflow).not.toHaveBeenCalled();
    expect(svc.cancelDocumentWorkflowRun).not.toHaveBeenCalled();
    expect(svc.answerDocumentWorkflowElaboration).not.toHaveBeenCalled();
    expect(svc.approveDocumentSurvey).not.toHaveBeenCalled();
    expect(svc.requestDocumentSurveyChanges).not.toHaveBeenCalled();
  });

  it("editor and admin can read, write, and pass the human survey gates", async () => {
    for (const actor of ["editor", "admin"] as const) {
      for (const r of await Promise.all(readCalls(actor))) expect(r.status).toBe(200);
      for (const r of await Promise.all(writeCalls(actor))) expect(r.status).toBe(200);
      for (const r of await Promise.all(gateCalls(actor))) expect(r.status).toBe(200);
    }
    expect(svc.approveDocumentSurvey).toHaveBeenCalledTimes(2);
    expect(svc.requestDocumentSurveyChanges).toHaveBeenCalledTimes(2);
    // Cancel route forwards explicit confirmation.
    expect(svc.cancelDocumentWorkflowRun).toHaveBeenCalledWith(
      expect.objectContaining({ confirm: true, reason: "stop", actorType: "user" }),
    );
  });
});

describe("document-first REST endpoints — agent capability matrix", () => {
  it("requires document:read for reads and document:write for writes before any access check", async () => {
    for (const actor of ["noRead", "noWrite"] as const) {
      const read = await call(actor, getRunRoute, `/api/document-workflow-runs/${RUN_PUB}`, {
        runUuid: RUN_PUB,
      });
      if (actor === "noRead") {
        expect(read.status).toBe(403);
        expect(JSON.stringify(read.json)).toMatch(/document:read/);
        expect(svc.getDocumentWorkflowRun).not.toHaveBeenCalled();
      } else {
        expect(read.status).toBe(200);
      }
    }

    const writeDenied = await call(
      "noWrite",
      startRunRoute,
      `/api/projects/${PUB}/documents/${DOC_PUB}/workflow-runs`,
      { uuid: PUB, documentUuid: DOC_PUB },
      "POST",
      { surveyScope: "document_only", assigneeType: "agent", assigneeUuid: "ag-write-editor" },
    );
    expect(writeDenied.status).toBe(403);
    expect(JSON.stringify(writeDenied.json)).toMatch(/document:write/);
    expect(svc.startDocumentWorkflow).not.toHaveBeenCalled();
  });

  it("allows a document:write agent owned by a project editor to use workflow writes", async () => {
    const started = await call(
      "writeEditor",
      startRunRoute,
      `/api/projects/${PRIV}/documents/${DOC_PRIV}/workflow-runs`,
      { uuid: PRIV, documentUuid: DOC_PRIV },
      "POST",
      { surveyScope: "document_only", assigneeType: "agent", assigneeUuid: "ag-write-editor" },
    );
    expect(started.status).toBe(200);
    expect(svc.startDocumentWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({
        companyUuid: C,
        projectUuid: PRIV,
        documentUuid: DOC_PRIV,
        surveyScope: "document_only",
        assigneeType: "agent",
        assigneeUuid: "ag-write-editor",
        createdByType: "agent",
        createdByUuid: "ag-write-editor",
      }),
    );

    const imported = await call(
      "writeEditor",
      importDocumentRoute,
      `/api/projects/${PRIV}/documents/import`,
      { uuid: PRIV },
      "POST",
      { title: "Spec", content: "# spec", type: "spec" },
    );
    expect(imported.status).toBe(200);
    expect(svc.importExternalDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        companyUuid: C,
        projectUuid: PRIV,
        importedBy: "ag-write-editor",
        importedByType: "agent",
      }),
    );
  });

  it("rejects agents on human-only survey gates even with document:write", async () => {
    const approve = await call(
      "writeEditor",
      approveSurveyRoute,
      `/api/document-workflow-runs/${RUN_PRIV}/survey/approve`,
      { runUuid: RUN_PRIV },
      "POST",
      { note: "agent tries" },
    );
    expect(approve.status).toBe(403);
    expect(JSON.stringify(approve.json)).toMatch(/Only a human/i);
    expect(svc.approveDocumentSurvey).not.toHaveBeenCalled();

    const changes = await call(
      "writeEditor",
      requestChangesRoute,
      `/api/document-workflow-runs/${RUN_PRIV}/survey/request-changes`,
      { runUuid: RUN_PRIV },
      "POST",
      { note: "agent tries" },
    );
    expect(changes.status).toBe(403);
    expect(svc.requestDocumentSurveyChanges).not.toHaveBeenCalled();
  });
});

describe("document-first REST endpoint validation", () => {
  it("rejects assigneeType=user and invalid start-run payloads before calling the service", async () => {
    const userAssignee = await call(
      "editor",
      startRunRoute,
      `/api/projects/${PUB}/documents/${DOC_PUB}/workflow-runs`,
      { uuid: PUB, documentUuid: DOC_PUB },
      "POST",
      { surveyScope: "document_only", assigneeType: "user", assigneeUuid: "u-viewer" },
    );
    expect(userAssignee.status).toBe(422);
    expect(JSON.stringify(userAssignee.json)).toMatch(/assigneeType must be agent or agent_instance/i);

    const badScope = await call(
      "editor",
      startRunRoute,
      `/api/projects/${PUB}/documents/${DOC_PUB}/workflow-runs`,
      { uuid: PUB, documentUuid: DOC_PUB },
      "POST",
      { surveyScope: "repo", assigneeType: "agent", assigneeUuid: "ag-write-editor" },
    );
    expect(badScope.status).toBe(422);

    const missingAssignee = await call(
      "editor",
      startRunRoute,
      `/api/projects/${PUB}/documents/${DOC_PUB}/workflow-runs`,
      { uuid: PUB, documentUuid: DOC_PUB },
      "POST",
      { surveyScope: "document_only", assigneeType: "agent" },
    );
    expect(missingAssignee.status).toBe(422);
    expect(svc.startDocumentWorkflow).not.toHaveBeenCalled();
  });

  it("validates import, elaboration-answer, and request-changes payloads", async () => {
    const noTitle = await call(
      "editor",
      importDocumentRoute,
      `/api/projects/${PUB}/documents/import`,
      { uuid: PUB },
      "POST",
      { content: "x" },
    );
    expect(noTitle.status).toBe(422);

    const emptyAnswers = await call(
      "editor",
      answerElaborationRoute,
      `/api/document-workflow-runs/${RUN_PRIV}/elaboration/answers`,
      { runUuid: RUN_PRIV },
      "POST",
      { answers: [] },
    );
    expect(emptyAnswers.status).toBe(422);
    expect(svc.answerDocumentWorkflowElaboration).not.toHaveBeenCalled();

    const missingNote = await call(
      "editor",
      requestChangesRoute,
      `/api/document-workflow-runs/${RUN_PRIV}/survey/request-changes`,
      { runUuid: RUN_PRIV },
      "POST",
      { note: "   " },
    );
    expect(missingNote.status).toBe(422);
    expect(svc.requestDocumentSurveyChanges).not.toHaveBeenCalled();
  });

  it("gates document type update through document:write + editor access and passes actor metadata", async () => {
    const denied = await call(
      "noWrite",
      patchDocumentRoute,
      `/api/documents/${DOC_PRIV}`,
      { uuid: DOC_PRIV },
      "PATCH",
      { type: "spec", incrementVersion: true },
    );
    expect(denied.status).toBe(403);
    expect(svc.updateDocument).not.toHaveBeenCalled();

    const viewer = await call(
      "viewer",
      patchDocumentRoute,
      `/api/documents/${DOC_PRIV}`,
      { uuid: DOC_PRIV },
      "PATCH",
      { type: "spec", incrementVersion: true },
    );
    expect(viewer.status).toBe(403);

    const updated = await call(
      "writeEditor",
      patchDocumentRoute,
      `/api/documents/${DOC_PRIV}`,
      { uuid: DOC_PRIV },
      "PATCH",
      { type: "spec", incrementVersion: true },
    );
    expect(updated.status).toBe(200);
    expect(svc.updateDocument).toHaveBeenCalledWith(
      DOC_PRIV,
      expect.objectContaining({
        type: "spec",
        incrementVersion: true,
        createdByType: "agent",
        createdByUuid: "ag-write-editor",
      }),
    );
  });
});
