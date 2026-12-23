// src/services/proposal.service.ts
// Proposal Service Layer (ARCHITECTURE.md §3.1 Service Layer)
// UUID-Based Architecture: All operations use UUIDs
// Container Model: Proposal contains documentDrafts and taskDrafts

import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { isIdeaTeamProductDelegate, projectHasTeams, type IdeaTeamActor } from "./idea-team.service";
import { createActivity } from "./activity.service";
import { Prisma } from "@/generated/prisma/client";
import { formatCreatedBy, formatReview, resolveAssigneeAgentUuid, batchResolveActorIdentities, type ActorIdentityMap } from "@/lib/uuid-resolver";
import { eventBus } from "@/lib/event-bus";
import { accessibleProjectUuids } from "@/services/project-access.service";
import type { AuthContext } from "@/types/auth";
import { createDocumentFromProposal } from "./document.service";
import { createTasksFromProposal } from "./task.service";
import * as documentWorkflowService from "./document-workflow.service";
import { projectCoreStatusChangeIntoWorkflow } from "./workflow-projection.service";
import { ApiError } from "@/lib/api-handler";
import {
  DOCUMENT_TYPE_KEY_REGEX,
  SYSTEM_DOCUMENT_TYPE_KEYS,
  BUILT_IN_DOCUMENT_TYPE_KEYS,
  RESERVED_DOCUMENT_TYPE_KEYS,
  listEffectiveDocumentTypes,
  normalizeDocumentTypeKey,
} from "./document-type.service";
import {
  ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE,
  hasNonEmptyAcceptanceCriteria,
  normalizeAcceptanceCriteria,
} from "@/lib/acceptance-criteria";

type ExtendedTransactionClient = Omit<
  typeof prisma,
  "$connect" | "$disconnect" | "$on" | "$transaction" | "$extends"
>;

// ===== UUID Helper Functions =====

// Ensure DocumentDraft has a UUID
export function ensureDocumentDraftUuid(draft: Omit<DocumentDraft, "uuid"> & { uuid?: string }): DocumentDraft {
  return {
    ...draft,
    uuid: draft.uuid || randomUUID(),
  };
}

// Ensure TaskDraft has a UUID
export function ensureTaskDraftUuid(draft: Omit<TaskDraft, "uuid"> & { uuid?: string }): TaskDraft {
  return {
    ...draft,
    uuid: draft.uuid || randomUUID(),
  };
}

// ===== Type Definitions =====

export interface ProposalListParams {
  companyUuid: string;
  projectUuid: string;
  skip: number;
  take: number;
  status?: string;
}

// Document draft type (with UUID for tracking and modification)
export interface DocumentDraft {
  uuid: string;      // Draft UUID for tracking
  type: string;
  title: string;
  content: string;
}

// Acceptance criteria item (stored in taskDrafts JSON)
export interface AcceptanceCriteriaItem {
  description: string;
  required?: boolean;  // defaults to true
}

// Task draft type (with UUID for tracking and modification)
/**
 * What a task draft is for. Optional on purpose: existing proposals predate the
 * field, so validation treats a missing kind as "unknown" rather than an error.
 * Declared in `@/types/task-draft` so tool schemas can import it without pulling
 * in this service (tests mock the service module).
 */
export { TASK_DRAFT_KINDS };
export type { TaskDraftKind };

import { TASK_DRAFT_KINDS, type TaskDraftKind } from "@/types/task-draft";

export interface TaskDraft {
  uuid: string;      // Draft UUID for tracking
  title: string;
  description?: string;
  storyPoints?: number;
  priority?: string;
  acceptanceCriteria?: string;  // legacy Markdown (read-only, kept for backward-compatible viewing of old data)
  acceptanceCriteriaItems?: AcceptanceCriteriaItem[];  // structured acceptance criteria items (primary format)
  dependsOnDraftUuids?: string[];  // list of dependent taskDraft UUIDs
  kind?: TaskDraftKind;  // optional role of the task; drives the implementation-coverage check
}

// Input types (uuid is optional, will be auto-generated)
export type DocumentDraftInput = Omit<DocumentDraft, "uuid"> & { uuid?: string };
export type TaskDraftInput = Omit<TaskDraft, "uuid"> & { uuid?: string };

export interface ProposalCreateParams {
  companyUuid: string;
  projectUuid: string;
  title: string;
  description?: string | null;
  inputType: string;
  inputUuids: string[];  // UUID array
  documentDrafts?: DocumentDraftInput[];  // Optional: used by frontend, not exposed via MCP
  taskDrafts?: TaskDraftInput[];          // Optional: used by frontend, not exposed via MCP
  createdByUuid: string;
  createdByType?: string;  // agent | user
  /** Optional document-first workflow linkage. */
  workflowType?: string;
  documentWorkflowRunUuid?: string | null;
}

// API response format
export interface ProposalResponse {
  uuid: string;
  title: string;
  description: string | null;
  inputType: string;
  inputUuids: string[];
  workflowType: string;
  documentWorkflowRunUuid: string | null;
  documentDrafts: DocumentDraft[] | null;
  taskDrafts: TaskDraft[] | null;
  status: string;
  project?: { uuid: string; name: string };
  createdBy: { type: string; uuid: string; name: string; avatarSeed?: string | null } | null;
  createdByType: string;
  review: {
    reviewedBy: { type: string; uuid: string; name: string; avatarSeed?: string | null };
    reviewNote: string | null;
    reviewedAt: string | null;
  } | null;
  createdAt: string;
  updatedAt: string;
}

// ===== Section-scoped views (MCP chorus_get_proposal) =====
// The MCP tool slices a proposal into one of these views to avoid returning the
// full document/task draft bodies on every call. See docs: getProposalSection.

export type ProposalSection = "basic" | "documents" | "tasks" | "full";

// Lightweight document-draft index entry — no `content` body.
export interface DocumentDraftIndexEntry {
  uuid: string;
  type: string;
  title: string;
  contentLength: number; // content.length, so callers can gauge cost before drilling in
}

// Lightweight task-draft index entry — no full description / criteria text.
export interface TaskDraftIndexEntry {
  uuid: string;
  title: string;
  kind?: TaskDraftKind;
  priority?: string;
  storyPoints?: number;
  acceptanceCriteriaCount: number; // count of acceptanceCriteriaItems (0 if none)
  dependsOnDraftUuids?: string[]; // preserve the dependency DAG
}

// Proposal metadata shared by every section view (everything except the heavy draft arrays).
export type ProposalMeta = Omit<ProposalResponse, "documentDrafts" | "taskDrafts">;

export interface ProposalBasicResponse extends ProposalMeta {
  section: "basic";
  documentDraftCount: number;
  taskDraftCount: number;
  documentDraftIndex: DocumentDraftIndexEntry[];
  taskDraftIndex: TaskDraftIndexEntry[];
}

export interface ProposalDocumentsResponse extends ProposalMeta {
  section: "documents";
  documentDrafts: DocumentDraft[] | null;
}

export interface ProposalTasksResponse extends ProposalMeta {
  section: "tasks";
  taskDrafts: TaskDraft[] | null;
}

export interface ProposalFullResponse extends ProposalResponse {
  section: "full";
}

export type ProposalSectionResponse =
  | ProposalBasicResponse
  | ProposalDocumentsResponse
  | ProposalTasksResponse
  | ProposalFullResponse;

// ===== Internal Helper Functions =====

// Format a single Proposal into API response format
async function formatProposalResponse(
  proposal: {
    companyUuid: string;
    uuid: string;
    title: string;
    description: string | null;
    inputType: string;
    inputUuids: unknown;  // JSON field - array of UUID strings
    workflowType?: string | null;
    documentWorkflowRunUuid?: string | null;
    documentDrafts: unknown;
    taskDrafts: unknown;
    status: string;
    createdByUuid: string;
    createdByType: string;
    reviewedByUuid: string | null;
    reviewNote: string | null;
    reviewedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    project?: { uuid: string; name: string };
  },
  identities?: ActorIdentityMap,
): Promise<ProposalResponse> {
  const creatorType = proposal.createdByType === "user" ? "user" : "agent";
  const [createdBy, review] = await Promise.all([
    formatCreatedBy(proposal.createdByUuid, creatorType, proposal.companyUuid, identities),
    formatReview(proposal.reviewedByUuid, proposal.reviewNote, proposal.reviewedAt, proposal.companyUuid, identities),
  ]);

  const response: ProposalResponse = {
    uuid: proposal.uuid,
    title: proposal.title,
    description: proposal.description,
    inputType: proposal.inputType,
    inputUuids: proposal.inputUuids as string[],
    workflowType: proposal.workflowType ?? "idea_first",
    documentWorkflowRunUuid: proposal.documentWorkflowRunUuid ?? null,
    documentDrafts: proposal.documentDrafts as DocumentDraft[] | null,
    taskDrafts: proposal.taskDrafts as TaskDraft[] | null,
    status: proposal.status,
    createdBy,
    createdByType: proposal.createdByType,
    review,
    createdAt: proposal.createdAt.toISOString(),
    updatedAt: proposal.updatedAt.toISOString(),
  };

  if (proposal.project) {
    response.project = proposal.project;
  }

  return response;
}

async function formatProposalResponses(
  companyUuid: string,
  proposals: Array<Omit<Parameters<typeof formatProposalResponse>[0], "companyUuid">>,
): Promise<ProposalResponse[]> {
  const actors = proposals.flatMap(proposal => [
    { type: proposal.createdByType === "user" ? "user" : "agent", uuid: proposal.createdByUuid },
    ...(proposal.reviewedByUuid ? [
      { type: "user", uuid: proposal.reviewedByUuid },
      { type: "agent", uuid: proposal.reviewedByUuid },
    ] : []),
  ]);
  const identities = await batchResolveActorIdentities(companyUuid, actors);
  return Promise.all(proposals.map(proposal => formatProposalResponse({ ...proposal, companyUuid }, identities)));
}

// ===== Validation Functions =====

export interface ValidationIssue {
  id: string;       // e.g. "E1", "W2"
  level: "error" | "warning" | "info";
  message: string;  // Human-readable English message
  field?: string;   // Optional: which draft/field has the issue
  params?: Record<string, string>; // Context for localized UI messages
}

/**
 * Return dependency cycles among task drafts, each rendered as "A -> B -> A".
 * Deterministic DFS (draft order), reporting each cycle once.
 */
