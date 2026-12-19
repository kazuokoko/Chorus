// src/services/document-workflow.service.ts
// Document-first workflow service layer (tech design §5 / §6.1).
//
// Owns every transition in the document-first state machine:
//   surveying -> clarifying -> surveying -> survey_review -> planning ->
//   proposal_review -> implementing -> verifying -> done
// plus the terminal `cancelled` path (manual cancel or document deletion).
// Every transition is guarded in a service transaction with a row lock where a
// race could otherwise double-submit / double-wake. Business logic lives here;
// REST routes and MCP tools are thin adapters.

import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@/generated/prisma/client";
import * as activityService from "@/services/activity.service";
import { eventBus } from "@/lib/event-bus";
import { ApiError } from "@/lib/api-handler";
import { computeEffectivePermissions } from "@/lib/authz/permissions";
import type { AuthContext } from "@/types/auth";
import {
  canActorAccessProject,
  levelAtLeast,
  computeProjectAccess,
  ProjectNotFoundError,
} from "@/services/project-access.service";
import { resolveProjectAgentCwdTarget } from "@/services/project-agent-cwd.service";
import { listConnectionsForAgent } from "@/services/daemon-connection.service";
import { ACTIVE_RUN_STATUSES, isTerminalRunStatus } from "@/lib/workflow-run-status";

// A client shaped like the extended `prisma` (and like the transaction client
// Prisma passes to a `$transaction` callback) — see research-eligibility.service.
export type DocumentWorkflowDb = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

// Status constants are re-exported from the client-safe workflow-run-status
// module so UI badges share the exact service classification.
export {
  ACTIVE_RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  isActiveRunStatus,
  isTerminalRunStatus,
  type DocumentWorkflowRunStatus,
} from "@/lib/workflow-run-status";

export const DOCUMENT_WORKFLOW_TYPE = "document_first";
export const SURVEY_SCOPES = ["document_only", "document_and_code"] as const;
export type SurveyScope = (typeof SURVEY_SCOPES)[number];

/** Survey scope validation helper. */
export function isValidSurveyScope(value: unknown): value is SurveyScope {
  return typeof value === "string" && (SURVEY_SCOPES as readonly string[]).includes(value);
}

/** Minimum effective permissions an orchestrator agent must hold to own a run. */
export const REQUIRED_ORCHESTRATOR_PERMISSIONS = [
  "document:read",
  "document:write",
  "proposal:read",
  "proposal:write",
  "task:read",
  "task:write",
  "project:read",
] as const;

/** SHA-256 hex of the exact stored UTF-8 content (null → empty string). */
export function computeContentHash(content: string | null | undefined): string {
  return createHash("sha256").update(content ?? "", "utf8").digest("hex");
}

/** The Document fields needed to snapshot and reference a run's input. */
export interface SnapshotDocumentShape {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  version: number;
  title: string;
  type: string;
  content: string | null;
}

/**
 * Append an immutable DocumentVersion snapshot. `documentUuid` is stored as a
 * weak scalar (no Prisma relation/cascade) with `documentTitle`/`documentType`/
 * `contentHash` denormalized so the snapshot stays queryable after the source
 * Document row is deleted (tech design §4.2).
 */
export async function snapshotDocument(
  tx: DocumentWorkflowDb,
  document: SnapshotDocumentShape,
  reason: string,
  createdByType: string,
  createdByUuid: string,
): Promise<{ uuid: string; version: number; contentHash: string }> {
  const created = await tx.documentVersion.create({
    data: {
      companyUuid: document.companyUuid,
      projectUuid: document.projectUuid,
      documentUuid: document.uuid,
      documentTitle: document.title,
      documentType: document.type,
      version: document.version,
      content: document.content,
      contentHash: computeContentHash(document.content),
      snapshotReason: reason,
      createdByType,
      createdByUuid,
    },
    select: { uuid: true, version: true, contentHash: true },
  });
  return created;
}

/**
 * Lock the Document row so concurrent start attempts for the same document are
 * serialized. Must be called BEFORE reading the document inside the
 * transaction: under PostgreSQL READ COMMITTED the post-lock read then sees the
 * latest committed version (or no row if a concurrent delete won the lock), and
 * no concurrent delete/update can slip between the existence read and the lock.
 * No rows are locked when the document does not exist — callers verify
 * existence with the post-lock read and reject with "Document not found".
 */
