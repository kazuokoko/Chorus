"use server";

// Document-first workflow UI server actions (tech design §6.2 / §8).
// Thin adapters: auth + project/entity access checks live here, all business
// logic and state guards stay in the services.
//
// Every action returns a discriminated `{ success: boolean; error?: string }`
// result so client dialogs/panels can render loading + error feedback without
// throwing across the server-action boundary.

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { ApiError } from "@/lib/api-handler";
import logger from "@/lib/logger";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";
import { createActivity } from "@/services/activity.service";
import {
  createDocument,
  deleteSeedDocumentsForRollback,
  EXTERNAL_IMPORT_MAX_BYTES,
  importExternalDocument,
} from "@/services/document.service";
import {
  answerDocumentWorkflowElaboration,
  approveDocumentSurvey,
  cancelDocumentWorkflowRun,
  getDocumentWorkflowElaboration,
  getDocumentWorkflowRun,
  listProjectDocumentsWithActiveRun,
  listWorkflowOrchestratorCandidates,
  requestDocumentSurveyChanges,
  startDocumentWorkflow,
  validateDocumentWorkflowStartConfig,
  validateWorkflowInputDocuments,
} from "@/services/document-workflow.service";
import { listConnectionsForAgent } from "@/services/daemon-connection.service";
import { resolveProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";
import type { InstanceCandidate } from "@/components/agent-presence/instance-picker";
import type { ResolvedProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError || error instanceof Error) {
    return error.message || fallback;
  }
  return fallback;
}

/** Convert service results (which may contain Date) into a plain RSC payload. */
function plain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function revalidateRunPaths(projectUuid: string, documentUuid: string, runUuid: string) {
  revalidatePath(`/projects/${projectUuid}/documents/${documentUuid}`);
  revalidatePath(`/projects/${projectUuid}/workflow-runs/${runUuid}`);
  revalidatePath(`/projects/${projectUuid}/documents`);
}

// ===== External document import =====

export interface ImportExternalDocumentActionInput {
  projectUuid: string;
  title: string;
  type: string;
  content: string;
  sourceType: "external_paste" | "external_upload";
  sourceName?: string | null;
  sourceUrl?: string | null;
  originalFileName?: string | null;
  importNote?: string | null;
}

export type ImportExternalDocumentActionResult =
  | { success: true; documentUuid: string }
  | { success: false; error: string };

/**
 * Import an external pasted/uploaded document into a project-local Document.
 * Editor-gated; creates the immutable source metadata + initial DocumentVersion
 * snapshot through `importExternalDocument`.
 */
export async function importExternalDocumentAction(
  input: ImportExternalDocumentActionInput,
): Promise<ImportExternalDocumentActionResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessProjectAccess(auth, input.projectUuid, "editor");
  if (denied) return denied;

  if (!input.title?.trim()) {
    return { success: false, error: "Title is required" };
  }
  if (typeof input.content !== "string") {
    return { success: false, error: "Content is required" };
  }

  try {
    const document = await importExternalDocument({
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      title: input.title.trim(),
      type: input.type,
      content: input.content,
      sourceType: input.sourceType,
      sourceMetadata: {
        name: input.sourceName?.trim() || null,
        url: input.sourceUrl?.trim() || null,
        originalFileName: input.originalFileName?.trim() || null,
        importNote: input.importNote?.trim() || null,
      },
      importedBy: auth.actorUuid,
      importedByType: auth.type,
    });

    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      targetType: "document",
      targetUuid: document.uuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "document_created",
      value: { sourceType: input.sourceType, imported: true },
    });

    revalidatePath(`/projects/${input.projectUuid}/documents`);
    return { success: true, documentUuid: document.uuid };
  } catch (error) {
    logger.error({ err: error }, "Failed to import external document");
    return { success: false, error: errorMessage(error, "Failed to import document") };
  }
}

// ===== Implement-document dialog data =====

export interface WorkflowAgentCandidatesResult {
  success: boolean;
  agents: Awaited<ReturnType<typeof listWorkflowOrchestratorCandidates>>;
  error?: string;
}