export function findDependencyCycles(taskDrafts: TaskDraft[]): string[] {
  const byUuid = new Map(taskDrafts.map((d) => [d.uuid, d]));
  const state = new Map<string, "visiting" | "done">();
  const cycles: string[] = [];
  const seen = new Set<string>();

  const visit = (uuid: string, stack: string[]): void => {
    if (state.get(uuid) === "done") return;
    if (state.get(uuid) === "visiting") {
      const from = stack.indexOf(uuid);
      const path = [...stack.slice(from), uuid];
      const key = JSON.stringify([...path].sort());
      if (!seen.has(key)) {
        seen.add(key);
        cycles.push(path.map((id) => byUuid.get(id)?.title ?? id).join(" -> "));
      }
      return;
    }
    state.set(uuid, "visiting");
    const deps = (byUuid.get(uuid)?.dependsOnDraftUuids ?? []).filter((dep) => dep !== uuid && byUuid.has(dep));
    for (const dep of deps) visit(dep, [...stack, uuid]);
    state.set(uuid, "done");
  };

  for (const draft of taskDrafts) visit(draft.uuid, []);
  return cycles;
}

export interface ValidationResult {
  valid: boolean;           // true if no errors
  issues: ValidationIssue[];
}

// ===== Document draft type validation (custom workspace types) =====

interface DraftTypeIssue {
  draft: DocumentDraft;
  key: string;
  message: string;
}

const BUILT_IN_DRAFT_KEY_SET: ReadonlySet<string> = new Set(BUILT_IN_DOCUMENT_TYPE_KEYS);
const SYSTEM_DRAFT_KEY_SET: ReadonlySet<string> = new Set(SYSTEM_DOCUMENT_TYPE_KEYS);
const RESERVED_DRAFT_KEY_SET: ReadonlySet<string> = new Set(RESERVED_DOCUMENT_TYPE_KEYS);

function draftTypeMessage(title: string, key: string, reason: "missing" | "system" | "malformed" | "reserved" | "not_enabled"): string {
  const label = title || "(untitled)";
  switch (reason) {
    case "missing":
      return `Document draft "${label}" is missing a document type`;
    case "system":
      return `Document draft "${label}" uses system-authored document type "${key}", which cannot be used in proposal drafts; choose an enabled workspace document type`;
    case "malformed":
      return `Document draft "${label}" has malformed document type "${key}"; use a built-in type or an enabled custom key matching ^[a-z][a-z0-9_]{0,31}$`;
    case "reserved":
      return `Document draft "${label}" uses reserved document type "${key}"; choose an enabled workspace document type`;
    case "not_enabled":
      return `Document draft "${label}" uses document type "${key}" which is disabled or not registered in workspace Settings; update the draft to an enabled document type from chorus_get_document_types`;
  }
}

/**
 * Find every draft whose type is not a built-in writable type or an enabled
 * custom type in the shared workspace registry. Reads the catalog at
 * most once per operation (and skips the query entirely for built-in-only
 * draft lists).
 */
async function findInvalidDocumentDraftTypes(
  companyUuid: string,
  projectUuid: string,
  drafts: DocumentDraft[],
  client?: unknown,
): Promise<DraftTypeIssue[]> {
  const issues: DraftTypeIssue[] = [];
  const candidates: Array<{ draft: DocumentDraft; key: string }> = [];

  for (const draft of drafts) {
    const key = normalizeDocumentTypeKey(draft.type);
    if (!key) {
      issues.push({ draft, key, message: draftTypeMessage(draft.title, key, "missing") });
      continue;
    }
    if (SYSTEM_DRAFT_KEY_SET.has(key)) {
      issues.push({ draft, key, message: draftTypeMessage(draft.title, key, "system") });
      continue;
    }
    if (BUILT_IN_DRAFT_KEY_SET.has(key)) continue;
    if (!DOCUMENT_TYPE_KEY_REGEX.test(key)) {
      issues.push({ draft, key, message: draftTypeMessage(draft.title, key, "malformed") });
      continue;
    }
    if (RESERVED_DRAFT_KEY_SET.has(key)) {
      issues.push({ draft, key, message: draftTypeMessage(draft.title, key, "reserved") });
      continue;
    }
    candidates.push({ draft, key });
  }

  if (candidates.length > 0) {
    const effective = await listEffectiveDocumentTypes(companyUuid, projectUuid, client as never);
    const enabledCustomKeys = new Set(
      effective.filter((type) => !type.builtIn && type.enabled).map((type) => type.key),
    );
    for (const candidate of candidates) {
      if (!enabledCustomKeys.has(candidate.key)) {
        issues.push({
          draft: candidate.draft,
          key: candidate.key,
          message: draftTypeMessage(candidate.draft.title, candidate.key, "not_enabled"),
        });
      }
    }
  }

  return issues;
}

function throwIfInvalidDraftTypes(issues: DraftTypeIssue[]): void {
  if (issues.length === 0) return;
  throw new ApiError(
    "VALIDATION_ERROR",
    issues.map((issue) => issue.message).join("; "),
    400,
    { issues: issues.map((issue) => ({ draftUuid: issue.draft.uuid, type: issue.key, message: issue.message })) },
  );
}

async function assertDocumentDraftTypesValid(
  companyUuid: string,
  projectUuid: string,
  drafts: DocumentDraft[],
  client?: unknown,
): Promise<void> {
  throwIfInvalidDraftTypes(await findInvalidDocumentDraftTypes(companyUuid, projectUuid, drafts, client));
}

function normalizeDraftType(draft: DocumentDraft): DocumentDraft {
  return { ...draft, type: normalizeDocumentTypeKey(draft.type) };
}