export async function lockDocumentForUpdate(
  tx: DocumentWorkflowDb,
  companyUuid: string,
  documentUuid: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "uuid" FROM "Document" WHERE "uuid" = ${documentUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
}

/** Lock a workflow run row inside a transaction (serializes transitions). */
export async function lockRunForUpdate(
  tx: DocumentWorkflowDb,
  companyUuid: string,
  runUuid: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "uuid" FROM "DocumentWorkflowRun" WHERE "uuid" = ${runUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
}

/**
 * True when a non-terminal run already exists for (company, project, document).
 * Always scoped by `companyUuid` for multi-tenancy and to use the leading
 * column of the `(companyUuid, documentUuid, status)` index.
 */
export async function hasActiveRun(
  tx: DocumentWorkflowDb,
  companyUuid: string,
  projectUuid: string,
  documentUuid: string,
): Promise<boolean> {
  // A document is busy when it is the primary document of an active run OR it
  // is attached as an additional input document of an active multi-doc bundle.
  const active = await tx.documentWorkflowRun.findFirst({
    where: {
      companyUuid,
      projectUuid,
      status: { in: [...ACTIVE_RUN_STATUSES] },
      OR: [
        { documentUuid },
        { inputDocumentUuids: { has: documentUuid } },
      ],
    },
    select: { uuid: true },
  });
  return active !== null;
}

export interface StartDocumentWorkflowRunParams {
  companyUuid: string;
  /** Project scope; required for full start-policy validation. */
  projectUuid?: string;
  /** Primary document for the run (receives the input snapshot). */
  documentUuid: string;
  /**
   * Optional additional documents in a multi-document bundle. Additive and
   * backward compatible: the primary document stays `documentUuid`; every UUID
   * here is validated for company/project scope and active-run guard before the
   * run is created (no partial start).
   */
  inputDocumentUuids?: string[];
  surveyScope: string; // document_only | document_and_code
  assigneeType: string; // agent | agent_instance (v1 rejects user/null)
  assigneeUuid: string;
  cwdSource?: string | null; // registered_instance | project_fixed
  cwdHost?: string | null;
  runtimeCwd?: string | null;
  repoScanConfig?: Prisma.InputJsonValue | null;
  createdByType: string; // user | agent
  createdByUuid: string;
  /** Caller auth context — enables caller project-access validation. */
  auth?: AuthContext;
  /** User whose project-fixed cwd preference applies (caller user or agent owner). */
  actorUserUuid?: string | null;
  /** Force the full start policy (enablement/capabilities/cwd) inside the tx. */
  validateStartPolicy?: boolean;
}

export interface DocumentWorkflowRunResult {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  documentUuid: string;
  workflowType: string;
  status: string;
  surveyScope: string;
  assigneeType: string;
  assigneeUuid: string;
  inputDocumentVersion: number;
  inputDocumentVersionUuid: string;
  inputContentHash: string;
  /** Additional bundle document UUIDs (never includes the primary document). */
  inputDocumentUuids: string[];
  cwdSource?: string | null;
  cwdHost?: string | null;
  runtimeCwd?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ResolvedAssignee {
  agentUuid: string;
  agent: {
    uuid: string;
    roles: string[];
    permissions: string[];
    ownerUuid: string | null;
  };
  instance?: { uuid: string; host: string; cwd: string | null };
}

/**
 * Resolve a run/idea-style polymorphic assignee (agent | agent_instance) to the
 * owning agent. Throws for `user` / unsupported types (v1 is agent-owned).
 */
export async function resolveWorkflowAssignee(
  db: DocumentWorkflowDb,
  companyUuid: string,
  assigneeType: string,
  assigneeUuid: string,
): Promise<ResolvedAssignee> {
  if (assigneeType === "user" || assigneeType === "null" || !assigneeType) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "Document workflow runs require an agent assignee; assigneeType=user is not supported",
      400,
    );
  }
  if (assigneeType === "agent_instance") {
    const instance = await db.agentInstance.findFirst({
      where: { uuid: assigneeUuid, companyUuid },
      select: { uuid: true, agentUuid: true, host: true, cwd: true },
    });
    if (!instance) {
      throw new ApiError("VALIDATION_ERROR", "Agent instance not found", 400);
    }
    const agent = await db.agent.findFirst({
      where: { uuid: instance.agentUuid, companyUuid },
      select: { uuid: true, roles: true, permissions: true, ownerUuid: true },
    });
    if (!agent) {
      throw new ApiError("VALIDATION_ERROR", "Assignee agent not found", 400);
    }
    return {
      agentUuid: agent.uuid,
      agent,
      instance: { uuid: instance.uuid, host: instance.host, cwd: instance.cwd ?? null },
    };
  }
  if (assigneeType !== "agent") {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Unsupported assigneeType '${assigneeType}'; expected agent or agent_instance`,
      400,
    );
  }
  const agent = await db.agent.findFirst({
    where: { uuid: assigneeUuid, companyUuid },
    select: { uuid: true, roles: true, permissions: true, ownerUuid: true },
  });
  if (!agent) {
    throw new ApiError("VALIDATION_ERROR", "Assignee agent not found", 400);
  }
  return { agentUuid: agent.uuid, agent };
}

/** Resolve the agent UUID owning a run assignee (used by MCP ownership checks). */
export async function resolveRunOwnerAgentUuid(
  companyUuid: string,
  run: { assigneeType: string; assigneeUuid: string },
  db: Pick<typeof prisma, "agentInstance"> = prisma,
): Promise<string | null> {
  if (run.assigneeType === "agent") return run.assigneeUuid;
  if (run.assigneeType === "agent_instance") {
    const instance = await db.agentInstance.findFirst({
      where: { uuid: run.assigneeUuid, companyUuid },
      select: { agentUuid: true },
    });
    return instance?.agentUuid ?? null;
  }
  return null;
}

/** True when the actor is the owning agent of the run's assignee. */
export async function isRunAssignedToAgent(
  companyUuid: string,
  run: { assigneeType: string; assigneeUuid: string },
  actorUuid: string,
): Promise<boolean> {
  const owner = await resolveRunOwnerAgentUuid(companyUuid, run);
  return owner !== null && owner === actorUuid;
}

/**
 * Agent candidate for the document-first "Implement document" dialog.
 *
 * UI-only read model: exposes each selectable agent's effective permissions,
 * the missing orchestrator permission bits, and whether it can edit the
 * project. This lets the dialog explain why an agent is ineligible instead of
 * only hiding it behind a server-side 403 after submission.
 */
export interface WorkflowOrchestratorCandidate {
  uuid: string;
  name: string;
  roles: string[];
  effectivePermissions: string[];
  missingPermissions: string[];
  hasProjectAccess: boolean;
  eligible: boolean;
}

/**
 * List agents that can be chosen as a document workflow orchestrator.
 *
 * Scoped to the caller's own agents when `ownerUuid` is supplied (mirrors the
 * existing assignment modals). Every candidate is evaluated against the same
 * capability + project-access contract `validateStartPolicy` enforces.
 */
export async function listWorkflowOrchestratorCandidates(params: {
  companyUuid: string;
  projectUuid: string;
  ownerUuid?: string | null;
}): Promise<WorkflowOrchestratorCandidate[]> {
  const agents = await prisma.agent.findMany({
    where: {
      companyUuid: params.companyUuid,
      ...(params.ownerUuid ? { ownerUuid: params.ownerUuid } : {}),
    },
    select: { uuid: true, name: true, roles: true, permissions: true },
    orderBy: { name: "asc" },
  });
  return Promise.all(
    agents.map(async (agent) => {
      const effective = computeEffectivePermissions(agent.roles, agent.permissions);
      const effectivePermissions = Array.from(effective).sort();
      const missingPermissions = REQUIRED_ORCHESTRATOR_PERMISSIONS.filter(
        (permission) => !effective.has(permission as never),
      );
      const hasProjectAccess = await canActorAccessProject(
        params.companyUuid,
        { type: "agent", uuid: agent.uuid },
        params.projectUuid,
        "editor",
      );
      return {
        uuid: agent.uuid,
        name: agent.name,
        roles: agent.roles,
        effectivePermissions,
        missingPermissions,
        hasProjectAccess,
        eligible: missingPermissions.length === 0 && hasProjectAccess,
      };
    }),
  );
}

/** Resolved assignee display + presence metadata for the workflow panel. */
export interface DocumentWorkflowAssigneeView {
  assigneeType: string;
  assigneeUuid: string;
  agentUuid: string | null;
  agentName: string | null;
  displayName: string;
  host: string | null;
  cwd: string | null;
  online: boolean;
}

/**
 * Resolve the run's assignee to a displayable agent/instance with live presence.
 * `agent_instance` resolves to its owning agent (never presented as a bare UUID);
 * presence is derived from the daemon connection registry's effective status.
 *
 * Bare `agent` runs pinned with `cwdSource=project_fixed` only count as online
 * when an effective online daemon connection matches both the pinned `cwdHost`
 * and `runtimeCwd`. Unpinned bare agents (missing pin fields or another source)
 * keep the existing any-online fallback, and `agent_instance` behavior is
 * unchanged.
 */
export async function resolveDocumentWorkflowAssigneeView(
  companyUuid: string,
  run: {
    assigneeType: string;
    assigneeUuid: string;
    cwdSource?: string | null;
    cwdHost?: string | null;
    runtimeCwd?: string | null;
  },
): Promise<DocumentWorkflowAssigneeView> {
  const agentUuid = await resolveRunOwnerAgentUuid(companyUuid, run);
  let host: string | null = null;
  let cwd: string | null = null;
  let instanceUuid: string | null = null;
  if (run.assigneeType === "agent_instance") {
    const instance = await prisma.agentInstance.findFirst({
      where: { uuid: run.assigneeUuid, companyUuid },
      select: { uuid: true, host: true, cwd: true },
    });
    instanceUuid = instance?.uuid ?? null;
    host = instance?.host ?? null;
    cwd = instance?.cwd ?? null;
  }
  const agent = agentUuid
    ? await prisma.agent.findFirst({
        where: { uuid: agentUuid, companyUuid },
        select: { name: true },
      })
    : null;
  const connections = agentUuid
    ? await listConnectionsForAgent(companyUuid, agentUuid)
    : [];
  const onlineConnections = connections.filter((c) => c.effectiveStatus === "online");
  const projectFixedPin =
    run.assigneeType === "agent" &&
    run.cwdSource === "project_fixed" &&
    typeof run.cwdHost === "string" &&
    run.cwdHost.length > 0 &&
    typeof run.runtimeCwd === "string" &&
    run.runtimeCwd.length > 0
      ? { host: run.cwdHost, cwd: run.runtimeCwd }
      : null;
  const online =
    run.assigneeType === "agent_instance"
      ? onlineConnections.some(
          (c) =>
            (instanceUuid !== null && c.agentInstanceUuid === instanceUuid) ||
            (!instanceUuid && host !== null && c.host === host && c.cwd === cwd),
        )
      : projectFixedPin
        ? onlineConnections.some(
            (c) => c.host === projectFixedPin.host && c.cwd === projectFixedPin.cwd,
          )
        : onlineConnections.length > 0;
  const agentName = agent?.name ?? null;
  return {
    assigneeType: run.assigneeType,
    assigneeUuid: run.assigneeUuid,
    agentUuid,
    agentName,
    displayName:
      run.assigneeType === "agent_instance"
        ? `${agentName ?? "Agent"}${host ? ` · ${host}` : ""}${cwd ? ` · ${cwd}` : ""}`
        : agentName ?? "Agent",
    host,
    cwd,
    online,
  };
}

/**
 * Validate the full start policy inside the caller's transaction.
 *
 * The legacy project-level `documentFirstEnabled` capability gate is removed:
 * document-first runs are available to any project for actors holding the
 * existing document/project permissions (permission-based availability).
 * - project exists in the caller's company;
 * - assignee is an agent/agent_instance with the required 7 orchestrator
 *   capabilities and project editor access;
 * - document_and_code resolves a HARD execution target (explicit registered
 *   instance or project-fixed cwd) that is ready with host+cwd non-null — an
 *   `unconfigured` online-first connection is never accepted.
 *
 * ---
 * Kiểm tra toàn bộ policy bắt đầu run trong transaction của caller.
 *
 * Gate capability cấp project `documentFirstEnabled` đã được gỡ bỏ: run
 * document-first khả dụng với mọi project nếu actor có quyền document/project
 * hiện có (khả dụng theo quyền).
 * - Project tồn tại trong cùng company;
 * - Assignee là agent/agent_instance có đủ 7 quyền orchestrator bắt buộc và
 *   quyền project editor;
 * - `document_and_code` phải resolve được execution target cứng (instance đã
 *   đăng ký hoặc cwd cố định của project) ở trạng thái ready với host+cwd.
 */
export async function validateStartPolicy(
  tx: DocumentWorkflowDb,
  params: StartDocumentWorkflowRunParams,
  document: Pick<SnapshotDocumentShape, "projectUuid">,
): Promise<{
  assignee: ResolvedAssignee;
  cwdSource: string | null;
  cwdHost: string | null;
  runtimeCwd: string | null;
}> {
  const projectUuid = params.projectUuid ?? document.projectUuid;

  // Deprecated `Project.documentFirstEnabled` is intentionally not selected:
  // it is no longer a start gate (kept in DB only for schema compatibility).
  const project = await tx.project.findFirst({
    where: { uuid: projectUuid, companyUuid: params.companyUuid },
    select: { uuid: true },
  });
  if (!project) {
    throw new ApiError("NOT_FOUND", "Project not found", 404);
  }

  const assignee = await resolveWorkflowAssignee(
    tx,
    params.companyUuid,
    params.assigneeType,
    params.assigneeUuid,
  );

  const effective = computeEffectivePermissions(assignee.agent.roles, assignee.agent.permissions);
  const missing = REQUIRED_ORCHESTRATOR_PERMISSIONS.filter((p) => !effective.has(p as never));
  if (missing.length > 0) {
    throw new ApiError(
      "FORBIDDEN",
      `Assignee agent is missing required orchestrator permissions: ${missing.join(", ")}`,
      403,
    );
  }

  const hasProjectAccess = await canActorAccessProject(
    params.companyUuid,
    { type: "agent", uuid: assignee.agentUuid },
    projectUuid,
    "editor",
  );
  if (!hasProjectAccess) {
    throw new ApiError(
      "FORBIDDEN",
      "Assignee agent does not have access to this project",
      403,
    );
  }

  let cwdSource: string | null = null;
  let cwdHost: string | null = null;
  let runtimeCwd: string | null = null;

  if (params.surveyScope === "document_and_code") {
    const actorUserUuid = params.actorUserUuid ?? assignee.agent.ownerUuid ?? "";
    const target = params.assigneeType === "agent_instance"
      ? await resolveProjectAgentCwdTarget({
          companyUuid: params.companyUuid,
          actorUserUuid,
          projectUuid,
          agentUuid: assignee.agent.uuid,
          registeredInstanceUuid: params.assigneeUuid,
          registeredSource: "registered_instance",
        })
      : await resolveProjectAgentCwdTarget({
          companyUuid: params.companyUuid,
          actorUserUuid,
          projectUuid,
          agentUuid: assignee.agent.uuid,
        });

    const hardCwd =
      (target.source === "registered_instance" || target.source === "project_fixed") &&
      target.availability === "ready" &&
      !!target.host &&
      !!target.cwd;
    if (!hardCwd) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "document_and_code requires an online execution target with a resolved host and cwd (explicit agent instance or project-fixed cwd); configure a target or use document_only",
        400,
      );
    }
    cwdSource = target.source;
    cwdHost = target.host;
    runtimeCwd = target.cwd;
  }

  return { assignee, cwdSource, cwdHost, runtimeCwd };
}

/**
 * Validate run configuration (caller access, orchestrator permissions/project
 * scope, cwd policy) WITHOUT materializing any document or starting a run.
 * Used by the Start A Feature popup so validation failures never leave orphan
 * documents behind.
 */
export async function validateDocumentWorkflowStartConfig(params: {
  companyUuid: string;
  projectUuid: string;
  surveyScope: string;
  assigneeType: string;
  assigneeUuid: string;
  auth?: AuthContext;
  actorUserUuid?: string | null;
}): Promise<void> {
  if (!isValidSurveyScope(params.surveyScope)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Invalid surveyScope '${params.surveyScope}'; expected document_only or document_and_code`,
      400,
    );
  }
  if (params.assigneeType === "user" || !params.assigneeType) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "Document workflow runs require an agent assignee; assigneeType=user is not supported",
      400,
    );
  }
  if (params.auth) {
    if (params.auth.companyUuid !== params.companyUuid) {
      throw new ApiError("FORBIDDEN", "Access denied", 403);
    }
    const access = await computeProjectAccess(params.auth, params.projectUuid);
    if (!access.project || access.level === "none") {
      throw new ProjectNotFoundError("project");
    }
    if (!levelAtLeast(access.level, "editor")) {
      throw new ApiError("FORBIDDEN", "Insufficient project access", 403);
    }
  }
  await validateStartPolicy(
    prisma as unknown as DocumentWorkflowDb,
    {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      documentUuid: "",
      surveyScope: params.surveyScope,
      assigneeType: params.assigneeType,
      assigneeUuid: params.assigneeUuid,
      createdByType: "user",
      createdByUuid: "",
      auth: params.auth,
      actorUserUuid: params.actorUserUuid,
    },
    { projectUuid: params.projectUuid },
  );
}