/** List the caller's agents with capability/project-access feedback. */
export async function getDocumentWorkflowCandidatesAction(
  projectUuid: string,
): Promise<WorkflowAgentCandidatesResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, agents: [], error: "Unauthorized" };
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "editor");
  if (denied) return { success: false, agents: [], error: denied.error };

  try {
    const agents = await listWorkflowOrchestratorCandidates({
      companyUuid: auth.companyUuid,
      projectUuid,
      ownerUuid: auth.actorUuid,
    });
    return { success: true, agents };
  } catch (error) {
    logger.error({ err: error }, "Failed to list workflow agents");
    return { success: false, agents: [], error: errorMessage(error, "Failed to load agents") };
  }
}

export interface WorkflowAgentTargetResult {
  success: boolean;
  instances: InstanceCandidate[];
  resolvedTarget: ResolvedProjectAgentCwdTarget | null;
  error?: string;
}

/**
 * Load one agent's daemon instances + the project-fixed cwd resolution used by
 * the implement dialog to enforce the document_and_code online host+cwd policy.
 */
export async function getDocumentWorkflowAgentTargetAction(
  projectUuid: string,
  agentUuid: string,
): Promise<WorkflowAgentTargetResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, instances: [], resolvedTarget: null, error: "Unauthorized" };
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "editor");
  if (denied) return { success: false, instances: [], resolvedTarget: null, error: denied.error };

  try {
    const [connections, resolvedTarget] = await Promise.all([
      listConnectionsForAgent(auth.companyUuid, agentUuid),
      resolveProjectAgentCwdTarget({
        companyUuid: auth.companyUuid,
        actorUserUuid: auth.actorUuid,
        projectUuid,
        agentUuid,
      }),
    ]);
    return {
      success: true,
      instances: connections.map((c) => ({
        connectionUuid: c.uuid,
        agentInstanceUuid: c.agentInstanceUuid,
        host: c.host,
        cwd: c.cwd,
        effectiveStatus: c.effectiveStatus,
      })),
      resolvedTarget,
    };
  } catch (error) {
    logger.error({ err: error, projectUuid, agentUuid }, "Failed to load workflow agent target");
    return {
      success: false,
      instances: [],
      resolvedTarget: null,
      error: errorMessage(error, "Failed to load agent instances"),
    };
  }
}

// ===== Document-first popup: document picker + multi-doc seed start =====

export interface WorkflowPickerDocument {
  uuid: string;
  title: string;
  type: string;
  updatedAt: string;
  hasActiveRun: boolean;
}

export type WorkflowPickerDocumentsResult =
  | { success: true; documents: WorkflowPickerDocument[] }
  | { success: false; error: string; documents: [] };

/** List project documents for the Document-first picker with active-run flags. */
export async function getProjectDocumentsForWorkflowPickerAction(
  projectUuid: string,
): Promise<WorkflowPickerDocumentsResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized", documents: [] };
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "editor");
  if (denied) return { success: false, error: denied.error, documents: [] };
  try {
    const documents = await listProjectDocumentsWithActiveRun({
      companyUuid: auth.companyUuid,
      projectUuid,
    });
    return {
      success: true,
      documents: documents.map((doc) => ({
        uuid: doc.uuid,
        title: doc.title,
        type: doc.type,
        updatedAt: doc.updatedAt.toISOString(),
        hasActiveRun: doc.hasActiveRun,
      })),
    };
  } catch (error) {
    logger.error({ err: error, projectUuid }, "Failed to list workflow picker documents");
    return {
      success: false,
      error: errorMessage(error, "Failed to load documents"),
      documents: [],
    };
  }
}

export type DocumentFirstExtraDocumentInput =
  | {
      kind: "new";
      title: string;
      type?: string;
      content: string;
      sourceType: "external_paste" | "external_upload";
      originalFileName?: string | null;
    }
  | {
      kind: "existing";
      documentUuid: string;
    };

export interface StartDocumentFirstWorkflowActionInput {
  projectUuid: string;
  /** Feature/title for the minimal seed primary document (required). */
  title: string;
  /** Short description used as the minimal seed primary document content. */
  description: string;
  /** Additional new/existing documents attached to the run bundle. */
  documents?: DocumentFirstExtraDocumentInput[];
  surveyScope: "document_only" | "document_and_code";
  assigneeType: "agent" | "agent_instance";
  assigneeUuid: string;
  repoScanConfig?: Record<string, unknown> | null;
}

export type StartDocumentFirstWorkflowActionResult =
  | {
      success: true;
      documentUuid: string;
      runUuid: string;
      status: string;
      createdDocumentUuids: string[];
      inputDocumentUuids: string[];
    }
  | { success: false; error: string };