// Validate Proposal completeness before submission
export async function validateProposal(
  companyUuid: string,
  proposalUuid: string
): Promise<ValidationResult> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
  });

  if (!proposal) {
    throw new Error("Proposal not found");
  }

  const issues: ValidationIssue[] = [];
  const documentDrafts = (proposal.documentDrafts as unknown as DocumentDraft[]) || [];
  const taskDrafts = (proposal.taskDrafts as unknown as TaskDraft[]) || [];
  const inputUuids = (proposal.inputUuids as string[]) || [];

  // --- Error Level ---

  // Document-input proposal validation (tech design §6.1 / §D7). A linked
  // document-first run needs a valid normalized design snapshot (tech_design or
  // spec) and acts as the required design artifact in place of a copied draft.
  let linkedDocumentFirst = false;
  if (proposal.inputType === "document") {
    if (proposal.documentWorkflowRunUuid || proposal.workflowType === "document_first") {
      // Linked document-first validation: same-project inputs + approved run +
      // normalized design snapshot.
      const docs = await prisma.document.findMany({
        where: { uuid: { in: inputUuids }, companyUuid },
        select: { uuid: true, projectUuid: true, title: true, version: true },
      });
      for (const inputUuid of inputUuids) {
        const doc = docs.find((d) => d.uuid === inputUuid);
        if (!doc) {
          issues.push({
            id: "E-DOC-INPUT",
            level: "error",
            message: `Input document "${inputUuid}" was not found`,
            field: inputUuid,
            params: { variant: "missing" },
          });
        } else if (doc.projectUuid !== proposal.projectUuid) {
          issues.push({
            id: "E-DOC-PROJECT",
            level: "error",
            message: `Input document "${doc.title}" must belong to the same project as the proposal`,
            field: doc.title,
          });
        }
      }
      const runUuid = proposal.documentWorkflowRunUuid;
      const run = runUuid
        ? await prisma.documentWorkflowRun.findFirst({
            where: { uuid: runUuid, companyUuid },
          })
        : null;
      if (!run) {
        issues.push({
          id: "E-DOC-RUN",
          level: "error",
          message: "Linked document workflow run was not found",
          params: { variant: "not_found" },
        });
      } else if (run.projectUuid !== proposal.projectUuid) {
        issues.push({
          id: "E-DOC-RUN",
          level: "error",
          message: "Linked document workflow run belongs to a different project",
          params: { variant: "project" },
        });
      } else {
        if (!run.surveyReviewedAt || !["planning", "proposal_review", "implementing", "verifying", "done"].includes(run.status)) {
          issues.push({
            id: "E-DOC-SURVEY",
            level: "error",
            message: "Linked document workflow run must have an approved survey before a proposal can be submitted",
          });
        }
        if (!inputUuids.includes(run.documentUuid)) {
          issues.push({
            id: "E-DOC-INPUT",
            level: "error",
            message: "Document-first proposal inputUuids must reference the run's normalized input document",
            field: run.documentUuid,
            params: { variant: "run" },
          });
        }
        const normalizedSnapshot = run.normalizedDocumentVersionUuid
          ? await prisma.documentVersion.findFirst({
              where: { uuid: run.normalizedDocumentVersionUuid, companyUuid },
              select: { uuid: true, version: true, documentType: true, documentUuid: true },
            })
          : null;
        if (
          !normalizedSnapshot ||
          normalizedSnapshot.documentUuid !== run.documentUuid ||
          (run.normalizedDocumentVersion != null && normalizedSnapshot.version !== run.normalizedDocumentVersion) ||
          (normalizedSnapshot.documentType !== "tech_design" && normalizedSnapshot.documentType !== "spec")
        ) {
          issues.push({
            id: "E-DOC-TYPE",
            level: "error",
            message: "Linked document workflow run does not have a valid normalized tech_design/spec snapshot",
          });
        } else {
          linkedDocumentFirst = true;
        }
        const otherActive = await prisma.proposal.findFirst({
          where: {
            companyUuid,
            documentWorkflowRunUuid: run.uuid,
            status: { in: ["draft", "pending", "approved"] },
            NOT: { uuid: proposal.uuid },
          },
          select: { uuid: true },
        });
        if (otherActive) {
          issues.push({
            id: "E-DOC-ACTIVE",
            level: "error",
            message: "Another active proposal already exists for this document workflow run",
          });
        }
      }
    }
  }

  // E1: Must have at least one document draft (any type). For a linked
  // document-first run the normalized input Document snapshot is the required
  // design artifact, so an empty documentDrafts array is valid.
  if (documentDrafts.length === 0 && !linkedDocumentFirst) {
    issues.push({
      id: "E1",
      level: "error",
      message: "Proposal must contain at least one document draft",
    });
  }

  // E2: Every document draft must have content >= 100 characters
  for (const draft of documentDrafts) {
    if (!draft.content || draft.content.length < 100) {
      issues.push({
        id: "E2",
        level: "error",
        message: `Document draft "${draft.title}" must have content with at least 100 characters`,
        field: draft.title,
      });
    }
  }

  // Document draft types must resolve to built-in writable types or enabled
  // custom types in the shared workspace registry. Approval revalidates the same
  // contract so disabling/deleting a type after drafting blocks materialization.
  const draftTypeIssues = await findInvalidDocumentDraftTypes(
    companyUuid,
    proposal.projectUuid,
    documentDrafts,
  );
  for (const issue of draftTypeIssues) {
    issues.push({
      id: "E-DOC-DRAFT-TYPE",
      level: "error",
      message: issue.message,
      field: issue.draft.title,
      params: { draftUuid: issue.draft.uuid, type: issue.key },
    });
  }

  // E3: Must have at least one task draft
  if (taskDrafts.length === 0) {
    issues.push({
      id: "E3",
      level: "error",
      message: "Proposal must contain at least one task draft",
    });
  }

  // E4: inputUuids must be non-empty
  if (inputUuids.length === 0) {
    issues.push({
      id: "E4",
      level: "error",
      message: "Proposal must have at least one input (idea or other source)",
    });
  }

  // E5: All input Ideas must have elaborationStatus === "resolved"
  if (proposal.inputType === "idea" && inputUuids.length > 0) {
    const ideas = await prisma.idea.findMany({
      where: { uuid: { in: inputUuids }, companyUuid },
      select: { uuid: true, title: true, elaborationStatus: true },
    });
    for (const idea of ideas) {
      if (idea.elaborationStatus !== "resolved") {
        issues.push({
          id: "E5",
          level: "error",
          message: `Input idea "${idea.title}" has unresolved elaboration (status: ${idea.elaborationStatus})`,
          field: idea.title,
        });
      }
    }
  }

  // --- Warning Level ---

  // W1: Should have at least one tech_design document draft. A linked
  // document-first run's normalized input snapshot (tech_design/spec) satisfies
  // the design-artifact requirement without duplicating it as a draft.
  if (
    !documentDrafts.some((d) => d.type === "tech_design") &&
    !linkedDocumentFirst
  ) {
    issues.push({
      id: "W1",
      level: "warning",
      message: "Proposal should contain at least one tech design document draft",
    });
  }

  // W2: Every task draft should have a non-empty description
  for (const draft of taskDrafts) {
    if (!draft.description || draft.description.trim().length === 0) {
      issues.push({
        id: "W2",
        level: "warning",
        message: `Task draft "${draft.title}" is missing a description`,
        field: draft.title,
      });
    }
  }

  // E-AC: Every task draft must have structured acceptance criteria items
  for (const draft of taskDrafts) {
    if (!draft.acceptanceCriteriaItems || draft.acceptanceCriteriaItems.length === 0) {
      issues.push({
        id: "E-AC",
        level: "error",
        message: `Task draft "${draft.title}" is missing acceptance criteria (structured items required)`,
        field: draft.title,
      });
    }
  }

  // E-DEP: every declared dependency must resolve inside this proposal. A dangling
  // uuid silently materializes as a task with no blocker, which is how "no
  // implementation task" proposals reached review: the dependency that should have
  // pointed at the missing work pointed nowhere.
  const draftByUuid = new Map(taskDrafts.map((d) => [d.uuid, d]));
  for (const draft of taskDrafts) {
    for (const dep of draft.dependsOnDraftUuids ?? []) {
      if (dep === draft.uuid) {
        issues.push({
          id: "E-DEP-SELF",
          level: "error",
          message: `Task draft "${draft.title}" depends on itself`,
          field: draft.title,
        });
      } else if (!draftByUuid.has(dep)) {
        issues.push({
          id: "E-DEP-UNKNOWN",
          level: "error",
          message: `Task draft "${draft.title}" depends on unknown draft UUID "${dep}" (not in this proposal)`,
          field: draft.title,
        });
      }
    }
  }

  // E-DEP-CYCLE: a cycle can never be materialized into a runnable DAG.
  for (const cycle of findDependencyCycles(taskDrafts)) {
    issues.push({
      id: "E-DEP-CYCLE",
      level: "error",
      message: `Task drafts form a dependency cycle: ${cycle}`,
      params: { cycle },
    });
  }

  // W4: When >= 2 task drafts, at least one should have dependsOnDraftUuids
  if (taskDrafts.length >= 2) {
    const hasDeps = taskDrafts.some(
      (d) => d.dependsOnDraftUuids && d.dependsOnDraftUuids.length > 0
    );
    if (!hasDeps) {
      issues.push({
        id: "W4",
        level: "warning",
        message: "When there are multiple tasks, at least one should declare dependencies",
      });
    }
  }

  // W5: Proposal description should be non-empty
  if (!proposal.description || proposal.description.trim().length === 0) {
    issues.push({
      id: "W5",
      level: "warning",
      message: "Proposal description should not be empty",
    });
  }

  // Kind coverage. There is no other way to tell an implementation task from a
  // verification or docs task: without a declared kind the check cannot run, so it
  // reports that it could not run instead of guessing from titles.
  if (taskDrafts.length > 0) {
    const withKind = taskDrafts.filter((d) => d.kind !== undefined);
    if (withKind.length === 0) {
      issues.push({
        id: "I-KIND",
        level: "info",
        message:
          "No task draft declares a kind; implementation coverage cannot be checked. " +
          `Set kind to one of ${TASK_DRAFT_KINDS.join(", ")} on each task draft.`,
      });
    } else if (!withKind.some((d) => d.kind === "implementation")) {
      issues.push({
        id: "W-IMPL",
        level: "warning",
        message:
          "No task draft is marked kind \"implementation\"; every task declares verification, docs or other work. " +
          "Confirm the implementation work is covered by an existing task before submitting.",
      });
    }
  }

  // --- Info Level ---

  // I1: Every task draft should have priority set
  for (const draft of taskDrafts) {
    if (!draft.priority) {
      issues.push({
        id: "I1",
        level: "info",
        message: `Task draft "${draft.title}" does not have a priority set`,
        field: draft.title,
      });
    }
  }

  // I2: Every task draft should have storyPoints set
  for (const draft of taskDrafts) {
    if (draft.storyPoints == null) {
      issues.push({
        id: "I2",
        level: "info",
        message: `Task draft "${draft.title}" does not have story points set`,
        field: draft.title,
      });
    }
  }

  const hasErrors = issues.some((i) => i.level === "error");
  return {
    valid: !hasErrors,
    issues,
  };
}

// Check if Ideas are already used by other Proposals.
// Only proposals in projects the CALLER can see are considered: a proposal in a
// hidden private project must never surface its uuid or title (private-project
// isolation), even when it references a visible idea.
export async function checkIdeasAvailability(
  auth: AuthContext,
  ideaUuids: string[]
): Promise<{ available: boolean; usedIdeas: { uuid: string; proposalUuid: string; proposalTitle: string }[] }> {
  const visibleProjectUuids = await accessibleProjectUuids(auth);
  // Find visible proposals that use any of the given ideas
  const proposals = await prisma.proposal.findMany({
    where: {
      companyUuid: auth.companyUuid,
      inputType: "idea",
      projectUuid: { in: visibleProjectUuids },
    },
    select: {
      uuid: true,
      title: true,
      inputUuids: true,
    },
  });

  const usedIdeas: { uuid: string; proposalUuid: string; proposalTitle: string }[] = [];

  for (const proposal of proposals) {
    const proposalInputUuids = proposal.inputUuids as string[];
    for (const ideaUuid of ideaUuids) {
      if (proposalInputUuids.includes(ideaUuid)) {
        usedIdeas.push({
          uuid: ideaUuid,
          proposalUuid: proposal.uuid,
          proposalTitle: proposal.title,
        });
      }
    }
  }

  return {
    available: usedIdeas.length === 0,
    usedIdeas,
  };
}

// Check if the current user is the assignee of the Ideas
export async function checkIdeasAssignee(
  companyUuid: string,
  ideaUuids: string[],
  actorUuid: string,
  actorType: string
): Promise<{ valid: boolean; unassignedIdeas: string[] }> {
  const ideas = await prisma.idea.findMany({
    where: {
      uuid: { in: ideaUuids },
      companyUuid,
    },
    select: {
      uuid: true,
      assigneeType: true,
      assigneeUuid: true,
    },
  });

  const unassignedIdeas: string[] = [];

  for (const idea of ideas) {
    // Check if current actor is the assignee. An `agent_instance` assignment
    // belongs to its owning agent (its assigneeUuid is an instance uuid, not the
    // agent uuid), so resolve it before comparing — otherwise an instance-pinned
    // idea would never match its own agent author.
    let isAssignee = idea.assigneeType === actorType && idea.assigneeUuid === actorUuid;
    if (!isAssignee && actorType === "agent" && idea.assigneeType === "agent_instance") {
      const ownerAgentUuid = await resolveAssigneeAgentUuid(
        companyUuid,
        idea.assigneeType,
        idea.assigneeUuid
      );
      isAssignee = ownerAgentUuid === actorUuid;
    }

    // A Team product delegate authors the proposal while the orchestrator stays assignee.
    if (!isAssignee && actorType === "agent") {
      isAssignee = await isIdeaTeamProductDelegate(companyUuid, idea.uuid, actorUuid);
    }
    if (!isAssignee) {
      unassignedIdeas.push(idea.uuid);
    }
  }

  return {
    valid: unassignedIdeas.length === 0,
    unassignedIdeas,
  };
}

// ===== Service Methods =====