/**
 * Validate a bundle of EXISTING documents before any new seed document is
 * materialized: every document must exist in the company/project and have no
 * active workflow run. Rejection names the offending document.
 */
export async function validateWorkflowInputDocuments(params: {
  companyUuid: string;
  projectUuid: string;
  documentUuids: string[];
}): Promise<void> {
  const seen = new Set<string>();
  for (const rawUuid of params.documentUuids) {
    const documentUuid = rawUuid?.trim?.();
    if (!documentUuid || seen.has(documentUuid)) continue;
    seen.add(documentUuid);
    const document = await prisma.document.findFirst({
      where: { uuid: documentUuid, companyUuid: params.companyUuid },
      select: { uuid: true, projectUuid: true, title: true },
    });
    if (!document || document.projectUuid !== params.projectUuid) {
      throw new ApiError(
        "NOT_FOUND",
        `Input document not found: ${documentUuid}`,
        404,
      );
    }
    if (
      await hasActiveRun(
        prisma as unknown as DocumentWorkflowDb,
        params.companyUuid,
        params.projectUuid,
        document.uuid,
      )
    ) {
      throw new ApiError(
        "CONFLICT",
        `An active document workflow run already exists for document "${document.title}" (${document.uuid})`,
        409,
      );
    }
  }
}

/**
 * List project documents for the Document-first start popup picker, flagging
 * documents that already have an active workflow run so the UI can lock them.
 */
export async function listProjectDocumentsWithActiveRun(params: {
  companyUuid: string;
  projectUuid: string;
  limit?: number;
}): Promise<Array<{
  uuid: string;
  title: string;
  type: string;
  updatedAt: Date;
  hasActiveRun: boolean;
}>> {
  const documents = await prisma.document.findMany({
    where: { companyUuid: params.companyUuid, projectUuid: params.projectUuid },
    orderBy: { updatedAt: "desc" },
    take: params.limit ?? 200,
    select: { uuid: true, title: true, type: true, updatedAt: true },
  });
  if (documents.length === 0) return [];
  const documentUuids = documents.map((doc) => doc.uuid);
  const activeRuns = await prisma.documentWorkflowRun.findMany({
    where: {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      status: { in: [...ACTIVE_RUN_STATUSES] },
      OR: [
        { documentUuid: { in: documentUuids } },
        { inputDocumentUuids: { hasSome: documentUuids } },
      ],
    },
    select: { documentUuid: true, inputDocumentUuids: true },
  });
  const active = new Set<string>();
  for (const run of activeRuns) {
    active.add(run.documentUuid);
    for (const attachedUuid of run.inputDocumentUuids ?? []) active.add(attachedUuid);
  }
  return documents.map((doc) => ({
    ...doc,
    hasActiveRun: active.has(doc.uuid),
  }));
}

/**
 * Start a document-first workflow run for a document.
 *
 * Serializes concurrent starts with a Document row lock, then rejects when a
 * non-terminal run already exists for the same document. A done/cancelled run
 * does not block a new run. Always appends a `survey_input` DocumentVersion
 * snapshot and references it as the run's immutable input (tech design §D4).
 *
 * When called with `projectUuid` / `auth` / `validateStartPolicy` the full
 * start policy (orchestrator capabilities, project access, cwd resolution) is
 * validated before the transaction; project-level enablement is always on.
 *
 * ---
 * Bắt đầu run document-first cho một document. Không còn kiểm tra
 * `Project.documentFirstEnabled`; quyền và policy orchestrator vẫn được
 * enforce đầy đủ.
 */
