// Unit coverage for the Start A Feature (Document-first branch) server action:
// validate-before-materialize (no-orphan guard) and rollback on run-start
// failure, additive multi-doc bundle inputs, and no synthetic Idea creation.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: {
    type: "user" as const,
    companyUuid: "company-1",
    actorUuid: "user-1",
  },
  createDocument: vi.fn(),
  importExternalDocument: vi.fn(),
  deleteSeedDocumentsForRollback: vi.fn(),
  validateConfig: vi.fn(),
  validateInputDocs: vi.fn(),
  startDocumentWorkflow: vi.fn(),
  createActivity: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  default: {
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(() => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() })),
  },
}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/services/daemon-connection.service", () => ({
  listConnectionsForAgent: vi.fn(async () => []),
}));
vi.mock("@/services/project-agent-cwd.service", () => ({
  resolveProjectAgentCwdTarget: vi.fn(),
}));
vi.mock("@/lib/auth-server", () => ({
  getServerAuthContext: vi.fn(async () => mocks.auth),
}));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessProjectAccess: vi.fn(async () => null),
  denyUnlessEntityAccess: vi.fn(async () => null),
}));
vi.mock("@/services/activity.service", () => ({
  createActivity: (...args: unknown[]) => mocks.createActivity(...args),
}));
vi.mock("@/services/document.service", () => ({
  createDocument: (...args: unknown[]) => mocks.createDocument(...args),
  importExternalDocument: (...args: unknown[]) => mocks.importExternalDocument(...args),
  deleteSeedDocumentsForRollback: (...args: unknown[]) =>
    mocks.deleteSeedDocumentsForRollback(...args),
  EXTERNAL_IMPORT_MAX_BYTES: 1_000_000,
}));
vi.mock("@/services/document-workflow.service", () => ({
  answerDocumentWorkflowElaboration: vi.fn(),
  approveDocumentSurvey: vi.fn(),
  cancelDocumentWorkflowRun: vi.fn(),
  getDocumentWorkflowElaboration: vi.fn(),
  getDocumentWorkflowRun: vi.fn(),
  listProjectDocumentsWithActiveRun: vi.fn(),
  listWorkflowOrchestratorCandidates: vi.fn(),
  requestDocumentSurveyChanges: vi.fn(),
  startDocumentWorkflow: (...args: unknown[]) => mocks.startDocumentWorkflow(...args),
  validateDocumentWorkflowStartConfig: (...args: unknown[]) => mocks.validateConfig(...args),
  validateWorkflowInputDocuments: (...args: unknown[]) => mocks.validateInputDocs(...args),
}));

import { revalidatePath } from "next/cache";
import { startDocumentFirstWorkflowAction } from "../document-workflow-actions";

const baseInput = {
  projectUuid: "proj-1",
  title: "Checkout redesign",
  description: "Short scope description",
  documents: [
    {
      kind: "new" as const,
      title: "Pasted spec",
      type: "spec",
      content: "# Pasted",
      sourceType: "external_paste" as const,
    },
    {
      kind: "existing" as const,
      documentUuid: "doc-existing",
    },
  ],
  surveyScope: "document_only" as const,
  assigneeType: "agent" as const,
  assigneeUuid: "agent-1",
  repoScanConfig: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(revalidatePath).mockReset();
  mocks.validateConfig.mockResolvedValue(undefined);
  mocks.validateInputDocs.mockResolvedValue(undefined);
  mocks.createDocument.mockResolvedValue({ uuid: "doc-seed" });
  mocks.importExternalDocument.mockResolvedValue({ uuid: "doc-extra" });
  mocks.startDocumentWorkflow.mockResolvedValue({
    uuid: "run-1",
    projectUuid: "proj-1",
    documentUuid: "doc-seed",
    status: "surveying",
    inputDocumentUuids: ["doc-existing", "doc-extra"],
  });
});