/**
 * Start A Feature (Document-first branch): validate everything first, then
 * materialize the minimal seed document + any new attached documents and start
 * the DocumentWorkflowRun in one flow. If the run start fails, newly created
 * documents are rolled back so a failed submission leaves no orphan documents.
 */
export async function startDocumentFirstWorkflowAction(
  input: StartDocumentFirstWorkflowActionInput,
): Promise<StartDocumentFirstWorkflowActionResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessProjectAccess(auth, input.projectUuid, "editor");
  if (denied) return { success: false, error: denied.error };

  const title = input.title?.trim() ?? "";
  const description = input.description?.trim() ?? "";
  if (!title) return { success: false, error: "Title is required" };
  if (!description) return { success: false, error: "Description is required" };

  const documents = Array.isArray(input.documents) ? input.documents : [];
  const existingUuids: string[] = [];
  const newDocuments: Array<Extract<DocumentFirstExtraDocumentInput, { kind: "new" }>> = [];
  for (const doc of documents) {
    if (doc.kind === "existing") {
      const uuid = doc.documentUuid?.trim();
      if (!uuid) return { success: false, error: "Document UUID is required" };
      existingUuids.push(uuid);
    } else if (doc.kind === "new") {
      const docTitle = doc.title?.trim() ?? "";
      if (!docTitle) return { success: false, error: "Document title is required" };
      if (typeof doc.content !== "string" || !doc.content.trim()) {
        return { success: false, error: `Document "${docTitle}" content is required` };
      }
      if (Buffer.byteLength(doc.content, "utf8") > EXTERNAL_IMPORT_MAX_BYTES) {
        return { success: false, error: `Document "${docTitle}" exceeds the maximum import size` };
      }
      if (doc.sourceType === "external_upload") {
        const fileName = doc.originalFileName?.trim();
        if (!fileName || !/\.(md|txt)$/i.test(fileName)) {
          return { success: false, error: `Document "${docTitle}" must be a .md or .txt file` };
        }
      }
      newDocuments.push({ ...doc, title: docTitle });
    } else {
      return { success: false, error: "Unsupported document input" };
    }
  }

  try {
    // No-orphan guard: all validation (access, orchestrator perms, cwd/offline
    // policy, existing document scope, active-run guard per document) runs
    // BEFORE any new document is materialized.
    await validateDocumentWorkflowStartConfig({
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      surveyScope: input.surveyScope,
      assigneeType: input.assigneeType,
      assigneeUuid: input.assigneeUuid,
      auth,
      actorUserUuid: auth.type === "user" ? auth.actorUuid : (auth.ownerUuid ?? null),
    });
    await validateWorkflowInputDocuments({
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      documentUuids: existingUuids,
    });
  } catch (error) {
    logger.error({ err: error }, "Failed to validate document-first workflow start");
    return { success: false, error: errorMessage(error, "Failed to start workflow") };
  }

  const createdDocumentUuids: string[] = [];
  let primaryUuid: string;
  let inputDocumentUuids: string[];
  let run: Awaited<ReturnType<typeof startDocumentWorkflow>>;
  // Rollback region: only covers seed document materialization + run start.
  // Once startDocumentWorkflow resolves the run exists and its documents must
  // never be rolled back, so post-start side effects live outside this try.
  try {
    const primary = await createDocument({
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      type: "spec",
      title,
      content: description,
      createdByUuid: auth.actorUuid,
      createdByType: auth.type,
    });
    primaryUuid = primary.uuid;
    createdDocumentUuids.push(primary.uuid);

    const createdExtraUuids: string[] = [];
    for (const doc of newDocuments) {
      const created = await importExternalDocument({
        companyUuid: auth.companyUuid,
        projectUuid: input.projectUuid,
        title: doc.title,
        type: doc.type?.trim() || "spec",
        content: doc.content,
        sourceType: doc.sourceType,
        sourceMetadata: {
          originalFileName: doc.sourceType === "external_upload" ? doc.originalFileName ?? null : null,
        },
        importedBy: auth.actorUuid,
        importedByType: auth.type,
      });
      createdDocumentUuids.push(created.uuid);
      createdExtraUuids.push(created.uuid);
    }

    inputDocumentUuids = Array.from(
      new Set([...existingUuids, ...createdExtraUuids].filter((uuid) => uuid !== primary.uuid)),
    );

    run = await startDocumentWorkflow({
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      documentUuid: primary.uuid,
      inputDocumentUuids,
      surveyScope: input.surveyScope,
      assigneeType: input.assigneeType,
      assigneeUuid: input.assigneeUuid,
      repoScanConfig: input.repoScanConfig ?? null,
      auth,
      actorUserUuid: auth.type === "user" ? auth.actorUuid : (auth.ownerUuid ?? null),
      createdByType: auth.type,
      createdByUuid: auth.actorUuid,
    });
  } catch (error) {
    logger.error({ err: error }, "Failed to start document-first workflow; rolling back seed documents");
    try {
      await deleteSeedDocumentsForRollback({
        companyUuid: auth.companyUuid,
        documentUuids: createdDocumentUuids,
      });
    } catch (rollbackError) {
      logger.error({ err: rollbackError }, "Failed to roll back seed documents");
    }
    return { success: false, error: errorMessage(error, "Failed to start workflow") };
  }

  // Post-start side effects are best-effort: the run already exists, so a
  // failure here is logged and swallowed rather than failing the submission
  // or rolling back the run's seed documents.
  for (const documentUuid of createdDocumentUuids) {
    try {
      await createActivity({
        companyUuid: auth.companyUuid,
        projectUuid: input.projectUuid,
        targetType: "document",
        targetUuid: documentUuid,
        actorType: auth.type,
        actorUuid: auth.actorUuid,
        action: "document_created",
        value: { source: "start_feature_document_first" },
      });
    } catch (activityError) {
      logger.error(
        { err: activityError, runUuid: run.uuid, documentUuid },
        "Failed to record document_created activity after document-first workflow start",
      );
    }
  }
  try {
    revalidateRunPaths(run.projectUuid, run.documentUuid, run.uuid);
    revalidatePath(`/projects/${input.projectUuid}/dashboard`);
  } catch (revalidateError) {
    logger.warn(
      { err: revalidateError, runUuid: run.uuid },
      "Failed to revalidate paths after document-first workflow start",
    );
  }

  return {
    success: true,
    documentUuid: primaryUuid,
    runUuid: run.uuid,
    status: run.status,
    createdDocumentUuids,
    inputDocumentUuids: run.inputDocumentUuids ?? inputDocumentUuids,
  };
}