export async function startDocumentWorkflowRun(
  params: StartDocumentWorkflowRunParams,
): Promise<DocumentWorkflowRunResult> {
  if (!isValidSurveyScope(params.surveyScope)) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Invalid surveyScope '${params.surveyScope}'; expected document_only or document_and_code`,
      400,
    );
  }
  // Always reject a human run assignee, even on the low-level primitive.
  if (params.assigneeType === "user" || !params.assigneeType) {
    throw new ApiError(
      "VALIDATION_ERROR",
      "Document workflow runs require an agent assignee; assigneeType=user is not supported",
      400,
    );
  }

  const extraInputDocumentUuids = Array.from(
    new Set(
      (params.inputDocumentUuids ?? [])
        .map((uuid) => (typeof uuid === "string" ? uuid.trim() : ""))
        .filter((uuid) => uuid.length > 0 && uuid !== params.documentUuid),
    ),
  );
  // Lock/read primary first, then extras in deterministic order to avoid
  // deadlocks between concurrent bundle starts.
  const bundleDocumentUuids = [params.documentUuid, ...extraInputDocumentUuids];

  const shouldValidate =
    params.validateStartPolicy === true ||
    params.projectUuid !== undefined ||
    params.auth !== undefined;

  if (params.auth) {
    if (params.auth.companyUuid !== params.companyUuid) {
      throw new ApiError("FORBIDDEN", "Access denied", 403);
    }
    const targetProject = params.projectUuid;
    if (targetProject) {
      const access = await computeProjectAccess(params.auth, targetProject);
      if (!access.project || access.level === "none") {
        throw new ProjectNotFoundError("project");
      }
      if (!levelAtLeast(access.level, "editor")) {
        throw new ApiError("FORBIDDEN", "Insufficient project access", 403);
      }
    }
  }

  // Full start-policy validation runs BEFORE the transaction: project access
  // and cwd resolution consult other tables/connections and must never execute
  // while the document row lock transaction is open (avoids deadlocks on
  // single-connection engines such as PGlite / tight pools).
  let validatedCwd: { cwdSource: string | null; cwdHost: string | null; runtimeCwd: string | null } | null = null;
  if (shouldValidate) {
    const preDocument = await prisma.document.findFirst({
      where: { uuid: params.documentUuid, companyUuid: params.companyUuid },
    });
    if (!preDocument) {
      throw new ApiError("NOT_FOUND", "Document not found", 404);
    }
    if (params.projectUuid && preDocument.projectUuid !== params.projectUuid) {
      throw new ApiError("VALIDATION_ERROR", "Document does not belong to the specified project", 400);
    }
    validatedCwd = await validateStartPolicy(prisma as unknown as DocumentWorkflowDb, params, preDocument);
  }

  return prisma.$transaction(async (tx) => {
    // Serialize concurrent starts for EVERY document in the bundle BEFORE
    // reading them, so existence/content reads and active-run checks happen
    // under the row locks. Validate all documents first; create nothing until
    // every document passes (no partial start).
    const lockOrder = [...new Set(bundleDocumentUuids)].sort();
    for (const bundleDocumentUuid of lockOrder) {
      await lockDocumentForUpdate(tx, params.companyUuid, bundleDocumentUuid);
    }

    const documentsByUuid = new Map<string, SnapshotDocumentShape>();
    for (const bundleDocumentUuid of bundleDocumentUuids) {
      const found = await tx.document.findFirst({
        where: { uuid: bundleDocumentUuid, companyUuid: params.companyUuid },
      });
      const isPrimary = bundleDocumentUuid === params.documentUuid;
      if (!found) {
        throw new ApiError(
          "NOT_FOUND",
          isPrimary ? "Document not found" : `Input document not found: ${bundleDocumentUuid}`,
          404,
        );
      }
      if (params.projectUuid && found.projectUuid !== params.projectUuid) {
        throw new ApiError(
          "VALIDATION_ERROR",
          isPrimary
            ? "Document does not belong to the specified project"
            : `Input document does not belong to the specified project: ${bundleDocumentUuid}`,
          400,
        );
      }
      documentsByUuid.set(bundleDocumentUuid, found);
    }

    for (const bundleDocumentUuid of bundleDocumentUuids) {
      const bundleDocument = documentsByUuid.get(bundleDocumentUuid)!;
      const isPrimary = bundleDocumentUuid === params.documentUuid;
      if (
        await hasActiveRun(
          tx,
          params.companyUuid,
          bundleDocument.projectUuid,
          bundleDocumentUuid,
        )
      ) {
        throw new ApiError(
          "CONFLICT",
          isPrimary
            ? "An active document workflow run already exists for this document"
            : `An active document workflow run already exists for document "${bundleDocument.title}" (${bundleDocument.uuid})`,
          409,
        );
      }
    }

    const document = documentsByUuid.get(params.documentUuid)!;

    const cwdSource = validatedCwd ? validatedCwd.cwdSource : (params.cwdSource ?? null);
    const cwdHost = validatedCwd ? validatedCwd.cwdHost : (params.cwdHost ?? null);
    const runtimeCwd = validatedCwd ? validatedCwd.runtimeCwd : (params.runtimeCwd ?? null);

    const snapshot = await snapshotDocument(
      tx,
      document,
      "survey_input",
      params.createdByType,
      params.createdByUuid,
    );

    return tx.documentWorkflowRun.create({
      data: {
        companyUuid: params.companyUuid,
        projectUuid: document.projectUuid,
        documentUuid: params.documentUuid,
        workflowType: DOCUMENT_WORKFLOW_TYPE,
        status: "surveying",
        surveyScope: params.surveyScope,
        assigneeType: params.assigneeType,
        assigneeUuid: params.assigneeUuid,
        cwdSource,
        cwdHost,
        runtimeCwd,
        repoScanConfig: params.repoScanConfig ?? Prisma.JsonNull,
        inputDocumentVersion: snapshot.version,
        inputDocumentVersionUuid: snapshot.uuid,
        inputContentHash: snapshot.contentHash,
        inputDocumentUuids: extraInputDocumentUuids,
        createdByType: params.createdByType,
        createdByUuid: params.createdByUuid,
      },
      select: {
        uuid: true,
        companyUuid: true,
        projectUuid: true,
        documentUuid: true,
        workflowType: true,
        status: true,
        surveyScope: true,
        assigneeType: true,
        assigneeUuid: true,
        cwdSource: true,
        cwdHost: true,
        runtimeCwd: true,
        inputDocumentVersion: true,
        inputDocumentVersionUuid: true,
        inputContentHash: true,
        inputDocumentUuids: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  });
}

// ===== Activity / realtime helpers =====

export interface RunActivityOptions {
  companyUuid: string;
  projectUuid: string;
  runUuid: string;
  actorType: string;
  actorUuid: string;
  action: string;
  value?: unknown;
}

/** Emit a run-scoped Activity (drives notifications/wakes via listener). */
export async function recordRunActivity(opts: RunActivityOptions): Promise<void> {
  await activityService.createActivity({
    companyUuid: opts.companyUuid,
    projectUuid: opts.projectUuid,
    targetType: "document_workflow_run",
    targetUuid: opts.runUuid,
    actorType: opts.actorType,
    actorUuid: opts.actorUuid,
    action: opts.action,
    value: opts.value,
  });
}

function emitRunChange(companyUuid: string, projectUuid: string, runUuid: string, actorUuid?: string): void {
  try {
    eventBus.emitChange({
      companyUuid,
      projectUuid,
      entityType: "document_workflow_run",
      entityUuid: runUuid,
      action: "updated",
      actorUuid,
    });
  } catch {
    // Realtime fan-out is best-effort; the DB transition is the source of truth.
  }
}

/**
 * Create an activity inside the current transaction when supported, or fall back
 * to the plain activity chokepoint (for test doubles / drivers that provide only
 * createActivity). Returns a publish callback to run AFTER commit.
 */
async function createRunActivityInTx(
  tx: DocumentWorkflowDb,
  params: {
    companyUuid: string;
    projectUuid: string;
    targetType: "document_workflow_run";
    targetUuid: string;
    actorType: string;
    actorUuid: string;
    action: string;
    value?: unknown;
  },
): Promise<{ publish: () => Promise<void> | void }> {
  const svc = activityService as unknown as {
    createActivityInTx?: (tx: unknown, p: typeof params) => Promise<{ publish: () => void }>;
    createActivity: (p: typeof params) => Promise<unknown>;
  };
  if (typeof svc.createActivityInTx === "function") {
    const created = await svc.createActivityInTx(tx as never, params);
    return { publish: created?.publish ?? (() => {}) };
  }
  return {
    publish: async () => {
      await svc.createActivity(params);
    },
  };
}

// ===== Run detail / query =====

export interface DocumentWorkflowSnapshot {
  uuid: string;
  documentUuid: string;
  documentTitle: string;
  documentType: string;
  version: number;
  content: string | null;
  contentHash: string;
  snapshotReason: string;
  createdByType: string;
  createdByUuid: string;
  createdAt: Date;
}

export interface DocumentWorkflowRunDetail {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  documentUuid: string;
  workflowType: string;
  status: string;
  surveyScope: string;
  repoScanConfig: unknown;
  assigneeType: string;
  assigneeUuid: string;
  cwdSource: string | null;
  cwdHost: string | null;
  runtimeCwd: string | null;
  inputDocumentVersion: number;
  inputDocumentVersionUuid: string;
  inputContentHash: string;
  inputDocumentUuids: string[];
  normalizedDocumentVersion: number | null;
  normalizedDocumentVersionUuid: string | null;
  surveyFindings: unknown;
  surveyReport: string | null;
  repoSnapshot: unknown;
  proposalUuid: string | null;
  surveyReviewedByUuid: string | null;
  surveyReviewedAt: Date | null;
  surveyReviewNote: string | null;
  revisionCount: number;
  failureReason: string | null;
  cancelledByUuid: string | null;
  cancelledAt: Date | null;
  createdByType: string;
  createdByUuid: string;
  createdAt: Date;
  updatedAt: Date;
  inputSnapshot: DocumentWorkflowSnapshot | null;
  normalizedSnapshot: DocumentWorkflowSnapshot | null;
  currentDocument: {
    uuid: string;
    title: string;
    type: string;
    version: number;
    contentHash: string;
    divergedFromNormalized: boolean;
  } | null;
}

async function loadSnapshotByRef(
  companyUuid: string,
  run: { projectUuid: string; documentUuid: string },
  ref: { uuid?: string | null; version?: number | null },
): Promise<DocumentWorkflowSnapshot | null> {
  if (!ref.uuid && (ref.version == null)) return null;
  const snap = ref.uuid
    ? await prisma.documentVersion.findFirst({
        where: { uuid: ref.uuid, companyUuid, projectUuid: run.projectUuid },
      })
    : await prisma.documentVersion.findFirst({
        where: {
          companyUuid,
          projectUuid: run.projectUuid,
          documentUuid: run.documentUuid,
          version: ref.version as number,
        },
        orderBy: { createdAt: "desc" },
      });
  if (!snap) return null;
  return {
    uuid: snap.uuid,
    documentUuid: snap.documentUuid,
    documentTitle: snap.documentTitle,
    documentType: snap.documentType,
    version: snap.version,
    content: snap.content,
    contentHash: snap.contentHash,
    snapshotReason: snap.snapshotReason,
    createdByType: snap.createdByType,
    createdByUuid: snap.createdByUuid,
    createdAt: snap.createdAt,
  };
}

/**
 * Get a run with its bound input/normalized DocumentVersion snapshots (content +
 * metadata) for review/detail. Company-scoped; returns null when not found.
 */
export async function getDocumentWorkflowRun(params: {
  companyUuid: string;
  runUuid: string;
  projectUuid?: string;
}): Promise<DocumentWorkflowRunDetail | null> {
  const where: Record<string, unknown> = {
    uuid: params.runUuid,
    companyUuid: params.companyUuid,
  };
  if (params.projectUuid) where.projectUuid = params.projectUuid;
  const run = await prisma.documentWorkflowRun.findFirst({
    where: where as never,
  });
  if (!run) return null;

  const [inputSnapshot, normalizedSnapshot, currentDoc] = await Promise.all([
    loadSnapshotByRef(params.companyUuid, run, {
      uuid: run.inputDocumentVersionUuid,
      version: run.inputDocumentVersion,
    }),
    run.normalizedDocumentVersionUuid || run.normalizedDocumentVersion != null
      ? loadSnapshotByRef(params.companyUuid, run, {
          uuid: run.normalizedDocumentVersionUuid,
          version: run.normalizedDocumentVersion,
        })
      : Promise.resolve(null),
    prisma.document.findFirst({
      where: { uuid: run.documentUuid, companyUuid: params.companyUuid },
      select: { uuid: true, title: true, type: true, version: true, content: true },
    }),
  ]);

  const currentDocument = currentDoc
    ? (() => {
        const contentHash = computeContentHash(currentDoc.content);
        const normalizedVersion = normalizedSnapshot?.version ?? run.normalizedDocumentVersion;
        const hasNormalizedBinding = normalizedVersion != null || normalizedSnapshot != null;
        // Divergence must catch both versioned edits and in-place edits (REST
        // PATCH without incrementVersion, or a type-only change) that leave the
        // Document's version unchanged but alter the bound snapshot content/type.
        const divergedFromNormalized =
          hasNormalizedBinding &&
          ((normalizedVersion != null && currentDoc.version !== normalizedVersion) ||
            (normalizedSnapshot != null &&
              (contentHash !== normalizedSnapshot.contentHash ||
                currentDoc.type !== normalizedSnapshot.documentType)));
        return {
          uuid: currentDoc.uuid,
          title: currentDoc.title,
          type: currentDoc.type,
          version: currentDoc.version,
          contentHash,
          divergedFromNormalized,
        };
      })()
    : null;

  return {
    ...(run as unknown as Omit<DocumentWorkflowRunDetail, "inputSnapshot" | "normalizedSnapshot" | "currentDocument">),
    inputSnapshot,
    normalizedSnapshot,
    currentDocument,
  };
}

/** Active run (if any) else the latest run for a document, with snapshots. */
export async function getCurrentDocumentWorkflowRun(params: {
  companyUuid: string;
  projectUuid?: string;
  documentUuid: string;
}): Promise<DocumentWorkflowRunDetail | null> {
  const baseWhere = {
    companyUuid: params.companyUuid,
    ...(params.projectUuid ? { projectUuid: params.projectUuid } : {}),
    documentUuid: params.documentUuid,
  };
  const active = await prisma.documentWorkflowRun.findFirst({
    where: { ...baseWhere, status: { in: [...ACTIVE_RUN_STATUSES] } },
    orderBy: { updatedAt: "desc" },
    select: { uuid: true, projectUuid: true },
  });
  let runUuid = active?.uuid;
  let projectUuid = active?.projectUuid ?? params.projectUuid;
  if (!runUuid) {
    const latest = await prisma.documentWorkflowRun.findFirst({
      where: baseWhere,
      orderBy: { createdAt: "desc" },
      select: { uuid: true, projectUuid: true },
    });
    runUuid = latest?.uuid;
    projectUuid = latest?.projectUuid ?? projectUuid;
  }
  if (!runUuid) return null;
  return getDocumentWorkflowRun({
    companyUuid: params.companyUuid,
    runUuid,
    projectUuid,
  });
}

/** List runs for a project (optionally one document), newest first. */
export async function listDocumentWorkflowRuns(params: {
  companyUuid: string;
  projectUuid?: string;
  documentUuid?: string;
  status?: string;
}) {
  return prisma.documentWorkflowRun.findMany({
    where: {
      companyUuid: params.companyUuid,
      ...(params.projectUuid ? { projectUuid: params.projectUuid } : {}),
      ...(params.documentUuid ? { documentUuid: params.documentUuid } : {}),
      ...(params.status ? { status: params.status } : {}),
    },
    orderBy: { createdAt: "desc" },
  });
}

export interface ActiveDocumentWorkflowRunSummary {
  uuid: string;
  projectUuid: string;
  documentUuid: string;
  documentTitle: string | null;
  documentType: string | null;
  status: string;
  surveyScope: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * List active (non-terminal) document workflow runs for a project, newest
 * updated first, enriched with the current document title/type for overview
 * cards. Returns an empty list when the project has no active runs.
 */
export async function listActiveRunsByProject(params: {
  companyUuid: string;
  projectUuid: string;
}): Promise<ActiveDocumentWorkflowRunSummary[]> {
  const runs = await prisma.documentWorkflowRun.findMany({
    where: {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      status: { in: [...ACTIVE_RUN_STATUSES] },
    },
    orderBy: { updatedAt: "desc" },
    select: {
      uuid: true,
      projectUuid: true,
      documentUuid: true,
      status: true,
      surveyScope: true,
      createdAt: true,
      updatedAt: true,
    },
  });
  if (runs.length === 0) return [];

  const documentUuids = [...new Set(runs.map((run) => run.documentUuid))];
  const documents = await prisma.document.findMany({
    where: {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      uuid: { in: documentUuids },
    },
    select: { uuid: true, title: true, type: true },
  });
  const byUuid = new Map(documents.map((doc) => [doc.uuid, doc]));
  return runs.map((run) => {
    const doc = byUuid.get(run.documentUuid);
    return {
      ...run,
      documentTitle: doc?.title ?? null,
      documentType: doc?.type ?? null,
    };
  });
}

// ===== Start wrapper (emits activity/SSE) =====

export async function startDocumentWorkflow(params: {
  companyUuid: string;
  projectUuid?: string;
  documentUuid: string;
  inputDocumentUuids?: string[];
  surveyScope: string;
  assigneeType: string;
  assigneeUuid: string;
  repoScanConfig?: Record<string, unknown> | null;
  auth?: AuthContext;
  actorUserUuid?: string | null;
  createdByType: string;
  createdByUuid: string;
}): Promise<DocumentWorkflowRunDetail> {
  const run = await startDocumentWorkflowRun({
    companyUuid: params.companyUuid,
    projectUuid: params.projectUuid,
    documentUuid: params.documentUuid,
    inputDocumentUuids: params.inputDocumentUuids,
    surveyScope: params.surveyScope,
    assigneeType: params.assigneeType,
    assigneeUuid: params.assigneeUuid,
    repoScanConfig: params.repoScanConfig as Prisma.InputJsonValue | null | undefined,
    auth: params.auth,
    actorUserUuid: params.actorUserUuid,
    createdByType: params.createdByType,
    createdByUuid: params.createdByUuid,
    validateStartPolicy: true,
  });

  await recordRunActivity({
    companyUuid: run.companyUuid,
    projectUuid: run.projectUuid,
    runUuid: run.uuid,
    actorType: params.createdByType,
    actorUuid: params.createdByUuid,
    action: "document_workflow_survey_requested",
    value: {
      surveyScope: run.surveyScope,
      inputDocumentVersion: run.inputDocumentVersion,
      inputDocumentVersionUuid: run.inputDocumentVersionUuid,
      inputDocumentUuids: run.inputDocumentUuids ?? [],
      cwdSource: run.cwdSource ?? null,
      cwdHost: run.cwdHost ?? null,
      runtimeCwd: run.runtimeCwd ?? null,
    },
  });
  emitRunChange(run.companyUuid, run.projectUuid, run.uuid, params.createdByUuid);

  const detail = await getDocumentWorkflowRun({
    companyUuid: params.companyUuid,
    runUuid: run.uuid,
    projectUuid: run.projectUuid,
  });
  return detail ?? ({ ...run, inputSnapshot: null, normalizedSnapshot: null, currentDocument: null } as DocumentWorkflowRunDetail);
}

/**
 * Record agent-attested survey artifacts (structured findings, survey report,
 * repo scan attestation). Only the owning agent assignee; only while surveying
 * or clarifying.
 */
export async function recordDocumentSurvey(params: {
  companyUuid: string;
  runUuid: string;
  actorUuid: string;
  findings?: unknown;
  surveyReport?: string | null;
  repoSnapshot?: unknown;
}): Promise<DocumentWorkflowRunDetail> {
  const updated = await prisma.$transaction(async (tx) => {
    await lockRunForUpdate(tx, params.companyUuid, params.runUuid);
    const run = await tx.documentWorkflowRun.findFirst({
      where: { uuid: params.runUuid, companyUuid: params.companyUuid },
    });
    if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
    const ownerAgentUuid = await resolveRunOwnerAgentUuid(params.companyUuid, run, tx as never);
    if (!ownerAgentUuid || ownerAgentUuid !== params.actorUuid) {
      throw new ApiError(
        "FORBIDDEN",
        "Only the assigned agent can perform this document workflow action",
        403,
      );
    }
    if (run.status !== "surveying" && run.status !== "clarifying") {
      throw new ApiError(
        "INVALID_STATUS_TRANSITION",
        `Cannot update survey in status '${run.status}'; run must be surveying or clarifying`,
        400,
      );
    }

    const data: Record<string, unknown> = {};
    if (params.findings !== undefined) {
      data.surveyFindings = params.findings === null ? Prisma.JsonNull : (params.findings as Prisma.InputJsonValue);
    }
    if (params.surveyReport !== undefined) data.surveyReport = params.surveyReport;
    if (params.repoSnapshot !== undefined) {
      data.repoSnapshot = params.repoSnapshot === null ? Prisma.JsonNull : (params.repoSnapshot as Prisma.InputJsonValue);
    }

    if (Object.keys(data).length === 0) return { run, changed: false };
    await tx.documentWorkflowRun.update({
      where: { uuid: run.uuid },
      data: data as never,
    });
    return { run, changed: true };
  });

  if (updated.changed) {
    emitRunChange(
      updated.run.companyUuid,
      updated.run.projectUuid,
      updated.run.uuid,
      params.actorUuid,
    );
  }

  return (await getDocumentWorkflowRun({
    companyUuid: params.companyUuid,
    runUuid: params.runUuid,
  }))!;
}

/** Alias kept descriptive for callers: record survey findings/report/attestation. */
export const updateDocumentWorkflowSurvey = recordDocumentSurvey;

/**
 * Submit the normalized survey: requires a valid design Document type
 * (`tech_design` | `spec`), a non-empty survey report, and no pending-answer
 * conflict elaboration round. Always appends a fresh `normalized_output`
 * DocumentVersion snapshot and transitions surveying -> survey_review.
 */
export async function submitDocumentSurvey(params: {
  companyUuid: string;
  runUuid: string;
  actorUuid: string;
  actorType?: string;
}): Promise<DocumentWorkflowRunDetail> {
  const actorType = params.actorType ?? "agent";
  const result = await prisma.$transaction(async (tx) => {
    await lockRunForUpdate(tx, params.companyUuid, params.runUuid);
    const run = await tx.documentWorkflowRun.findFirst({
      where: { uuid: params.runUuid, companyUuid: params.companyUuid },
    });
    if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);

    const ownerAgentUuid = await resolveRunOwnerAgentUuid(params.companyUuid, run, tx as never);
    if (!ownerAgentUuid || ownerAgentUuid !== params.actorUuid) {
      throw new ApiError(
        "FORBIDDEN",
        "Only the assigned agent can perform this document workflow action",
        403,
      );
    }

    if (run.status !== "surveying") {
      throw new ApiError(
        "INVALID_STATUS_TRANSITION",
        `Cannot submit survey from status '${run.status}'; run must be surveying`,
        400,
      );
    }

    const pendingRound = tx.elaborationRound?.findFirst
      ? await tx.elaborationRound.findFirst({
          where: {
            companyUuid: params.companyUuid,
            targetType: "document_workflow_run",
            targetUuid: run.uuid,
            status: "pending_answers",
          },
          select: { uuid: true },
        })
      : null;
    if (pendingRound) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Cannot submit survey while a conflict elaboration round has unanswered required questions",
        400,
      );
    }

    if (!run.surveyReport || !run.surveyReport.trim()) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Cannot submit survey: surveyReport is required",
        400,
      );
    }

    const document = await tx.document.findFirst({
      where: { uuid: run.documentUuid, companyUuid: params.companyUuid },
    });
    if (!document) {
      throw new ApiError("NOT_FOUND", "Document not found", 404);
    }
    if (document.type !== "tech_design" && document.type !== "spec") {
      throw new ApiError(
        "VALIDATION_ERROR",
        `Normalized document type must be tech_design or spec (got '${document.type}')`,
        400,
      );
    }

    // Always append a normalized_output snapshot for the captured version.
    const snapshot = await snapshotDocument(
      tx,
      document,
      "normalized_output",
      actorType,
      params.actorUuid,
    );

    const updated = await tx.documentWorkflowRun.update({
      where: { uuid: run.uuid },
      data: {
        status: "survey_review",
        normalizedDocumentVersion: snapshot.version,
        normalizedDocumentVersionUuid: snapshot.uuid,
      },
    });

    const { publish } = await createRunActivityInTx(tx as never, {
      companyUuid: run.companyUuid,
      projectUuid: run.projectUuid,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      actorType,
      actorUuid: params.actorUuid,
      action: "document_workflow_survey_submitted",
      value: {
        normalizedDocumentVersion: snapshot.version,
        normalizedDocumentVersionUuid: snapshot.uuid,
        normalizedDocumentType: document.type,
      },
    });

    return { updated, publish };
  });

  await result.publish();
  emitRunChange(params.companyUuid, result.updated.projectUuid, params.runUuid, params.actorUuid);
  return (await getDocumentWorkflowRun({
    companyUuid: params.companyUuid,
    runUuid: params.runUuid,
  }))!;
}

/** Human gate: approve survey (survey_review -> planning). Human-only. */
export async function approveDocumentSurvey(params: {
  companyUuid: string;
  runUuid: string;
  actorUuid: string;
  actorType: string;
  note?: string | null;
}): Promise<DocumentWorkflowRunDetail> {
  if (params.actorType === "agent") {
    throw new ApiError(
      "FORBIDDEN",
      "Only a human editor/admin can approve the survey",
      403,
    );
  }

  const result = await prisma.$transaction(async (tx) => {
    await lockRunForUpdate(tx, params.companyUuid, params.runUuid);
    const run = await tx.documentWorkflowRun.findFirst({
      where: { uuid: params.runUuid, companyUuid: params.companyUuid },
    });
    if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
    if (run.status !== "survey_review") {
      throw new ApiError(
        "INVALID_STATUS_TRANSITION",
        `Cannot approve survey from status '${run.status}'; run must be survey_review`,
        400,
      );
    }
    if (!run.normalizedDocumentVersionUuid || run.normalizedDocumentVersion == null) {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Cannot approve survey without a normalized document snapshot",
        400,
      );
    }

    const updated = await tx.documentWorkflowRun.update({
      where: { uuid: run.uuid },
      data: {
        status: "planning",
        surveyReviewedByUuid: params.actorUuid,
        surveyReviewedAt: new Date(),
        surveyReviewNote: params.note ?? null,
      },
    });

    const { publish } = await createRunActivityInTx(tx as never, {
      companyUuid: run.companyUuid,
      projectUuid: run.projectUuid,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      actorType: params.actorType,
      actorUuid: params.actorUuid,
      action: "document_workflow_survey_approved",
      value: {
        ...(params.note ? { note: params.note } : {}),
        normalizedDocumentVersion: run.normalizedDocumentVersion,
        normalizedDocumentVersionUuid: run.normalizedDocumentVersionUuid,
      },
    });
    return { updated, publish };
  });

  await result.publish();
  emitRunChange(params.companyUuid, result.updated.projectUuid, params.runUuid, params.actorUuid);
  return (await getDocumentWorkflowRun({
    companyUuid: params.companyUuid,
    runUuid: params.runUuid,
  }))!;
}

/** Human gate: request changes (survey_review -> surveying, revisionCount++). */
export async function requestDocumentSurveyChanges(params: {
  companyUuid: string;
  runUuid: string;
  actorUuid: string;
  actorType: string;
  note: string;
}): Promise<DocumentWorkflowRunDetail> {
  if (params.actorType === "agent") {
    throw new ApiError(
      "FORBIDDEN",
      "Only a human editor/admin can request survey changes",
      403,
    );
  }
  if (!params.note || !params.note.trim()) {
    throw new ApiError("VALIDATION_ERROR", "A review note is required when requesting changes", 400);
  }
  const note = params.note.trim();

  const result = await prisma.$transaction(async (tx) => {
    await lockRunForUpdate(tx, params.companyUuid, params.runUuid);
    const run = await tx.documentWorkflowRun.findFirst({
      where: { uuid: params.runUuid, companyUuid: params.companyUuid },
    });
    if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
    if (run.status !== "survey_review") {
      throw new ApiError(
        "INVALID_STATUS_TRANSITION",
        `Cannot request changes from status '${run.status}'; run must be survey_review`,
        400,
      );
    }

    const updated = await tx.documentWorkflowRun.update({
      where: { uuid: run.uuid },
      data: {
        status: "surveying",
        surveyReviewedByUuid: params.actorUuid,
        surveyReviewedAt: new Date(),
        surveyReviewNote: note,
        revisionCount: { increment: 1 },
      },
    });

    const { publish } = await createRunActivityInTx(tx as never, {
      companyUuid: run.companyUuid,
      projectUuid: run.projectUuid,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      actorType: params.actorType,
      actorUuid: params.actorUuid,
      action: "document_workflow_changes_requested",
      value: { note, revisionCount: run.revisionCount + 1 },
    });
    return { updated, publish };
  });

  await result.publish();
  emitRunChange(params.companyUuid, result.updated.projectUuid, params.runUuid, params.actorUuid);
  return (await getDocumentWorkflowRun({
    companyUuid: params.companyUuid,
    runUuid: params.runUuid,
  }))!;
}

/** Cancel a non-terminal run (terminal-control decision; never closes tasks). */
export async function cancelDocumentWorkflowRun(params: {
  companyUuid: string;
  runUuid: string;
  actorUuid: string;
  actorType: string;
  reason?: string | null;
  confirm?: boolean;
}): Promise<DocumentWorkflowRunDetail> {
  const result = await prisma.$transaction(async (tx) => {
    await lockRunForUpdate(tx, params.companyUuid, params.runUuid);
    const run = await tx.documentWorkflowRun.findFirst({
      where: { uuid: params.runUuid, companyUuid: params.companyUuid },
    });
    if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
    if (isTerminalRunStatus(run.status)) {
      throw new ApiError(
        "INVALID_STATUS_TRANSITION",
        `Cannot cancel a terminal document workflow run (status '${run.status}')`,
        400,
      );
    }

    // Manual cancel during implementation/verification must be explicit when
    // materialized tasks are still open; cancel never closes/deletes them.
    if (
      (run.status === "implementing" || run.status === "verifying") &&
      params.confirm !== true
    ) {
      const linkedProposal = run.proposalUuid && tx.proposal?.findFirst
        ? await tx.proposal.findFirst({
            where: { uuid: run.proposalUuid, companyUuid: params.companyUuid },
            select: { uuid: true, status: true },
          })
        : null;
      if (linkedProposal && tx.task?.count) {
        const openTasks = await tx.task.count({
          where: {
            companyUuid: params.companyUuid,
            proposalUuid: linkedProposal.uuid,
            status: { notIn: ["done", "closed"] },
          },
        });
        if (openTasks > 0) {
          throw new ApiError(
            "CONFIRMATION_REQUIRED",
            "Cancelling now leaves materialized tasks untouched and open. Tasks already materialized are not closed; revoke the proposal first if you intend to roll back the plan. Re-submit cancel with confirm=true to proceed.",
            409,
          );
        }
      }
    }

    const updated = await tx.documentWorkflowRun.update({
      where: { uuid: run.uuid },
      data: {
        status: "cancelled",
        failureReason: params.reason ?? null,
        cancelledByUuid: params.actorUuid,
        cancelledAt: new Date(),
      },
    });

    const { publish } = await createRunActivityInTx(tx as never, {
      companyUuid: run.companyUuid,
      projectUuid: run.projectUuid,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      actorType: params.actorType,
      actorUuid: params.actorUuid,
      action: "document_workflow_cancelled",
      value: {
        reason: params.reason ?? null,
        previousStatus: run.status,
      },
    });
    return { updated, publish };
  });

  await result.publish();
  emitRunChange(params.companyUuid, result.updated.projectUuid, params.runUuid, params.actorUuid);
  return (await getDocumentWorkflowRun({
    companyUuid: params.companyUuid,
    runUuid: params.runUuid,
  }))!;
}

/**
 * Transaction-aware document-delete hook shared by manual deleteDocument and
 * proposal revoke bulk-delete: every non-terminal run referencing a deleted
 * document becomes cancelled with failureReason='document_deleted'. Returns
 * the cancelled run descriptors so the caller can emit audit activity after
 * commit. Snapshots are untouched (DocumentVersion has no cascade on document).
 */
export async function handleDocumentsDeleted(
  tx: DocumentWorkflowDb,
  documentUuids: string[],
  actor: {
    companyUuid?: string;
    actorUuid?: string;
    actorType?: string;
    // Tolerate callers passing the AuthContext-like {uuid, type} shape.
    uuid?: string;
    type?: string;
  },
): Promise<Array<{ uuid: string; companyUuid: string; projectUuid: string; documentUuid: string }>> {
  if (documentUuids.length === 0) return [];
  const runModel = (tx as unknown as { documentWorkflowRun?: DocumentWorkflowDb["documentWorkflowRun"] }).documentWorkflowRun;
  if (!runModel || typeof runModel.updateMany !== "function") return [];
  const actorUuid = actor.actorUuid ?? actor.uuid ?? "";
  const actorType = actor.actorType ?? actor.type ?? "user";

  const where: Record<string, unknown> = {
    documentUuid: { in: documentUuids },
    status: { in: [...ACTIVE_RUN_STATUSES] },
  };
  if (actor.companyUuid) where.companyUuid = actor.companyUuid;

  let active: Array<{ uuid: string; companyUuid: string; projectUuid: string; documentUuid: string }> = [];
  if (typeof runModel.findMany === "function") {
    active = await runModel.findMany({
      where: where as never,
      select: { uuid: true, companyUuid: true, projectUuid: true, documentUuid: true },
    });
    if (active.length === 0) return [];
  }

  const updateWhere: Record<string, unknown> = { ...where };
  if (active.length > 0) {
    updateWhere.uuid = { in: active.map((r) => r.uuid) };
    delete updateWhere.documentUuid;
  }
  await runModel.updateMany({
    where: updateWhere as never,
    data: {
      status: "cancelled",
      failureReason: "document_deleted",
      cancelledByUuid: actorUuid,
      cancelledAt: new Date(),
    },
  });
  void actorType;
  return active;
}

/** Emit document_workflow_cancelled activities for runs cancelled by delete. */
export async function publishDocumentDeletedCancellations(
  cancelledRuns: Array<{ uuid: string; companyUuid: string; projectUuid: string; documentUuid: string }>,
  actor: { actorUuid: string; actorType?: string },
): Promise<void> {
  for (const run of cancelledRuns) {
    try {
      await recordRunActivity({
        companyUuid: run.companyUuid,
        projectUuid: run.projectUuid,
        runUuid: run.uuid,
        actorType: actor.actorType ?? "user",
        actorUuid: actor.actorUuid,
        action: "document_workflow_cancelled",
        value: { reason: "document_deleted", previousStatus: "active", documentUuid: run.documentUuid },
      });
      emitRunChange(run.companyUuid, run.projectUuid, run.uuid, actor.actorUuid);
    } catch {
      // Audit fan-out best-effort; the cancellation itself already committed.
    }
  }
}

// ===== Elaboration hooks =====

/**
 * Start a conflict-elaboration round on a document workflow run. Enforces that
 * the caller is the owning agent assignee, the run is surveying, and that at
 * most one pending_answers round exists per run. Transitions surveying ->
 * clarifying in the same transaction.
 */
export async function startDocumentWorkflowElaboration(params: {
  companyUuid: string;
  runUuid: string;
  actorUuid: string;
  actorType: string;
  depth: "minimal" | "standard" | "comprehensive";
  questions: Array<{
    id: string;
    text: string;
    category: string;
    options: Array<{ id: string; label: string; description?: string }>;
    required?: boolean;
  }>;
}): Promise<{
  uuid: string;
  roundNumber: number;
  status: string;
  targetType: string;
  targetUuid: string;
  runUuid: string;
  isAppended: boolean;
  createdBy: { type: string; uuid: string };
  validatedAt: string | null;
  createdAt: string;
  questions: Array<Record<string, unknown>>;
}> {
  // Validate question format via the shared validator (dynamic import avoids
  // circular dependency: elaboration.service imports these hooks).
  const { validateQuestionsFormat, formatRoundResponse } = await import("@/services/elaboration.service");
  validateQuestionsFormat(params.questions as never);

  const result = await prisma.$transaction(async (tx) => {
    await lockRunForUpdate(tx, params.companyUuid, params.runUuid);
    const run = await tx.documentWorkflowRun.findFirst({
      where: { uuid: params.runUuid, companyUuid: params.companyUuid },
    });
    if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);

    const ownerAgentUuid = await resolveRunOwnerAgentUuid(params.companyUuid, run, tx as never);
    if (!ownerAgentUuid || ownerAgentUuid !== params.actorUuid) {
      throw new ApiError(
        "FORBIDDEN",
        "Only the assigned agent can start document workflow elaboration",
        403,
      );
    }
    if (run.status !== "surveying") {
      throw new ApiError(
        "INVALID_STATUS_TRANSITION",
        `Cannot start elaboration from status '${run.status}'; run must be surveying`,
        400,
      );
    }

    const pending = await tx.elaborationRound.findFirst({
      where: {
        companyUuid: params.companyUuid,
        targetType: "document_workflow_run",
        targetUuid: run.uuid,
        status: "pending_answers",
      },
      select: { uuid: true },
    });
    if (pending) {
      throw new ApiError(
        "CONFLICT",
        "A conflict elaboration round is already pending for this document workflow run",
        409,
      );
    }

    const existingRounds = await tx.elaborationRound.count({
      where: {
        companyUuid: params.companyUuid,
        targetType: "document_workflow_run",
        targetUuid: run.uuid,
      },
    });
    const roundNumber = existingRounds + 1;
    if (roundNumber > 10) {
      throw new ApiError("VALIDATION_ERROR", "Maximum 10 elaboration rounds per document workflow run", 400);
    }

    const created = await tx.elaborationRound.create({
      data: {
        companyUuid: params.companyUuid,
        ideaUuid: null,
        targetType: "document_workflow_run",
        targetUuid: run.uuid,
        roundNumber,
        status: "pending_answers",
        isAppended: false,
        createdByType: params.actorType,
        createdByUuid: params.actorUuid,
        questions: {
          create: params.questions.map((q) => ({
            questionId: q.id,
            text: q.text,
            category: q.category,
            options: JSON.parse(JSON.stringify(q.options)),
            required: q.required ?? true,
          })),
        },
      },
    });

    const round = await tx.elaborationRound.findUniqueOrThrow({
      where: { uuid: created.uuid },
      include: { questions: true },
    });

    await tx.documentWorkflowRun.update({
      where: { uuid: run.uuid },
      data: { status: "clarifying" },
    });

    const { publish } = await createRunActivityInTx(tx as never, {
      companyUuid: run.companyUuid,
      projectUuid: run.projectUuid,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
      actorType: params.actorType,
      actorUuid: params.actorUuid,
      action: "document_workflow_elaboration_requested",
      value: { depth: params.depth, questionCount: params.questions.length, roundNumber },
    });
    return { run, round, publish };
  });

  await result.publish();
  emitRunChange(params.companyUuid, result.run.projectUuid, params.runUuid, params.actorUuid);
  const formatted = formatRoundResponse(result.round as never) as unknown as Record<string, unknown>;
  return {
    ...formatted,
    targetType: "document_workflow_run",
    targetUuid: params.runUuid,
    runUuid: params.runUuid,
  } as never;
}

/**
 * Answer a document workflow elaboration round. Shares the atomic transaction
 * contract: question updates + round status + run clarifying -> surveying +
 * audit activity all commit together. Only the final required answer triggers
 * the resume transition + wake, guarded by locked row and conditional update so
 * concurrent races cannot emit duplicate wakes.
 */
export async function answerDocumentWorkflowElaboration(params: {
  companyUuid: string;
  runUuid: string;
  roundUuid?: string;
  actorUuid: string;
  actorType: string;
  answers: Array<{ questionId: string; selectedOptionId: string | null; customText: string | null }>;
}): Promise<Record<string, unknown>> {
  const { formatRoundResponse } = await import("@/services/elaboration.service");

  const result = await prisma.$transaction(async (tx) => {
    await lockRunForUpdate(tx, params.companyUuid, params.runUuid);
    const run = await tx.documentWorkflowRun.findFirst({
      where: { uuid: params.runUuid, companyUuid: params.companyUuid },
    });
    if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
    if (run.status !== "clarifying") {
      throw new ApiError(
        "INVALID_STATUS_TRANSITION",
        `Cannot answer elaboration from run status '${run.status}'; run must be clarifying`,
        400,
      );
    }

    let resolvedRoundUuid = params.roundUuid;
    if (!resolvedRoundUuid) {
      const activeRounds = await tx.elaborationRound.findMany({
        where: {
          companyUuid: params.companyUuid,
          targetType: "document_workflow_run",
          targetUuid: run.uuid,
          status: "pending_answers",
        },
        select: { uuid: true },
      });
      if (activeRounds.length === 0) {
        throw new ApiError("VALIDATION_ERROR", "No active elaboration round to answer", 400);
      }
      if (activeRounds.length > 1) {
        throw new ApiError("VALIDATION_ERROR", "Multiple active rounds; specify roundUuid", 400);
      }
      resolvedRoundUuid = activeRounds[0].uuid;
    }

    const round = await tx.elaborationRound.findFirst({
      where: {
        uuid: resolvedRoundUuid,
        companyUuid: params.companyUuid,
        targetType: "document_workflow_run",
        targetUuid: run.uuid,
      },
      include: { questions: true },
    });
    if (!round) throw new ApiError("NOT_FOUND", "Elaboration round not found", 404);
    if (round.status !== "pending_answers") {
      throw new ApiError(
        "INVALID_STATUS_TRANSITION",
        `Round is '${round.status}', expected 'pending_answers'`,
        400,
      );
    }

    const now = new Date();
    for (const answer of params.answers) {
      const question = round.questions.find((q) => q.questionId === answer.questionId);
      if (!question) {
        throw new ApiError("VALIDATION_ERROR", `Question '${answer.questionId}' not found in round`, 400);
      }
      if (answer.selectedOptionId !== null) {
        const options = question.options as unknown as Array<{ id: string }>;
        if (!options.some((o) => o.id === answer.selectedOptionId)) {
          throw new ApiError(
            "VALIDATION_ERROR",
            `Invalid option '${answer.selectedOptionId}' for question '${answer.questionId}'`,
            400,
          );
        }
      } else if (!answer.customText?.trim()) {
        throw new ApiError(
          "VALIDATION_ERROR",
          `Question '${answer.questionId}': custom text is required when no option is selected`,
          400,
        );
      }
      await tx.elaborationQuestion.update({
        where: { uuid: question.uuid },
        data: {
          selectedOptionId: answer.selectedOptionId,
          customText: answer.customText,
          answeredAt: now,
          answeredByType: params.actorType,
          answeredByUuid: params.actorUuid,
        },
      });
    }

    const updatedQuestions = await tx.elaborationQuestion.findMany({
      where: { roundUuid: round.uuid },
    });
    const required = updatedQuestions.filter((q) => q.required);
    const allRequiredAnswered = required.every((q) => q.answeredAt !== null);

    let resumed = false;
    let publish = () => {};
    if (allRequiredAnswered) {
      const roundUpdate = await tx.elaborationRound.updateMany({
        where: { uuid: round.uuid, status: "pending_answers" },
        data: { status: "answered" },
      });
      if (roundUpdate.count !== 1) {
        throw new ApiError("CONFLICT", "Elaboration round was already answered", 409);
      }
      const runUpdate = await tx.documentWorkflowRun.updateMany({
        where: { uuid: run.uuid, status: "clarifying" },
        data: { status: "surveying" },
      });
      if (runUpdate.count !== 1) {
        throw new ApiError("CONFLICT", "Document workflow run was already resumed", 409);
      }
      const activity = await createRunActivityInTx(tx as never, {
        companyUuid: run.companyUuid,
        projectUuid: run.projectUuid,
        targetType: "document_workflow_run",
        targetUuid: run.uuid,
        actorType: params.actorType,
        actorUuid: params.actorUuid,
        action: "document_workflow_elaboration_answered",
        value: { roundNumber: round.roundNumber, answeredCount: params.answers.length },
      });
      publish = activity.publish;
      resumed = true;
    }

    const updatedRound = await tx.elaborationRound.findUniqueOrThrow({
      where: { uuid: round.uuid },
      include: { questions: true },
    });
    return { run, updatedRound, resumed, publish };
  });

  await result.publish();
  emitRunChange(params.companyUuid, result.run.projectUuid, params.runUuid, params.actorUuid);
  const formatted = formatRoundResponse(result.updatedRound as never) as unknown as Record<string, unknown>;
  return {
    ...formatted,
    targetType: "document_workflow_run",
    targetUuid: params.runUuid,
    runUuid: params.runUuid,
    runStatus: result.resumed ? "surveying" : "clarifying",
  };
}

/** Read all elaboration rounds/questions for a document workflow run. */
export async function getDocumentWorkflowElaboration(params: {
  companyUuid: string;
  runUuid: string;
}): Promise<{
  runUuid: string;
  targetType: string;
  targetUuid: string;
  status: string | null;
  ideaUuid: null;
  depth: null;
  rounds: Array<Record<string, unknown>>;
  summary: {
    totalQuestions: number;
    answeredQuestions: number;
    validatedRounds: number;
    pendingRound: number | null;
  };
}> {
  const { formatRoundResponse } = await import("@/services/elaboration.service");
  const run = await prisma.documentWorkflowRun.findFirst({
    where: { uuid: params.runUuid, companyUuid: params.companyUuid },
    select: { uuid: true, status: true },
  });
  if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);

  const rounds = await prisma.elaborationRound.findMany({
    where: {
      companyUuid: params.companyUuid,
      targetType: "document_workflow_run",
      targetUuid: run.uuid,
    },
    include: { questions: true },
    orderBy: { roundNumber: "asc" },
  });
  const allQuestions = rounds.flatMap((r) => r.questions);
  const answeredQuestions = allQuestions.filter((q) => q.answeredAt !== null);
  const validatedRounds = rounds.filter((r) => r.status !== "pending_answers");
  const pendingRound = rounds.find((r) => r.status === "pending_answers");

  return {
    runUuid: run.uuid,
    targetType: "document_workflow_run",
    targetUuid: run.uuid,
    status: pendingRound ? "pending_answers" : rounds.length > 0 ? "answered" : run.status,
    ideaUuid: null,
    depth: null,
    rounds: rounds.map((r) => ({ ...formatRoundResponse(r as never), targetType: "document_workflow_run", targetUuid: run.uuid })),
    summary: {
      totalQuestions: allQuestions.length,
      answeredQuestions: answeredQuestions.length,
      validatedRounds: validatedRounds.length,
      pendingRound: pendingRound?.roundNumber ?? null,
    },
  };
}

// ===== Proposal lifecycle hooks =====

/**
 * Link a proposal to its run (called by createProposal under the run row lock).
 * Keeps a single active proposal rule enforced at the service boundary.
 */
export async function linkProposalToRun(
  tx: DocumentWorkflowDb,
  params: { companyUuid: string; runUuid: string; proposalUuid: string },
): Promise<void> {
  await tx.documentWorkflowRun.update({
    where: { uuid: params.runUuid },
    data: { proposalUuid: params.proposalUuid },
  });
}

/** Emit a document workflow activity for proposal lifecycle transitions. */
export async function recordProposalWorkflowActivity(params: {
  companyUuid: string;
  projectUuid: string;
  runUuid: string;
  actorType: string;
  actorUuid: string;
  action:
    | "document_workflow_proposal_submitted"
    | "document_workflow_proposal_rejected"
    | "document_workflow_proposal_revoked"
    | "document_workflow_proposal_closed"
    | "document_workflow_implementation_started";
  value?: unknown;
}): Promise<void> {
  await recordRunActivity({
    companyUuid: params.companyUuid,
    projectUuid: params.projectUuid,
    runUuid: params.runUuid,
    actorType: params.actorType,
    actorUuid: params.actorUuid,
    action: params.action,
    value: params.value,
  });
  emitRunChange(params.companyUuid, params.projectUuid, params.runUuid, params.actorUuid);
}

// ===== Task rollup projector =====

/**
 * Project linked-proposal task statuses onto the run:
 *  - implementing -> verifying when no executable task remains and some task is to_verify;
 *  - verifying -> implementing when a task is reopened (executable task exists);
 *  - implementing/verifying -> done when at least one materialized task exists and all
 *    are done/closed;
 *  - no-op when the linked proposal is not approved (e.g. tasks just closed by revoke)
 *    or the run is terminal (cancelled/done) — task completion cannot resurrect a run.
 */
export async function projectDocumentWorkflowTaskRollup(taskUuid: string): Promise<void> {
  const task = await prisma.task.findFirst({
    where: { uuid: taskUuid },
    select: { companyUuid: true, proposalUuid: true },
  });
  if (!task?.proposalUuid) return;

  const proposal = await prisma.proposal.findFirst({
    where: { uuid: task.proposalUuid, companyUuid: task.companyUuid },
    select: {
      uuid: true,
      status: true,
      workflowType: true,
      documentWorkflowRunUuid: true,
      projectUuid: true,
    },
  });
  if (
    !proposal ||
    proposal.status !== "approved" ||
    proposal.workflowType !== DOCUMENT_WORKFLOW_TYPE ||
    !proposal.documentWorkflowRunUuid
  ) {
    return;
  }

  const run = await prisma.documentWorkflowRun.findFirst({
    where: { uuid: proposal.documentWorkflowRunUuid, companyUuid: task.companyUuid },
    select: { uuid: true, status: true, companyUuid: true, projectUuid: true, proposalUuid: true },
  });
  if (!run || isTerminalRunStatus(run.status)) return;
  if (run.status !== "implementing" && run.status !== "verifying") return;

  const activeStatuses = new Set(["open", "assigned", "in_progress"]);

  const updated = await prisma.$transaction(async (tx) => {
    await lockRunForUpdate(tx, run.companyUuid, run.uuid);
    const current = await tx.documentWorkflowRun.findFirst({
      where: { uuid: run.uuid, companyUuid: run.companyUuid },
      select: { status: true },
    });
    if (!current || (current.status !== "implementing" && current.status !== "verifying")) return null;
    // Re-check linked proposal is still approved inside the lock (revoke race).
    const stillApproved = await tx.proposal.findFirst({
      where: { uuid: proposal.uuid, companyUuid: run.companyUuid, status: "approved" },
      select: { uuid: true },
    });
    if (!stillApproved) return null;

    // Re-read task statuses under the run lock so concurrent verify/reopen
    // transitions cannot drive a transition from a stale pre-lock snapshot.
    const tasks = await tx.task.findMany({
      where: { companyUuid: run.companyUuid, proposalUuid: proposal.uuid },
      select: { uuid: true, status: true },
    });
    if (tasks.length === 0) return null;
    const hasExecutable = tasks.some((t) => activeStatuses.has(t.status));
    const hasToVerify = tasks.some((t) => t.status === "to_verify");
    const allTerminal = tasks.every((t) => t.status === "done" || t.status === "closed");

    let nextStatus: string | null = null;
    if (allTerminal) {
      nextStatus = "done";
    } else if (current.status === "implementing" && !hasExecutable && hasToVerify) {
      nextStatus = "verifying";
    } else if (current.status === "verifying" && hasExecutable) {
      nextStatus = "implementing";
    }
    if (!nextStatus || current.status === nextStatus) return null;

    await tx.documentWorkflowRun.update({
      where: { uuid: run.uuid },
      data: { status: nextStatus },
    });
    if (nextStatus === "done") {
      const activity = await createRunActivityInTx(tx as never, {
        companyUuid: run.companyUuid,
        projectUuid: run.projectUuid,
        targetType: "document_workflow_run",
        targetUuid: run.uuid,
        actorType: "system",
        actorUuid: "",
        action: "document_workflow_done",
        value: { proposalUuid: proposal.uuid },
      });
      return { publish: activity.publish };
    }
    return { publish: () => {} };
  });

  if (!updated) return;
  await updated.publish();
  emitRunChange(run.companyUuid, run.projectUuid, run.uuid);
}


// ===== Additive export aliases (readable names for callers/tests) =====

export const recordSurveyFindings = recordDocumentSurvey;
export const submitSurvey = submitDocumentSurvey;
export const approveSurvey = approveDocumentSurvey;
export const requestSurveyChanges = requestDocumentSurveyChanges;
export const cancelRun = cancelDocumentWorkflowRun;
export const getRun = getDocumentWorkflowRun;
export const projectTaskRollup = projectDocumentWorkflowTaskRollup;