describe("startDocumentFirstWorkflowAction", () => {
  it("validates run policy + existing documents BEFORE materializing any document", async () => {
    mocks.validateInputDocs.mockRejectedValue(
      new Error('An active document workflow run already exists for document "Busy" (doc-existing)'),
    );
    const result = await startDocumentFirstWorkflowAction(baseInput);
    expect(result).toEqual({
      success: false,
      error: 'An active document workflow run already exists for document "Busy" (doc-existing)',
    });
    expect(mocks.createDocument).not.toHaveBeenCalled();
    expect(mocks.importExternalDocument).not.toHaveBeenCalled();
    expect(mocks.startDocumentWorkflow).not.toHaveBeenCalled();
  });

  it("does not materialize any document when run policy fails (offline/cwd policy)", async () => {
    mocks.validateConfig.mockRejectedValue(
      new Error(
        "Survey scope 'document_and_code' requires an online execution target with a resolved host and working directory",
      ),
    );
    const result = await startDocumentFirstWorkflowAction({
      ...baseInput,
      surveyScope: "document_and_code",
    });
    expect(result).toEqual({
      success: false,
      error:
        "Survey scope 'document_and_code' requires an online execution target with a resolved host and working directory",
    });
    expect(mocks.validateInputDocs).not.toHaveBeenCalled();
    expect(mocks.createDocument).not.toHaveBeenCalled();
    expect(mocks.importExternalDocument).not.toHaveBeenCalled();
    expect(mocks.startDocumentWorkflow).not.toHaveBeenCalled();
  });

  it("creates seed + extra new docs, starts one multi-doc run (no Idea), and returns links data", async () => {
    const result = await startDocumentFirstWorkflowAction(baseInput);
    expect(result).toEqual({
      success: true,
      documentUuid: "doc-seed",
      runUuid: "run-1",
      status: "surveying",
      createdDocumentUuids: ["doc-seed", "doc-extra"],
      inputDocumentUuids: ["doc-existing", "doc-extra"],
    });
    expect(mocks.validateConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        companyUuid: "company-1",
        projectUuid: "proj-1",
        surveyScope: "document_only",
        assigneeType: "agent",
        assigneeUuid: "agent-1",
      }),
    );
    expect(mocks.validateInputDocs).toHaveBeenCalledWith({
      companyUuid: "company-1",
      projectUuid: "proj-1",
      documentUuids: ["doc-existing"],
    });
    expect(mocks.createDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        projectUuid: "proj-1",
        type: "spec",
        title: "Checkout redesign",
        content: "Short scope description",
      }),
    );
    expect(mocks.importExternalDocument).toHaveBeenCalledWith(
      expect.objectContaining({
        projectUuid: "proj-1",
        title: "Pasted spec",
        content: "# Pasted",
        sourceType: "external_paste",
      }),
    );
    expect(mocks.startDocumentWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({
        companyUuid: "company-1",
        projectUuid: "proj-1",
        documentUuid: "doc-seed",
        inputDocumentUuids: ["doc-existing", "doc-extra"],
        surveyScope: "document_only",
        assigneeType: "agent",
        assigneeUuid: "agent-1",
      }),
    );
    expect(mocks.createActivity).toHaveBeenCalledTimes(2);
    expect(mocks.deleteSeedDocumentsForRollback).not.toHaveBeenCalled();
  });

  it("rolls back newly created documents when the run start fails (no orphan documents)", async () => {
    mocks.startDocumentWorkflow.mockRejectedValue(new Error("run start failed"));
    const result = await startDocumentFirstWorkflowAction(baseInput);
    expect(result).toEqual({ success: false, error: "run start failed" });
    expect(mocks.deleteSeedDocumentsForRollback).toHaveBeenCalledWith({
      companyUuid: "company-1",
      documentUuids: ["doc-seed", "doc-extra"],
    });
    expect(mocks.createActivity).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("does not roll back seed docs and still returns success when post-start activity/revalidate fail", async () => {
    mocks.createActivity.mockRejectedValue(new Error("activity write failed"));
    vi.mocked(revalidatePath).mockImplementation(() => {
      throw new Error("revalidate failed");
    });
    const result = await startDocumentFirstWorkflowAction(baseInput);
    expect(result).toEqual({
      success: true,
      documentUuid: "doc-seed",
      runUuid: "run-1",
      status: "surveying",
      createdDocumentUuids: ["doc-seed", "doc-extra"],
      inputDocumentUuids: ["doc-existing", "doc-extra"],
    });
    expect(mocks.startDocumentWorkflow).toHaveBeenCalledTimes(1);
    expect(mocks.deleteSeedDocumentsForRollback).not.toHaveBeenCalled();
    // Both activity writes are attempted even when one fails (best-effort each).
    expect(mocks.createActivity).toHaveBeenCalledTimes(2);
  });

  it("rejects missing required seed title/description before any service call", async () => {
    const noTitle = await startDocumentFirstWorkflowAction({ ...baseInput, title: "  " });
    expect(noTitle).toEqual({ success: false, error: "Title is required" });
    const noDesc = await startDocumentFirstWorkflowAction({ ...baseInput, description: "" });
    expect(noDesc).toEqual({ success: false, error: "Description is required" });
    expect(mocks.validateConfig).not.toHaveBeenCalled();
    expect(mocks.createDocument).not.toHaveBeenCalled();
  });
});