// ===== Start run =====

export interface StartDocumentWorkflowActionInput {
  projectUuid: string;
  documentUuid: string;
  surveyScope: "document_only" | "document_and_code";
  assigneeType: "agent" | "agent_instance";
  assigneeUuid: string;
  repoScanConfig?: Record<string, unknown> | null;
}

export type StartDocumentWorkflowActionResult =
  | { success: true; runUuid: string; status: string }
  | { success: false; error: string };

/** Start a document-first workflow run from the document detail dialog. */
export async function startDocumentWorkflowAction(
  input: StartDocumentWorkflowActionInput,
): Promise<StartDocumentWorkflowActionResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessProjectAccess(auth, input.projectUuid, "editor");
  if (denied) return denied;
  const entityDenied = await denyUnlessEntityAccess(auth, "document", input.documentUuid, "editor");
  if (entityDenied) return entityDenied;

  try {
    const run = await startDocumentWorkflow({
      companyUuid: auth.companyUuid,
      projectUuid: input.projectUuid,
      documentUuid: input.documentUuid,
      surveyScope: input.surveyScope,
      assigneeType: input.assigneeType,
      assigneeUuid: input.assigneeUuid,
      repoScanConfig: input.repoScanConfig ?? null,
      auth,
      actorUserUuid: auth.actorUuid,
      createdByType: auth.type,
      createdByUuid: auth.actorUuid,
    });
    revalidateRunPaths(run.projectUuid, run.documentUuid, run.uuid);
    return { success: true, runUuid: run.uuid, status: run.status };
  } catch (error) {
    logger.error({ err: error }, "Failed to start document workflow run");
    return { success: false, error: errorMessage(error, "Failed to start workflow") };
  }
}

// ===== Human gates / cancel / elaboration =====

export type WorkflowRunActionResult =
  | { success: true; run: unknown }
  | { success: false; error: string; code?: string };