// Get proposals that reference a specific idea UUID
export async function getProposalsByIdeaUuid(
  companyUuid: string,
  projectUuid: string,
  ideaUuid: string,
): Promise<ProposalResponse[]> {
  const rawProposals = await prisma.proposal.findMany({
    where: { projectUuid, companyUuid },
    orderBy: { createdAt: "desc" },
    select: {
      uuid: true,
      title: true,
      description: true,
      inputType: true,
      inputUuids: true,
      workflowType: true,
      documentWorkflowRunUuid: true,
      documentDrafts: true,
      taskDrafts: true,
      status: true,
      createdByUuid: true,
      createdByType: true,
      reviewedByUuid: true,
      reviewNote: true,
      reviewedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  // Filter by ideaUuid in the JSON inputUuids array (Prisma JSON filtering is DB-dependent)
  const matching = rawProposals.filter(
    (p) => Array.isArray(p.inputUuids) && (p.inputUuids as string[]).includes(ideaUuid),
  );

  return formatProposalResponses(companyUuid, matching);
}

// List proposals query
export async function listProposals({
  companyUuid,
  projectUuid,
  skip,
  take,
  status,
}: ProposalListParams): Promise<{ proposals: ProposalResponse[]; total: number }> {
  const where = {
    projectUuid,
    companyUuid,
    ...(status && { status }),
  };

  const [rawProposals, total] = await Promise.all([
    prisma.proposal.findMany({
      where,
      skip,
      take,
      orderBy: { createdAt: "desc" },
      select: {
        uuid: true,
        title: true,
        description: true,
        inputType: true,
        inputUuids: true,
        workflowType: true,
        documentWorkflowRunUuid: true,
        documentDrafts: true,
        taskDrafts: true,
        status: true,
        createdByUuid: true,
        createdByType: true,
        reviewedByUuid: true,
        reviewNote: true,
        reviewedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.proposal.count({ where }),
  ]);

  const proposals = await formatProposalResponses(companyUuid, rawProposals);
  return { proposals, total };
}

// Get Proposal details
export async function getProposal(
  companyUuid: string,
  uuid: string
): Promise<ProposalResponse | null> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid, companyUuid },
    include: {
      project: { select: { uuid: true, name: true } },
    },
  });

  if (!proposal) return null;
  return formatProposalResponse(proposal);
}

// ===== Section-scoped projection (MCP chorus_get_proposal) =====

// Project a full document draft into its lightweight index entry.
export function toDocumentDraftIndex(draft: DocumentDraft): DocumentDraftIndexEntry {
  return {
    uuid: draft.uuid,
    type: draft.type,
    title: draft.title,
    contentLength: (draft.content ?? "").length,
  };
}

// Project a full task draft into its lightweight index entry.
export function toTaskDraftIndex(draft: TaskDraft): TaskDraftIndexEntry {
  const entry: TaskDraftIndexEntry = {
    uuid: draft.uuid,
    title: draft.title,
    acceptanceCriteriaCount: draft.acceptanceCriteriaItems?.length ?? 0,
  };
  if (draft.priority !== undefined) entry.priority = draft.priority;
  if (draft.kind !== undefined) entry.kind = draft.kind;
  if (draft.storyPoints !== undefined) entry.storyPoints = draft.storyPoints;
  if (draft.dependsOnDraftUuids !== undefined) entry.dependsOnDraftUuids = draft.dependsOnDraftUuids;
  return entry;
}

// Get a single section ("view") of a Proposal. Used only by the MCP tool to avoid
// returning the full document/task draft bodies on every call. Reuses getProposal()
// (single DB read) and derives the requested slice purely in memory — getProposal()
// and the REST contract are left untouched.
export async function getProposalSection(
  companyUuid: string,
  uuid: string,
  section: ProposalSection
): Promise<ProposalSectionResponse | null> {
  const proposal = await getProposal(companyUuid, uuid);
  if (!proposal) return null;

  // Split metadata from the heavy draft arrays.
  const { documentDrafts, taskDrafts, ...meta } = proposal;

  switch (section) {
    case "documents":
      return { ...meta, section: "documents", documentDrafts };
    case "tasks":
      return { ...meta, section: "tasks", taskDrafts };
    case "full":
      return { ...proposal, section: "full" };
    case "basic":
    default:
      return {
        ...meta,
        section: "basic",
        documentDraftCount: documentDrafts?.length ?? 0,
        taskDraftCount: taskDrafts?.length ?? 0,
        documentDraftIndex: (documentDrafts ?? []).map(toDocumentDraftIndex),
        taskDraftIndex: (taskDrafts ?? []).map(toTaskDraftIndex),
      };
  }
}

// Get raw Proposal data by UUID (internal use)
export async function getProposalByUuid(companyUuid: string, uuid: string) {
  return prisma.proposal.findFirst({
    where: { uuid, companyUuid },
  });
}

// Clear, per-surface error thrown when a container idea is used to create a proposal.
export const CONTAINER_PROPOSAL_BLOCKED_MESSAGE =
  "Container ideas cannot create proposals — derive a child idea instead.";

// Create Proposal (container)
export async function createProposal(
  params: ProposalCreateParams
): Promise<ProposalResponse> {
  // Container guard (single authoritative choke point): a container idea may
  // elaborate but MUST NOT create a proposal. When the input is ideas, reject if
  // ANY input idea is flagged isContainer. This blocks ONLY new creation — it never
  // mutates or cascades over existing proposals/tasks (containers stay freely
  // reversible). No Proposal row is written when the guard trips.
  if (params.inputType === "idea" && params.inputUuids.length > 0) {
    const inputIdeas = await prisma.idea.findMany({
      where: { uuid: { in: params.inputUuids }, companyUuid: params.companyUuid },
      select: { uuid: true, isContainer: true },
    });
    if (inputIdeas.some((idea) => idea.isContainer === true)) {
      throw new Error(CONTAINER_PROPOSAL_BLOCKED_MESSAGE);
    }
  }

  // Ensure all drafts have UUIDs (frontend may still pass drafts at creation time)
  const documentDraftsWithUuids = params.documentDrafts?.map(ensureDocumentDraftUuid);
  if (documentDraftsWithUuids && documentDraftsWithUuids.length > 0) {
    await assertDocumentDraftTypesValid(params.companyUuid, params.projectUuid, documentDraftsWithUuids);
    for (let i = 0; i < documentDraftsWithUuids.length; i++) {
      documentDraftsWithUuids[i] = normalizeDraftType(documentDraftsWithUuids[i]);
    }
  }
  const taskDraftsWithUuids = params.taskDrafts?.map(ensureTaskDraftUuid);

  const linkedRunUuid = params.documentWorkflowRunUuid ?? null;

  // Workflow-combination validation: a document-first proposal must be linked
  // to a run, and a linked run only accepts document inputs + document_first.
  if (params.documentWorkflowRunUuid && params.inputType !== "document") {
    throw new ApiError("VALIDATION_ERROR", "documentWorkflowRunUuid is only valid for inputType=document proposals", 400);
  }
  if (params.workflowType === "document_first" && !params.documentWorkflowRunUuid) {
    throw new ApiError("VALIDATION_ERROR", "workflowType=document_first requires documentWorkflowRunUuid", 400);
  }

  // Document-first linked proposal creation (tech design §6.1): lock the run
  // row to serialize the single-active-proposal rule, require an approved
  // survey + valid normalized design snapshot, validate same-project document
  // inputs, link the run, and snapshot workflowType=document_first.
  if (params.inputType === "document" && linkedRunUuid) {
    if (!linkedRunUuid) throw new ApiError("VALIDATION_ERROR", "documentWorkflowRunUuid is required", 400);
    if (params.workflowType && params.workflowType !== "document_first") {
      throw new ApiError("VALIDATION_ERROR", "Linked document workflow proposals must use workflowType=document_first", 400);
    }
    if (!Array.isArray(params.inputUuids) || params.inputUuids.length === 0) {
      throw new ApiError("VALIDATION_ERROR", "inputUuids are required", 400);
    }

    const created = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "uuid" FROM "DocumentWorkflowRun" WHERE "uuid" = ${linkedRunUuid} AND "companyUuid" = ${params.companyUuid} FOR UPDATE`;
      const run = await tx.documentWorkflowRun.findFirst({
        where: { uuid: linkedRunUuid, companyUuid: params.companyUuid },
      });
      if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
      if (run.projectUuid !== params.projectUuid) {
        throw new ApiError("VALIDATION_ERROR", "Document workflow run belongs to a different project", 400);
      }
      if (run.workflowType !== "document_first") {
        throw new ApiError("VALIDATION_ERROR", "Run is not a document_first workflow run", 400);
      }
      if (!run.surveyReviewedAt || run.status !== "planning") {
        throw new ApiError(
          "VALIDATION_ERROR",
          "Document workflow survey must be approved before creating a proposal (run must be in planning status)",
          400,
        );
      }

      const activeOther = await tx.proposal.findFirst({
        where: {
          companyUuid: params.companyUuid,
          documentWorkflowRunUuid: run.uuid,
          status: { in: ["draft", "pending", "approved"] },
        },
        select: { uuid: true },
      });
      if (activeOther) {
        throw new ApiError("CONFLICT", "An active proposal already exists for this document workflow run", 409);
      }

      if (!params.inputUuids.includes(run.documentUuid)) {
        throw new ApiError("VALIDATION_ERROR", "inputUuids must include the run's normalized input document", 400);
      }
      const docs = await tx.document.findMany({
        where: { uuid: { in: params.inputUuids }, companyUuid: params.companyUuid },
        select: { uuid: true, projectUuid: true, version: true, type: true },
      });
      const docByUuid = new Map(docs.map((d) => [d.uuid, d]));
      for (const inputUuid of params.inputUuids) {
        const doc = docByUuid.get(inputUuid);
        if (!doc) throw new ApiError("VALIDATION_ERROR", `Input document "${inputUuid}" not found`, 400);
        if (doc.projectUuid !== params.projectUuid) {
          throw new ApiError("VALIDATION_ERROR", "All input documents must belong to the same project", 400);
        }
      }

      const normalizedSnapshot = run.normalizedDocumentVersionUuid
        ? await tx.documentVersion.findFirst({
            where: { uuid: run.normalizedDocumentVersionUuid, companyUuid: params.companyUuid },
            select: { uuid: true, version: true, documentType: true, documentUuid: true },
          })
        : null;
      if (
        !normalizedSnapshot ||
        normalizedSnapshot.documentUuid !== run.documentUuid ||
        (run.normalizedDocumentVersion != null && normalizedSnapshot.version !== run.normalizedDocumentVersion) ||
        (normalizedSnapshot.documentType !== "tech_design" && normalizedSnapshot.documentType !== "spec")
      ) {
        throw new ApiError(
          "VALIDATION_ERROR",
          "Run does not have a valid normalized tech_design/spec snapshot",
          400,
        );
      }

      const createdProposal = await tx.proposal.create({
        data: {
          companyUuid: params.companyUuid,
          projectUuid: params.projectUuid,
          title: params.title,
          description: params.description,
          inputType: "document",
          inputUuids: params.inputUuids as unknown as Prisma.InputJsonValue,
          workflowType: "document_first",
          documentWorkflowRunUuid: run.uuid,
          ...(documentDraftsWithUuids && { documentDrafts: documentDraftsWithUuids as unknown as Prisma.InputJsonValue }),
          ...(taskDraftsWithUuids && { taskDrafts: taskDraftsWithUuids as unknown as Prisma.InputJsonValue }),
          status: "draft",
          createdByUuid: params.createdByUuid,
          createdByType: params.createdByType || "agent",
        },
        select: {
          uuid: true,
          title: true,
          description: true,
          inputType: true,
          inputUuids: true,
          workflowType: true,
          documentWorkflowRunUuid: true,
          documentDrafts: true,
          taskDrafts: true,
          status: true,
          createdByUuid: true,
          createdByType: true,
          reviewedByUuid: true,
          reviewNote: true,
          reviewedAt: true,
          createdAt: true,
          updatedAt: true,
        },
      });

      await documentWorkflowService.linkProposalToRun(tx as never, {
        companyUuid: params.companyUuid,
        runUuid: run.uuid,
        proposalUuid: createdProposal.uuid,
      });

      return createdProposal;
    });

    eventBus.emitChange({ companyUuid: params.companyUuid, projectUuid: params.projectUuid, entityType: "proposal", entityUuid: created.uuid, action: "created" });
    return formatProposalResponse({ ...created, companyUuid: params.companyUuid });
  }

  const proposal = await prisma.proposal.create({
    data: {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      title: params.title,
      description: params.description,
      inputType: params.inputType,
      inputUuids: params.inputUuids as unknown as Prisma.InputJsonValue,
      workflowType: params.workflowType ?? "idea_first",
      documentWorkflowRunUuid: params.documentWorkflowRunUuid ?? null,
      ...(documentDraftsWithUuids && { documentDrafts: documentDraftsWithUuids as unknown as Prisma.InputJsonValue }),
      ...(taskDraftsWithUuids && { taskDrafts: taskDraftsWithUuids as unknown as Prisma.InputJsonValue }),
      status: "draft",
      createdByUuid: params.createdByUuid,
      createdByType: params.createdByType || "agent",
    },
    select: {
      uuid: true,
      title: true,
      description: true,
      inputType: true,
      inputUuids: true,
      workflowType: true,
      documentWorkflowRunUuid: true,
      documentDrafts: true,
      taskDrafts: true,
      status: true,
      createdByUuid: true,
      createdByType: true,
      reviewedByUuid: true,
      reviewNote: true,
      reviewedAt: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  eventBus.emitChange({ companyUuid: params.companyUuid, projectUuid: params.projectUuid, entityType: "proposal", entityUuid: proposal.uuid, action: "created" });

  return formatProposalResponse({ ...proposal, companyUuid: params.companyUuid });
}

// Update Proposal content (add/modify document drafts and tasks)
export async function updateProposalContent(
  proposalUuid: string,
  companyUuid: string,
  updates: {
    title?: string;
    description?: string | null;
    documentDrafts?: DocumentDraft[] | null;
    taskDrafts?: TaskDraft[] | null;
  }
): Promise<ProposalResponse> {
  // Build update data with proper JSON null handling
  const updateData: Prisma.ProposalUpdateInput = {};

  if (updates.title) {
    updateData.title = updates.title;
  }
  if (updates.description !== undefined) {
    updateData.description = updates.description;
  }
  if (updates.documentDrafts !== undefined) {
    if (updates.documentDrafts !== null && updates.documentDrafts.length > 0) {
      const drafts = updates.documentDrafts.map((draft) => ({ ...draft }));
      // Avoid an extra proposal lookup for built-in-only draft lists; custom or
      // invalid candidates are validated against the shared workspace catalog.
      const hasCandidateNeedingCatalog = drafts.some((draft) => {
        const key = normalizeDocumentTypeKey(draft.type);
        if (!key) return true;
        if (SYSTEM_DRAFT_KEY_SET.has(key)) return true;
        if (BUILT_IN_DRAFT_KEY_SET.has(key)) return false;
        return true;
      });
      if (hasCandidateNeedingCatalog) {
        const proposalForProject = await prisma.proposal.findFirst({
          where: { uuid: proposalUuid, companyUuid },
          select: { projectUuid: true },
        });
        if (!proposalForProject) {
          throw new Error("Proposal not found");
        }
        await assertDocumentDraftTypesValid(companyUuid, proposalForProject.projectUuid, drafts);
      }
      const normalizedDrafts = drafts.map(normalizeDraftType);
      updateData.documentDrafts = normalizedDrafts as unknown as Prisma.InputJsonValue;
    } else {
      updateData.documentDrafts = updates.documentDrafts === null
        ? Prisma.JsonNull
        : (updates.documentDrafts as unknown as Prisma.InputJsonValue);
    }
  }
  if (updates.taskDrafts !== undefined) {
    updateData.taskDrafts = updates.taskDrafts === null
      ? Prisma.JsonNull
      : (updates.taskDrafts as unknown as Prisma.InputJsonValue);
  }

  const proposal = await prisma.proposal.update({
    where: { uuid: proposalUuid, companyUuid },
    data: updateData,
    include: {
      project: { select: { uuid: true, name: true } },
    },
  });

  return formatProposalResponse(proposal);
}

// Approve Proposal
export interface ApprovalResult extends ProposalResponse {
  materializedTasks?: Array<{ draftUuid: string; taskUuid: string; title: string }>;
  materializedDocuments?: Array<{ draftUuid: string; documentUuid: string; title: string }>;
}

export interface RevokeResult {
  proposalUuid: string;
  closedTasks: { uuid: string; title: string }[];
  deletedDocuments: { uuid: string; title: string }[];
}

export async function approveProposal(
  proposalUuid: string,
  companyUuid: string,
  reviewedByUuid: string,
  reviewNote?: string | null,
  actorType = "user"
): Promise<ApprovalResult> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
  });

  if (!proposal) {
    throw new Error("Proposal not found");
  }

  // Revalidate every draft type against the shared workspace registry inside the
  // approval path: a custom type disabled/deleted after drafting blocks
  // approval with an actionable error naming the affected drafts.
  const approvalDraftTypes = ((proposal.documentDrafts as unknown as DocumentDraft[]) || []);
  const approvalTypeIssues = await findInvalidDocumentDraftTypes(
    companyUuid,
    proposal.projectUuid,
    approvalDraftTypes,
  );
  if (approvalTypeIssues.length > 0) {
    throw new ApiError(
      "VALIDATION_ERROR",
      `Proposal cannot be approved: ${approvalTypeIssues.map((issue) => issue.message).join("; ")}`,
      400,
      { issues: approvalTypeIssues.map((issue) => ({ draftUuid: issue.draft.uuid, type: issue.key, message: issue.message })) },
    );
  }

  const linkedRunUuid =
    (proposal as { workflowType?: string }).workflowType === "document_first" &&
    (proposal as { documentWorkflowRunUuid?: string | null }).documentWorkflowRunUuid
      ? (proposal as { documentWorkflowRunUuid: string }).documentWorkflowRunUuid
      : null;

  // Start transaction
  const { updatedProposal, materializedTasks, materializedDocuments } = await prisma.$transaction(async (tx) => {
    if (linkedRunUuid) {
      await tx.$queryRaw`SELECT "uuid" FROM "DocumentWorkflowRun" WHERE "uuid" = ${linkedRunUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
      const run = await tx.documentWorkflowRun.findFirst({
        where: { uuid: linkedRunUuid, companyUuid },
      });
      if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
      if (run.status !== "proposal_review") {
        throw new ApiError(
          "INVALID_STATUS_TRANSITION",
          `Cannot approve linked proposal from run status '${run.status}'; run must be proposal_review`,
          400,
        );
      }
    }

    // 1. Update Proposal status
    const updated = await tx.proposal.update({
      where: { uuid: proposalUuid },
      data: {
        status: "approved",
        reviewedByUuid,
        reviewNote: reviewNote || null,
        reviewedAt: new Date(),
      },
      include: {
        project: { select: { uuid: true, name: true } },
      },
    });

    const documentDrafts = proposal.documentDrafts as DocumentDraft[] | null;
    const taskDrafts = proposal.taskDrafts as TaskDraft[] | null;

    const matTasks: Array<{ draftUuid: string; taskUuid: string; title: string }> = [];
    const matDocs: Array<{ draftUuid: string; documentUuid: string; title: string }> = [];

    // 2. Materialize document drafts. For a linked document-first run each new
    // Document is created through a DocumentVersion-writing path, and the
    // normalized input Document is never recreated (only additional drafts are
    // stored in documentDrafts).
    if (documentDrafts && documentDrafts.length > 0) {
      if (linkedRunUuid) {
        for (let i = 0; i < documentDrafts.length; i++) {
          const draft = documentDrafts[i];
          const createdDoc = await tx.document.create({
            data: {
              companyUuid: proposal.companyUuid,
              projectUuid: proposal.projectUuid,
              type: draft.type || "prd",
              title: draft.title,
              content: draft.content || null,
              version: 1,
              proposalUuid: proposal.uuid,
              createdByUuid: proposal.createdByUuid,
            },
            select: {
              uuid: true,
              title: true,
              type: true,
              content: true,
              version: true,
              createdByUuid: true,
            },
          });
          await documentWorkflowService.snapshotDocument(
            tx as never,
            {
              uuid: createdDoc.uuid,
              companyUuid: proposal.companyUuid,
              projectUuid: proposal.projectUuid,
              version: createdDoc.version,
              title: createdDoc.title,
              type: createdDoc.type,
              content: createdDoc.content ?? null,
            },
            "proposal_materialized",
            proposal.createdByType || "agent",
            proposal.createdByUuid,
          );
          matDocs.push({ draftUuid: draft.uuid, documentUuid: createdDoc.uuid, title: createdDoc.title });
        }
      } else {
        const createdDocs = await tx.document.createManyAndReturn({
          data: documentDrafts.map((draft) => ({
            companyUuid: proposal.companyUuid,
            projectUuid: proposal.projectUuid,
            type: draft.type || "prd",
            title: draft.title,
            content: draft.content || null,
            version: 1,
            proposalUuid: proposal.uuid,
            createdByUuid: proposal.createdByUuid,
          })),
          select: { uuid: true, title: true },
        });
        for (let i = 0; i < documentDrafts.length; i++) {
          matDocs.push({ draftUuid: documentDrafts[i].uuid, documentUuid: createdDocs[i].uuid, title: createdDocs[i].title });
        }
      }
    }

    // 3. Batch create tasks (1 SQL)
    if (taskDrafts && taskDrafts.length > 0) {
      // Validate AC items before materializing — every draft with AC must have
      // at least one non-blank criterion (shared helper = single source of truth).
      for (const draft of taskDrafts) {
        if (draft.acceptanceCriteriaItems && draft.acceptanceCriteriaItems.length > 0
          && !hasNonEmptyAcceptanceCriteria(draft.acceptanceCriteriaItems)) {
          throw new Error(
            `Task draft "${draft.title}": acceptanceCriteriaItems has no non-empty description`
          );
        }
      }

      const createdTasks = await tx.task.createManyAndReturn({
        data: taskDrafts.map((draft) => ({
          companyUuid: proposal.companyUuid,
          projectUuid: proposal.projectUuid,
          title: draft.title,
          description: draft.description || null,
          status: "open",
          priority: draft.priority || "medium",
          storyPoints: draft.storyPoints || null,
          acceptanceCriteria: draft.acceptanceCriteria || null,
          proposalUuid: proposal.uuid,
          createdByUuid: proposal.createdByUuid,
        })),
        select: { uuid: true, title: true },
      });

      // Build draftUuid -> taskUuid mapping
      const draftToTaskUuidMap = new Map<string, string>();
      for (let i = 0; i < taskDrafts.length; i++) {
        draftToTaskUuidMap.set(taskDrafts[i].uuid, createdTasks[i].uuid);
        matTasks.push({ draftUuid: taskDrafts[i].uuid, taskUuid: createdTasks[i].uuid, title: createdTasks[i].title });
      }

      // 4. Batch create dependencies (1 SQL)
      const allDeps: Array<{ taskUuid: string; dependsOnUuid: string }> = [];
      for (const draft of taskDrafts) {
        if (draft.dependsOnDraftUuids && draft.dependsOnDraftUuids.length > 0) {
          const taskUuid = draftToTaskUuidMap.get(draft.uuid);
          if (!taskUuid) continue;
          for (const depDraftUuid of draft.dependsOnDraftUuids) {
            const depTaskUuid = draftToTaskUuidMap.get(depDraftUuid);
            if (!depTaskUuid) continue;
            allDeps.push({ taskUuid, dependsOnUuid: depTaskUuid });
          }
        }
      }
      if (allDeps.length > 0) {
        await tx.taskDependency.createMany({ data: allDeps });
      }

      // 5. Batch create ALL acceptance criteria (1 SQL)
      const allAC: Array<{ taskUuid: string; description: string; required: boolean; sortOrder: number }> = [];
      for (const draft of taskDrafts) {
        const taskUuid = draftToTaskUuidMap.get(draft.uuid);
        if (!taskUuid) continue;
        const normalized = normalizeAcceptanceCriteria(draft.acceptanceCriteriaItems);
        normalized.forEach((item, i) => {
          allAC.push({ taskUuid, description: item.description, required: item.required, sortOrder: i });
        });
      }
      if (allAC.length > 0) {
        await tx.acceptanceCriterion.createMany({ data: allAC });
      }
    }

    // 6. Linked document-first run: proposal approval is the implementation gate.
    if (linkedRunUuid) {
      await tx.documentWorkflowRun.update({
        where: { uuid: linkedRunUuid },
        data: { status: "implementing", proposalUuid: proposal.uuid },
      });
    }

    return { updatedProposal: updated, materializedTasks: matTasks, materializedDocuments: matDocs };
  }, { timeout: 15000 });

  eventBus.emitChange({ companyUuid: proposal.companyUuid, projectUuid: proposal.projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });

  // Single document-first implementation wake to the run assignee (generic
  // proposal_approved wake is suppressed by the listener for linked proposals).
  if (linkedRunUuid) {
    await documentWorkflowService.recordProposalWorkflowActivity({
      companyUuid: proposal.companyUuid,
      projectUuid: proposal.projectUuid,
      runUuid: linkedRunUuid,
      actorType,
      actorUuid: reviewedByUuid,
      action: "document_workflow_implementation_started",
      value: {
        proposalUuid: proposal.uuid,
        materializedTaskCount: materializedTasks.length,
        materializedDocumentCount: materializedDocuments.length,
      },
    });
  }

  // Note: We do NOT auto-complete input Ideas here.
  // The Idea's derived status is computed from its linked Tasks' progress:
  //   proposal_created + approved proposal → in_review (tasks not started)
  //   proposal_created + tasks to_verify   → verifying
  //   All tasks done                       → idea auto-completed by task completion flow
  // See computeDerivedStatus() in idea.service.ts.

  const response: ApprovalResult = await formatProposalResponse(updatedProposal);
  if (materializedTasks.length > 0) response.materializedTasks = materializedTasks;
  if (materializedDocuments.length > 0) response.materializedDocuments = materializedDocuments;
  return response;
}

export async function getMaterializedEntities(companyUuid: string, proposalUuid: string) {
  const [tasks, documents] = await Promise.all([
    prisma.task.findMany({
      where: { companyUuid, proposalUuid, status: { not: "closed" } },
      select: { uuid: true, title: true, status: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.document.findMany({
      where: { companyUuid, proposalUuid },
      select: { uuid: true, title: true },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return { tasks, documents };
}

// Revoke Proposal (approved -> draft, undo materialization)
// Cascade-closes tasks, deletes documents, cleans up related records
export async function revokeProposal(
  proposalUuid: string,
  companyUuid: string,
  revokedByUuid: string,
  reviewNote?: string,
  actorType = "user"
): Promise<RevokeResult> {
  // 1. Validate proposal exists, belongs to company, status === 'approved'
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
  });

  if (!proposal) {
    throw new Error("Proposal not found");
  }

  if (proposal.status !== "approved") {
    throw new Error("Only approved proposals can be revoked");
  }

  const linkedRunUuid =
    (proposal as { workflowType?: string }).workflowType === "document_first" &&
    (proposal as { documentWorkflowRunUuid?: string | null }).documentWorkflowRunUuid
      ? (proposal as { documentWorkflowRunUuid: string }).documentWorkflowRunUuid
      : null;

  // 2. Find all materialized Tasks and Documents before the transaction
  const [tasksToClose, docsToDelete] = await Promise.all([
    prisma.task.findMany({
      where: { proposalUuid: proposal.uuid, status: { not: "closed" } },
      select: { uuid: true, title: true, projectUuid: true, status: true },
    }),
    prisma.document.findMany({
      where: { proposalUuid: proposal.uuid },
      select: { uuid: true, title: true },
    }),
  ]);

  const closedTasks = tasksToClose.map((t) => ({ uuid: t.uuid, title: t.title }));
  const deletedDocuments = docsToDelete.map((d) => ({ uuid: d.uuid, title: d.title }));

  // 3. Execute all cleanup within a transaction
  // Collected inside the transaction; fired after commit (listeners read
  // through the global Prisma client).
  const projectionPublishers: Array<() => void> = [];
  const txResult = await prisma.$transaction(async (tx) => {
    const taskUuids = closedTasks.map((t) => t.uuid);
    const docUuids = deletedDocuments.map((d) => d.uuid);

    let runPreviousStatus: string | null = null;
    if (linkedRunUuid) {
      await tx.$queryRaw`SELECT "uuid" FROM "DocumentWorkflowRun" WHERE "uuid" = ${linkedRunUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
      const run = await tx.documentWorkflowRun.findFirst({
        where: { uuid: linkedRunUuid, companyUuid },
      });
      if (!run) {
        throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
      }
      runPreviousStatus = run.status;
    }

    if (taskUuids.length > 0) {
      await tx.sessionTaskCheckin.deleteMany({
        where: { taskUuid: { in: taskUuids } },
      });

      // Remove external dependencies (other tasks depending on revoked tasks)
      // Internal deps (both sides in taskUuids) are kept for history
      await tx.taskDependency.deleteMany({
        where: {
          dependsOnUuid: { in: taskUuids },
          taskUuid: { notIn: taskUuids },
        },
      });

      await tx.task.updateMany({
        where: { proposalUuid: proposal.uuid },
        data: { status: "closed" },
      });

      // FR-4: revocation is a legacy status mutator — project every closed
      // task's core transition back into the workflow board (closed maps to
      // the done column via the lifecycle-category fallback) so the canonical
      // 'workflow_status_entered' activity is emitted instead of the board
      // silently drifting behind Task.status. The pre-transaction read may be
      // slightly stale under concurrency; that only affects the audit fields.
      for (const t of tasksToClose) {
        const projection = await projectCoreStatusChangeIntoWorkflow(tx, {
          companyUuid,
          projectUuid: t.projectUuid,
          taskUuid: t.uuid,
          fromCoreStatus: t.status,
          toCoreStatus: "closed",
          actorType,
          actorUuid: revokedByUuid,
        });
        if (projection.publish) projectionPublishers.push(projection.publish);
      }
    }

    let cancelledRuns: Array<{ uuid: string; companyUuid: string; projectUuid: string; documentUuid: string }> = [];
    if (docUuids.length > 0) {
      // Serialize with concurrent start-run transactions: lock every document
      // row (sorted for a stable lock order) BEFORE the delete hook reads/
      // cancels active runs, so a concurrent start cannot commit a live run on
      // a document this transaction is about to delete.
      for (const docUuid of [...docUuids].sort()) {
        await documentWorkflowService.lockDocumentForUpdate(tx as never, companyUuid, docUuid);
      }

      await tx.comment.deleteMany({
        where: { targetType: "document", targetUuid: { in: docUuids } },
      });

      // Shared document-workflow delete hook: cancel active runs whose document
      // is being bulk-deleted before the Document rows disappear.
      cancelledRuns = await documentWorkflowService.handleDocumentsDeleted(
        tx as never,
        docUuids,
        { companyUuid, actorUuid: revokedByUuid, actorType },
      );

      await tx.document.deleteMany({
        where: { proposalUuid: proposal.uuid },
      });
    }

    // 4h. Update proposal: revert to draft, clear review info, set reviewNote
    await tx.proposal.update({
      where: { uuid: proposalUuid },
      data: {
        status: "draft",
        reviewedByUuid: revokedByUuid,
        reviewedAt: new Date(),
        reviewNote: reviewNote || null,
      },
    });

    let runRevisionWake = false;
    if (linkedRunUuid) {
      if (runPreviousStatus === "implementing" || runPreviousStatus === "verifying") {
        await tx.documentWorkflowRun.update({
          where: { uuid: linkedRunUuid },
          data: { status: "planning" },
        });
        runRevisionWake = true;
      }
    }

    return { cancelledRuns, runRevisionWake };
  }, { timeout: 15000 });

  // Post-commit: workflow-projection wake activities for closed tasks, then
  // the usual proposal/document-workflow fan-out.
  for (const publish of projectionPublishers) publish();

  eventBus.emitChange({ companyUuid: proposal.companyUuid, projectUuid: proposal.projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });

  await documentWorkflowService.publishDocumentDeletedCancellations(txResult.cancelledRuns, {
    actorUuid: revokedByUuid,
    actorType,
  });

  if (linkedRunUuid && txResult.runRevisionWake) {
    await documentWorkflowService.recordProposalWorkflowActivity({
      companyUuid: proposal.companyUuid,
      projectUuid: proposal.projectUuid,
      runUuid: linkedRunUuid,
      actorType,
      actorUuid: revokedByUuid,
      action: "document_workflow_proposal_revoked",
      value: { proposalUuid, ...(reviewNote ? { reviewNote } : {}) },
    });
  }

  return { proposalUuid, closedTasks, deletedDocuments };
}

// Reject Proposal (reject -> draft, can be re-edited)
// Preserve reviewedByUuid/reviewedAt/reviewNote as revision reference
export async function rejectProposal(
  proposalUuid: string,
  reviewedByUuid: string,
  reviewNote: string,
  actorType = "user"
): Promise<ProposalResponse> {
  const existing = await prisma.proposal.findFirst({ where: { uuid: proposalUuid } });
  const linkedRunUuid =
    existing &&
    (existing as { workflowType?: string }).workflowType === "document_first" &&
    (existing as { documentWorkflowRunUuid?: string | null }).documentWorkflowRunUuid
      ? (existing as { documentWorkflowRunUuid: string }).documentWorkflowRunUuid
      : null;

  if (linkedRunUuid && existing) {
    const { updated, projectUuid } = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "uuid" FROM "DocumentWorkflowRun" WHERE "uuid" = ${linkedRunUuid} AND "companyUuid" = ${existing.companyUuid} FOR UPDATE`;
      const run = await tx.documentWorkflowRun.findFirst({
        where: { uuid: linkedRunUuid, companyUuid: existing.companyUuid },
      });
      if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
      if (run.status !== "proposal_review") {
        throw new ApiError(
          "INVALID_STATUS_TRANSITION",
          `Cannot reject linked proposal from run status '${run.status}'; run must be proposal_review`,
          400,
        );
      }
      const updatedProposal = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          status: "draft",
          reviewedByUuid,
          reviewNote,
          reviewedAt: new Date(),
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      await tx.documentWorkflowRun.update({
        where: { uuid: linkedRunUuid },
        data: { status: "planning" },
      });
      return { updated: updatedProposal, projectUuid: existing.projectUuid };
    });

    eventBus.emitChange({ companyUuid: existing.companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
    await documentWorkflowService.recordProposalWorkflowActivity({
      companyUuid: existing.companyUuid,
      projectUuid,
      runUuid: linkedRunUuid,
      actorType,
      actorUuid: reviewedByUuid,
      action: "document_workflow_proposal_rejected",
      value: { proposalUuid, reviewNote },
    });
    return formatProposalResponse(updated);
  }

  const proposal = await prisma.proposal.update({
    where: { uuid: proposalUuid },
    data: {
      status: "draft",
      reviewedByUuid,
      reviewNote,
      reviewedAt: new Date(),
    },
    include: {
      project: { select: { uuid: true, name: true } },
    },
  });

  eventBus.emitChange({ companyUuid: proposal.companyUuid, projectUuid: proposal.projectUuid, entityType: "proposal", entityUuid: proposal.uuid, action: "updated" });

  return formatProposalResponse(proposal);
}

// Close Proposal (terminal state)
export async function closeProposal(
  proposalUuid: string,
  closedByUuid: string,
  reviewNote: string,
  actorType = "user"
): Promise<ProposalResponse> {
  const existing = await prisma.proposal.findFirst({ where: { uuid: proposalUuid } });
  const linkedRunUuid =
    existing &&
    (existing as { workflowType?: string }).workflowType === "document_first" &&
    (existing as { documentWorkflowRunUuid?: string | null }).documentWorkflowRunUuid
      ? (existing as { documentWorkflowRunUuid: string }).documentWorkflowRunUuid
      : null;

  if (linkedRunUuid && existing) {
    const { updated, projectUuid, wake } = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "uuid" FROM "DocumentWorkflowRun" WHERE "uuid" = ${linkedRunUuid} AND "companyUuid" = ${existing.companyUuid} FOR UPDATE`;
      const run = await tx.documentWorkflowRun.findFirst({
        where: { uuid: linkedRunUuid, companyUuid: existing.companyUuid },
      });
      if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
      // Re-read the proposal AFTER acquiring the run lock: a concurrent
      // approveProposal may have transitioned it to approved + implementing
      // while this transaction waited for the lock.
      const lockedProposal = await tx.proposal.findFirst({
        where: { uuid: proposalUuid, companyUuid: existing.companyUuid },
        select: { uuid: true, status: true },
      });
      if (!lockedProposal) throw new ApiError("NOT_FOUND", "Proposal not found", 404);
      if (
        lockedProposal.status === "approved" &&
        (run.status === "implementing" || run.status === "verifying")
      ) {
        throw new ApiError(
          "INVALID_STATUS_TRANSITION",
          "Cannot close an approved linked proposal while it is implementing or verifying; revoke the proposal first",
          400,
        );
      }
      const updatedProposal = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          status: "closed",
          reviewedByUuid: closedByUuid,
          reviewNote,
          reviewedAt: new Date(),
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      let shouldWake = false;
      if (
        (lockedProposal.status === "draft" || lockedProposal.status === "pending") &&
        (run.status === "planning" || run.status === "proposal_review")
      ) {
        await tx.documentWorkflowRun.update({
          where: { uuid: linkedRunUuid },
          data: { status: "planning" },
        });
        shouldWake = true;
      }
      return { updated: updatedProposal, projectUuid: existing.projectUuid, wake: shouldWake };
    });

    eventBus.emitChange({ companyUuid: existing.companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
    if (wake) {
      await documentWorkflowService.recordProposalWorkflowActivity({
        companyUuid: existing.companyUuid,
        projectUuid,
        runUuid: linkedRunUuid,
        actorType,
        actorUuid: closedByUuid,
        action: "document_workflow_proposal_closed",
        value: { proposalUuid, reviewNote },
      });
    }
    return formatProposalResponse(updated);
  }

  const proposal = await prisma.proposal.update({
    where: { uuid: proposalUuid },
    data: {
      status: "closed",
      reviewedByUuid: closedByUuid,
      reviewNote,
      reviewedAt: new Date(),
    },
    include: {
      project: { select: { uuid: true, name: true } },
    },
  });

  eventBus.emitChange({ companyUuid: proposal.companyUuid, projectUuid: proposal.projectUuid, entityType: "proposal", entityUuid: proposal.uuid, action: "updated" });

  return formatProposalResponse(proposal);
}

// Delete Proposal (only draft or closed). Pending/approved proposals must use
// the audited reject / revoke / close lifecycle transitions instead of a raw
// delete. Deleting a draft/closed document-first proposal transactionally
// releases the run's weak proposalUuid link and heals an orphaned
// proposal_review run back to planning so the run is never wedged.
export async function deleteProposal(
  proposalUuid: string,
  companyUuid: string
): Promise<void> {
  const deleted = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "uuid" FROM "Proposal" WHERE "uuid" = ${proposalUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
    const proposal = await tx.proposal.findFirst({
      where: { uuid: proposalUuid, companyUuid },
    });

    if (!proposal) {
      throw new Error("Proposal not found");
    }

    if (proposal.status !== "draft" && proposal.status !== "closed") {
      throw new ApiError(
        "INVALID_STATUS_TRANSITION",
        `Only draft or closed proposals can be deleted (current status '${proposal.status}'); use the audited reject, revoke, or close lifecycle actions instead`,
        400,
      );
    }

    const linkedRunUuid =
      (proposal as { documentWorkflowRunUuid?: string | null }).documentWorkflowRunUuid ?? null;

    if (linkedRunUuid) {
      await tx.$queryRaw`SELECT "uuid" FROM "DocumentWorkflowRun" WHERE "uuid" = ${linkedRunUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
      const run = await tx.documentWorkflowRun.findFirst({
        where: { uuid: linkedRunUuid, companyUuid },
      });
      if (run && run.proposalUuid === proposalUuid) {
        if (run.status === "implementing" || run.status === "verifying") {
          throw new ApiError(
            "INVALID_STATUS_TRANSITION",
            `Cannot delete a proposal linked to an active '${run.status}' document workflow run; cancel or finish the run first`,
            400,
          );
        }
        await tx.documentWorkflowRun.update({
          where: { uuid: run.uuid },
          data: {
            proposalUuid: null,
            ...(run.status === "proposal_review" ? { status: "planning" } : {}),
          },
        });
      } else if (run && run.proposalUuid == null && run.status === "proposal_review") {
        // Heal a stale unclaimed proposal_review run so it can accept a new
        // draft instead of being permanently wedged on the deleted proposal.
        await tx.documentWorkflowRun.update({
          where: { uuid: run.uuid },
          data: { status: "planning" },
        });
      }
    }

    await tx.proposal.delete({ where: { uuid: proposalUuid } });
    return proposal;
  });

  eventBus.emitChange({ companyUuid: deleted.companyUuid, projectUuid: deleted.projectUuid, entityType: "proposal", entityUuid: deleted.uuid, action: "deleted" });
}

// ===== Draft Management Functions =====

// Submit Proposal for review (draft -> pending)
export async function submitProposal(
  proposalUuid: string,
  companyUuid: string,
  actorContext?: IdeaTeamActor
): Promise<ProposalResponse> {
  const proposal = await prisma.proposal.findFirst({
    where: { uuid: proposalUuid, companyUuid },
  });

  if (!proposal) {
    throw new Error("Proposal not found");
  }

  if (proposal.status !== "draft") {
    throw new Error("Only draft proposals can be submitted for review");
  }

  // Run full validation (includes elaboration gate E5 and all other checks)
  const validation = await validateProposal(companyUuid, proposalUuid);
  if (!validation.valid) {
    const lines = validation.issues.map(
      (i) => `[${i.level}] ${i.message}`
    );
    throw new Error(`Proposal validation failed:\n${lines.join("\n")}`);
  }

  const linkedRunUuid =
    (proposal as { workflowType?: string }).workflowType === "document_first" &&
    (proposal as { documentWorkflowRunUuid?: string | null }).documentWorkflowRunUuid
      ? (proposal as { documentWorkflowRunUuid: string }).documentWorkflowRunUuid
      : null;

  if (linkedRunUuid) {
    const { updated, projectUuid } = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "uuid" FROM "DocumentWorkflowRun" WHERE "uuid" = ${linkedRunUuid} AND "companyUuid" = ${companyUuid} FOR UPDATE`;
      const run = await tx.documentWorkflowRun.findFirst({
        where: { uuid: linkedRunUuid, companyUuid },
      });
      if (!run) throw new ApiError("NOT_FOUND", "Document workflow run not found", 404);
      if (run.status !== "planning") {
        throw new ApiError(
          "INVALID_STATUS_TRANSITION",
          `Cannot submit linked proposal from run status '${run.status}'; run must be planning`,
          400,
        );
      }
      const activeOther = await tx.proposal.findFirst({
        where: {
          companyUuid,
          documentWorkflowRunUuid: linkedRunUuid,
          status: { in: ["draft", "pending", "approved"] },
          NOT: { uuid: proposalUuid },
        },
        select: { uuid: true },
      });
      if (activeOther) {
        throw new ApiError("CONFLICT", "Another active proposal already exists for this document workflow run", 409);
      }
      const updatedProposal = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          status: "pending",
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      await tx.documentWorkflowRun.update({
        where: { uuid: linkedRunUuid },
        data: { status: "proposal_review" },
      });
      return { updated: updatedProposal, projectUuid: updatedProposal.projectUuid };
    });

    eventBus.emitChange({ companyUuid: updated.companyUuid, projectUuid, entityType: "proposal", entityUuid: updated.uuid, action: "updated" });
    // Always emit the document-workflow review notification (even projects without Teams).
    await documentWorkflowService.recordProposalWorkflowActivity({
      companyUuid: updated.companyUuid,
      projectUuid,
      runUuid: linkedRunUuid,
      actorType: actorContext?.actorType ?? proposal.createdByType ?? "agent",
      actorUuid: actorContext?.actorUuid ?? proposal.createdByUuid,
      action: "document_workflow_proposal_submitted",
      value: { proposalUuid: updated.uuid },
    });
    return formatProposalResponse(updated);
  }

  const updated = await prisma.proposal.update({
    where: { uuid: proposalUuid },
    data: {
      status: "pending",
    },
    include: {
      project: { select: { uuid: true, name: true } },
    },
  });

  eventBus.emitChange({ companyUuid: updated.companyUuid, projectUuid: updated.projectUuid, entityType: "proposal", entityUuid: updated.uuid, action: "updated" });

  // Lifecycle event that hands a Team-managed Idea back to its orchestrator. Only
  // emitted in projects with a bound Team, so projects without Teams are unchanged.
  if (actorContext && await projectHasTeams(companyUuid, updated.projectUuid)) {
    await createActivity({ companyUuid, projectUuid: updated.projectUuid, targetType: "proposal", targetUuid: updated.uuid,
      actorType: actorContext.actorType, actorUuid: actorContext.actorUuid, action: "submitted" });
  }

  return formatProposalResponse(updated);
}

/**
 * Run a read-modify-write of a draft proposal's JSON draft lists under a row
 * lock. `documentDrafts` / `taskDrafts` are whole JSON columns: two concurrent
 * updates that read the same snapshot and each write back "their" array lose
 * the other's change with the last write winning (#555). `SELECT ... FOR
 * UPDATE` serializes them on the proposal row for the length of the
 * transaction, so the second caller reads the first caller's result.
 */
async function withLockedDraftProposal<T>(
  proposalUuid: string,
  companyUuid: string,
  mutate: (
    tx: ExtendedTransactionClient,
    proposal: Prisma.ProposalGetPayload<Record<string, never>>
  ) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "uuid" FROM "Proposal" WHERE "uuid" = ${proposalUuid} FOR UPDATE`;
    const proposal = await tx.proposal.findFirst({
      where: { uuid: proposalUuid, companyUuid, status: "draft" },
    });
    if (!proposal) {
      throw new Error("Proposal not found or not in draft status");
    }
    return mutate(tx, proposal);
  });
}

// Add document draft to Proposal
export async function addDocumentDraft(
  proposalUuid: string,
  companyUuid: string,
  draft: Omit<DocumentDraft, "uuid"> & { uuid?: string }
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.documentDrafts as unknown as DocumentDraft[]) || [];
      const newDraft = ensureDocumentDraftUuid(draft);
      await assertDocumentDraftTypesValid(companyUuid, proposal.projectUuid, [newDraft], tx);
      const updatedDrafts = [...existingDrafts, normalizeDraftType(newDraft)];
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          documentDrafts: updatedDrafts as unknown as Prisma.InputJsonValue,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Add task draft to Proposal
export async function addTaskDraft(
  proposalUuid: string,
  companyUuid: string,
  draft: Omit<TaskDraft, "uuid"> & { uuid?: string }
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      // Acceptance criteria are mandatory on creation: a task draft must carry at
      // least one criterion with a non-blank description.
      if (!hasNonEmptyAcceptanceCriteria(draft.acceptanceCriteriaItems)) {
        throw new Error(ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE);
      }

      const existingDrafts = (proposal.taskDrafts as unknown as TaskDraft[]) || [];
      const newDraft = ensureTaskDraftUuid({
        ...draft,
        acceptanceCriteriaItems: normalizeAcceptanceCriteria(draft.acceptanceCriteriaItems),
      });
      const updatedDrafts = [...existingDrafts, newDraft];
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          taskDrafts: updatedDrafts as unknown as Prisma.InputJsonValue,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Update document draft
export async function updateDocumentDraft(
  proposalUuid: string,
  companyUuid: string,
  draftUuid: string,
  updates: Partial<Omit<DocumentDraft, "uuid">>
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.documentDrafts as unknown as DocumentDraft[]) || [];
      const draftIndex = existingDrafts.findIndex(d => d.uuid === draftUuid);

      if (draftIndex === -1) {
        throw new Error("Document draft not found");
      }

      const appliedUpdates = { ...updates };
      if (appliedUpdates.type !== undefined) {
        const requestedKey = normalizeDocumentTypeKey(appliedUpdates.type);
        const currentKey = normalizeDocumentTypeKey(existingDrafts[draftIndex].type);
        if (requestedKey === "report" || requestedKey !== currentKey) {
          const candidate = { ...existingDrafts[draftIndex], ...appliedUpdates };
          await assertDocumentDraftTypesValid(companyUuid, proposal.projectUuid, [candidate], tx);
          appliedUpdates.type = requestedKey;
        } else {
          // Unchanged type: keep the existing value even when it is disabled or
          // its registry row was deleted. Only a real type change is validated.
          delete appliedUpdates.type;
        }
      }
      existingDrafts[draftIndex] = { ...existingDrafts[draftIndex], ...appliedUpdates };
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          documentDrafts: existingDrafts as unknown as Prisma.InputJsonValue,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Update task draft
export async function updateTaskDraft(
  proposalUuid: string,
  companyUuid: string,
  draftUuid: string,
  updates: Partial<Omit<TaskDraft, "uuid">>
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.taskDrafts as unknown as TaskDraft[]) || [];
      const draftIndex = existingDrafts.findIndex(d => d.uuid === draftUuid);

      if (draftIndex === -1) {
        throw new Error("Task draft not found");
      }

      // Partial-update semantics for acceptance criteria: if the caller supplied the
      // field (including an explicit empty array), it must be non-empty — the field
      // cannot be used to clear AC. If the caller omitted it, existing AC are kept.
      const appliedUpdates = { ...updates };
      if ("acceptanceCriteriaItems" in updates) {
        if (!hasNonEmptyAcceptanceCriteria(updates.acceptanceCriteriaItems)) {
          throw new Error(ACCEPTANCE_CRITERIA_REQUIRED_MESSAGE);
        }
        appliedUpdates.acceptanceCriteriaItems = normalizeAcceptanceCriteria(updates.acceptanceCriteriaItems);
      }

      existingDrafts[draftIndex] = { ...existingDrafts[draftIndex], ...appliedUpdates };
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          taskDrafts: existingDrafts as unknown as Prisma.InputJsonValue,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Remove document draft
export async function removeDocumentDraft(
  proposalUuid: string,
  companyUuid: string,
  draftUuid: string
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.documentDrafts as unknown as DocumentDraft[]) || [];
      const updatedDrafts = existingDrafts.filter(d => d.uuid !== draftUuid);
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          documentDrafts: updatedDrafts.length > 0
            ? (updatedDrafts as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Remove task draft
export async function removeTaskDraft(
  proposalUuid: string,
  companyUuid: string,
  draftUuid: string
): Promise<ProposalResponse> {
  const { updated, projectUuid } = await withLockedDraftProposal(
    proposalUuid,
    companyUuid,
    async (tx, proposal) => {
      const existingDrafts = (proposal.taskDrafts as unknown as TaskDraft[]) || [];
      const updatedDrafts = existingDrafts
        .filter(d => d.uuid !== draftUuid)
        .map(d => ({
          ...d,
          dependsOnDraftUuids: d.dependsOnDraftUuids?.filter(uuid => uuid !== draftUuid),
        }));
      const updated = await tx.proposal.update({
        where: { uuid: proposalUuid },
        data: {
          taskDrafts: updatedDrafts.length > 0
            ? (updatedDrafts as unknown as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        },
        include: {
          project: { select: { uuid: true, name: true } },
        },
      });
      return { updated, projectUuid: proposal.projectUuid };
    }
  );

  eventBus.emitChange({ companyUuid, projectUuid, entityType: "proposal", entityUuid: proposalUuid, action: "updated" });
  return formatProposalResponse(updated);
}

// Get lightweight proposal list with task counts (for filter dropdown)
export async function getProjectProposals(
  companyUuid: string,
  projectUuid: string,
): Promise<Array<{ uuid: string; title: string; sequenceNumber: number; taskCount: number }>> {
  const proposals = await prisma.proposal.findMany({
    where: { companyUuid, projectUuid, status: "approved" },
    select: {
      uuid: true,
      title: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  // Count tasks per proposal
  const taskCounts = await prisma.task.groupBy({
    by: ["proposalUuid"],
    where: {
      companyUuid,
      projectUuid,
      proposalUuid: { in: proposals.map(p => p.uuid) },
    },
    _count: true,
  });

  const countMap = new Map(taskCounts.map(tc => [tc.proposalUuid, tc._count]));

  return proposals.map((p, index) => ({
    uuid: p.uuid,
    title: p.title,
    sequenceNumber: index + 1,
    taskCount: countMap.get(p.uuid) ?? 0,
  }));
}