/** Approve the survey snapshot (survey_review -> planning). Human editors only. */
export async function approveDocumentSurveyAction(
  runUuid: string,
  note?: string,
): Promise<WorkflowRunActionResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessEntityAccess(auth, "document_workflow_run", runUuid, "editor");
  if (denied) return { success: false, error: denied.error };
  try {
    const run = await approveDocumentSurvey({
      companyUuid: auth.companyUuid,
      runUuid,
      actorUuid: auth.actorUuid,
      actorType: auth.type,
      note: note?.trim() || null,
    });
    revalidateRunPaths(run.projectUuid, run.documentUuid, run.uuid);
    return { success: true, run: plain(run) };
  } catch (error) {
    logger.error({ err: error, runUuid }, "Failed to approve document survey");
    return {
      success: false,
      error: errorMessage(error, "Failed to approve survey"),
      ...(error instanceof ApiError ? { code: error.code } : {}),
    };
  }
}

/** Request survey changes with a required note (survey_review -> surveying). */
export async function requestDocumentSurveyChangesAction(
  runUuid: string,
  note: string,
): Promise<WorkflowRunActionResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessEntityAccess(auth, "document_workflow_run", runUuid, "editor");
  if (denied) return { success: false, error: denied.error };
  if (!note?.trim()) {
    return { success: false, error: "A note is required when requesting changes", code: "VALIDATION_ERROR" };
  }
  try {
    const run = await requestDocumentSurveyChanges({
      companyUuid: auth.companyUuid,
      runUuid,
      actorUuid: auth.actorUuid,
      actorType: auth.type,
      note,
    });
    revalidateRunPaths(run.projectUuid, run.documentUuid, run.uuid);
    return { success: true, run: plain(run) };
  } catch (error) {
    logger.error({ err: error, runUuid }, "Failed to request document survey changes");
    return {
      success: false,
      error: errorMessage(error, "Failed to request changes"),
      ...(error instanceof ApiError ? { code: error.code } : {}),
    };
  }
}

/** Cancel a non-terminal run. `confirm` is forwarded for the explicit-cancel gate. */
export async function cancelDocumentWorkflowRunAction(
  runUuid: string,
  options: { reason?: string | null; confirm?: boolean } = {},
): Promise<WorkflowRunActionResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessEntityAccess(auth, "document_workflow_run", runUuid, "editor");
  if (denied) return { success: false, error: denied.error };
  try {
    const run = await cancelDocumentWorkflowRun({
      companyUuid: auth.companyUuid,
      runUuid,
      actorUuid: auth.actorUuid,
      actorType: auth.type,
      reason: options.reason?.trim() || null,
      confirm: options.confirm === true,
    });
    revalidateRunPaths(run.projectUuid, run.documentUuid, run.uuid);
    return { success: true, run: plain(run) };
  } catch (error) {
    logger.error({ err: error, runUuid }, "Failed to cancel document workflow run");
    return {
      success: false,
      error: errorMessage(error, "Failed to cancel workflow"),
      ...(error instanceof ApiError ? { code: error.code } : {}),
    };
  }
}

export interface SubmitElaborationActionResult {
  success: boolean;
  run?: unknown;
  elaboration?: unknown;
  error?: string;
}

/** Submit answers for the run's active conflict-elaboration round. */
export async function answerDocumentWorkflowElaborationAction(
  runUuid: string,
  roundUuid: string | undefined,
  answers: Array<{ questionId: string; selectedOptionId: string | null; customText: string | null }>,
): Promise<SubmitElaborationActionResult> {
  const auth = await getServerAuthContext();
  if (!auth) return { success: false, error: "Unauthorized" };
  const denied = await denyUnlessEntityAccess(auth, "document_workflow_run", runUuid, "editor");
  if (denied) return { success: false, error: denied.error };
  if (!Array.isArray(answers) || answers.length === 0) {
    return { success: false, error: "Please answer at least one question" };
  }
  try {
    await answerDocumentWorkflowElaboration({
      companyUuid: auth.companyUuid,
      runUuid,
      roundUuid,
      actorUuid: auth.actorUuid,
      actorType: auth.type,
      answers,
    });
    const [run, elaboration] = await Promise.all([
      getDocumentWorkflowRun({ companyUuid: auth.companyUuid, runUuid }),
      getDocumentWorkflowElaboration({ companyUuid: auth.companyUuid, runUuid }),
    ]);
    if (run) revalidateRunPaths(run.projectUuid, run.documentUuid, run.uuid);
    return {
      success: true,
      run: run ? plain(run) : undefined,
      elaboration: plain(elaboration),
    };
  } catch (error) {
    logger.error({ err: error, runUuid }, "Failed to answer document workflow elaboration");
    return { success: false, error: errorMessage(error, "Failed to submit answers") };
  }
}
