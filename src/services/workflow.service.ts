// src/services/workflow.service.ts
// Workflow engine persistence foundation — single read authority for the
// workflow state plane (templates, statuses, transitions, project configs,
// agent bindings, automation circuits).
//
// Scope of this module (task "Workflow data model, default template, and
// migration"): persistence + invariant helpers only. Runtime transition
// execution, REST/UI, the trigger pipeline, and MCP tools are later tasks.
//
// Key invariants enforced here:
// - every row is company-scoped and UUID-first;
// - a workflow graph has no duplicate edges, no self-loops, no dangling
//   status references, at least one initial and at least one terminal status;
// - at most one default template per company (lazy materialization is
//   idempotent);
// - project override is copy-on-first-edit: statuses/transitions are copied
//   into project scope and bindings are remapped to the copied rows;
// - automation safety limits are clamped to 1-20 (never disable-able);
// - exactly one automation circuit row per task.

import { prisma } from "@/lib/prisma";
import { eventBus } from "@/lib/event-bus";
import { ApiError } from "@/lib/api-handler";
import { createActivity } from "@/services/activity.service";
import { canActorAccessProject } from "@/services/project-access.service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

// ===== Constants =====

export const WORKFLOW_SCOPE_TYPES = ["template", "project"] as const;
export const LIFECYCLE_CATEGORIES = [
  "todo",
  "in_progress",
  "verification",
  "done",
  "closed",
] as const;
export const CORE_STATUSES = [
  "open",
  "assigned",
  "in_progress",
  "to_verify",
  "done",
  "closed",
] as const;
export const AUTOMATION_MODES = ["manual_gates", "agent_handoff", "full_auto"] as const;
export const AUTOMATION_POLICIES = [
  "inherit",
  "agent_allowed",
  "manual_only",
  "final_completion_allowed",
] as const;
export const PROJECT_WORKFLOW_MODES = ["inherit", "override"] as const;

export const WORKFLOW_KEY_REGEX = /^[a-z][a-z0-9_]{0,31}$/;

export const DEFAULT_AUTOMATION_MAX_CONSECUTIVE = 8;
export const MIN_AUTOMATION_MAX_CONSECUTIVE = 1;
export const MAX_AUTOMATION_MAX_CONSECUTIVE = 20;

export const DEFAULT_WORKFLOW_TEMPLATE_NAME = "Default Workflow";
export const DEFAULT_WORKFLOW_TEMPLATE_DESCRIPTION =
  "System-seeded default workflow matching the original four-column board.";

export interface DefaultWorkflowStatusSeed {
  key: string;
  label: string;
  color: string;
  sortOrder: number;
  lifecycleCategory: string;
  enterCoreStatus: string | null;
  isInitial: boolean;
  isTerminal: boolean;
}

/** The four-column default board, in column order. */
export const DEFAULT_WORKFLOW_STATUSES: readonly DefaultWorkflowStatusSeed[] = [
  {
    key: "todo",
    label: "To Do",
    color: "#6B7280",
    sortOrder: 0,
    lifecycleCategory: "todo",
    // null: preserve open/assigned according to assignment state.
    enterCoreStatus: null,
    isInitial: true,
    isTerminal: false,
  },
  {
    key: "in_progress",
    label: "In Progress",
    color: "#2563EB",
    sortOrder: 1,
    lifecycleCategory: "in_progress",
    enterCoreStatus: null,
    isInitial: false,
    isTerminal: false,
  },
  {
    key: "to_verify",
    label: "To Verify",
    color: "#D97706",
    sortOrder: 2,
    lifecycleCategory: "verification",
    enterCoreStatus: null,
    isInitial: false,
    isTerminal: false,
  },
  {
    key: "done",
    label: "Done",
    color: "#16A34A",
    sortOrder: 3,
    lifecycleCategory: "done",
    enterCoreStatus: null,
    isInitial: false,
    isTerminal: true,
  },
] as const;

export interface DefaultWorkflowTransitionSeed {
  key: string;
  label: string;
  fromKey: string;
  toKey: string;
  sortOrder: number;
}

/** Transitions matching the original fixed drag/drop behavior. */
export const DEFAULT_WORKFLOW_TRANSITIONS: readonly DefaultWorkflowTransitionSeed[] = [
  { key: "start", label: "Start", fromKey: "todo", toKey: "in_progress", sortOrder: 0 },
  { key: "submit", label: "Submit", fromKey: "in_progress", toKey: "to_verify", sortOrder: 0 },
  { key: "verify", label: "Verify", fromKey: "to_verify", toKey: "done", sortOrder: 0 },
  { key: "reopen", label: "Reopen", fromKey: "to_verify", toKey: "in_progress", sortOrder: 1 },
] as const;

// ===== Errors =====

export class WorkflowValidationError extends ApiError {
  constructor(code: string, message: string) {
    super(code, message, 400);
    this.name = "WorkflowValidationError";
  }
}

// ===== Pure helpers =====

/** Canonical machine-key normalization/validation. */
export function validateWorkflowKey(key: unknown): string {
  if (typeof key !== "string") return "";
  const normalized = key.trim().toLowerCase();
  return WORKFLOW_KEY_REGEX.test(normalized) ? normalized : "";
}

/**
 * Map a core lifecycle status onto its lifecycle category.
 * open/assigned -> todo, in_progress -> in_progress, to_verify -> verification,
 * done -> done, closed -> closed. Unknown statuses fall back to todo so lazy
 * resolution never strands a task.
 */
export function coreStatusToLifecycleCategory(coreStatus: string): string {
  switch (coreStatus) {
    case "in_progress":
      return "in_progress";
    case "to_verify":
      return "verification";
    case "done":
      return "done";
    case "closed":
      return "closed";
    case "open":
    case "assigned":
    default:
      return "todo";
  }
}

/** Category default core status used when no enterCoreStatus is configured. */
export function lifecycleCategoryDefaultCoreStatus(category: string): string {
  switch (category) {
    case "in_progress":
      return "in_progress";
    case "verification":
      return "to_verify";
    case "done":
      return "done";
    case "closed":
      return "closed";
    default:
      return "open";
  }
}

/**
 * Clamp the per-project automation safety limit. The budget is configurable
 * in [1, 20] and can never be disabled in v1; invalid input falls back to
 * the default of 8.
 */
export function clampAutomationMaxConsecutive(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : NaN;
  if (Number.isNaN(n)) return DEFAULT_AUTOMATION_MAX_CONSECUTIVE;
  if (n < MIN_AUTOMATION_MAX_CONSECUTIVE) return MIN_AUTOMATION_MAX_CONSECUTIVE;
  if (n > MAX_AUTOMATION_MAX_CONSECUTIVE) return MAX_AUTOMATION_MAX_CONSECUTIVE;
  return n;
}

interface GraphStatus {
  uuid: string;
  isInitial?: boolean | null;
  isTerminal?: boolean | null;
  archivedAt?: Date | null;
}

interface GraphTransition {
  fromStatusUuid: string;
  toStatusUuid: string;
}

/**
 * Validate a workflow graph's structural invariants. Throws
 * WorkflowValidationError on the first violation:
 * - duplicate edge (same from/to pair within the scope)
 * - self-loop edge
 * - dangling status reference (edge endpoint not in the status set)
 * - missing initial status / missing terminal status
 */
export function validateWorkflowGraph(
  statuses: GraphStatus[],
  transitions: GraphTransition[],
): void {
  const active = statuses.filter((s) => !s.archivedAt);
  if (!active.some((s) => s.isInitial)) {
    throw new WorkflowValidationError(
      "missing_initial_status",
      "Workflow requires at least one initial status",
    );
  }
  if (!active.some((s) => s.isTerminal)) {
    throw new WorkflowValidationError(
      "missing_terminal_status",
      "Workflow requires at least one terminal status",
    );
  }
  const known = new Set(active.map((s) => s.uuid));
  const seenEdges = new Set<string>();
  for (const t of transitions) {
    if (t.fromStatusUuid === t.toStatusUuid) {
      throw new WorkflowValidationError(
        "self_loop_transition",
        "Self-loop transitions are not supported",
      );
    }
    if (!known.has(t.fromStatusUuid) || !known.has(t.toStatusUuid)) {
      throw new WorkflowValidationError(
        "dangling_status_reference",
        "Transition references a status outside the workflow scope",
      );
    }
    const edgeKey = `${t.fromStatusUuid} ->${t.toStatusUuid}`;
    if (seenEdges.has(edgeKey)) {
      throw new WorkflowValidationError(
        "duplicate_transition",
        "Duplicate transition edge in workflow scope",
      );
    }
    seenEdges.add(edgeKey);
  }
}

/**
 * Validate agent-binding target shape:
 * - exactly one primary target (bare agent XOR agent instance)
 * - at most one backup target (bare agent XOR agent instance)
 */
export function validateBindingTargets(targets: {
  primaryAgentUuid?: string | null;
  primaryAgentInstanceUuid?: string | null;
  backupAgentUuid?: string | null;
  backupAgentInstanceUuid?: string | null;
}): void {
  const primaryCount =
    (targets.primaryAgentUuid ? 1 : 0) + (targets.primaryAgentInstanceUuid ? 1 : 0);
  if (primaryCount !== 1) {
    throw new WorkflowValidationError(
      "invalid_primary_target",
      "Binding requires exactly one primary target: a bare agent or an agent instance",
    );
  }
  const backupCount =
    (targets.backupAgentUuid ? 1 : 0) + (targets.backupAgentInstanceUuid ? 1 : 0);
  if (backupCount > 1) {
    throw new WorkflowValidationError(
      "invalid_backup_target",
      "Binding allows at most one backup target: a bare agent or an agent instance",
    );
  }
}

/**
 * Pick the default workflow status for a lifecycle category: non-archived
 * rows only, initial statuses first, then lowest sortOrder. Returns null when
 * the category has no usable status.
 */
export function resolveWorkflowStatusForLifecycleCategory<
  T extends { uuid: string; lifecycleCategory: string; isInitial?: boolean | null; sortOrder?: number | null; archivedAt?: Date | null },
>(statuses: T[], lifecycleCategory: string): T | null {
  const candidates = statuses
    .filter((s) => !s.archivedAt && s.lifecycleCategory === lifecycleCategory)
    .sort((a, b) => {
      const ai = a.isInitial ? 0 : 1;
      const bi = b.isInitial ? 0 : 1;
      if (ai !== bi) return ai - bi;
      return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
    });
  return candidates[0] ?? null;
}

// ===== Template / config materialization =====

/**
 * Lazily materialize the company default workflow template (idempotent).
 * Creates the template row plus the four seeded statuses and the four seeded
 * transitions in one transaction when missing.
 */
export async function ensureCompanyDefaultTemplate(
  companyUuid: string,
  createdByUuid?: string | null,
  db: Db = prisma,
) {
  const existing = await db.workflowTemplate.findFirst({
    where: { companyUuid, isDefault: true },
  });
  if (existing) return existing;

  try {
    // Interactive transaction clients do not expose $transaction. When the
    // caller has already transactionalized the write (notably reverse legacy
    // projection), execute the idempotent re-check/create sequence inline in
    // that existing transaction instead of attempting a nested transaction.
    const transactionalize = typeof db.$transaction === "function"
      ? (fn: (tx: Db) => unknown) => db.$transaction(fn)
      : async (fn: (tx: Db) => unknown) => fn(db);
    return await transactionalize(async (tx: Db) => {
    // Re-check inside the transaction to stay idempotent under concurrency.
    const inside = await tx.workflowTemplate.findFirst({
      where: { companyUuid, isDefault: true },
    });
    if (inside) return inside;

    const template = await tx.workflowTemplate.create({
      data: {
        companyUuid,
        name: DEFAULT_WORKFLOW_TEMPLATE_NAME,
        description: DEFAULT_WORKFLOW_TEMPLATE_DESCRIPTION,
        isDefault: true,
        revision: 1,
        createdByUuid: createdByUuid ?? null,
      },
    });

    const statusRows = [] as Array<{ uuid: string; key: string }>;
    for (const seed of DEFAULT_WORKFLOW_STATUSES) {
      const row = await tx.workflowStatus.create({
        data: {
          companyUuid,
          scopeType: "template",
          scopeUuid: template.uuid,
          key: seed.key,
          label: seed.label,
          color: seed.color,
          sortOrder: seed.sortOrder,
          lifecycleCategory: seed.lifecycleCategory,
          enterCoreStatus: seed.enterCoreStatus,
          isInitial: seed.isInitial,
          isTerminal: seed.isTerminal,
          isSystemSeeded: true,
        },
      });
      statusRows.push({ uuid: row.uuid, key: row.key });
    }

    const uuidByKey = new Map(statusRows.map((r) => [r.key, r.uuid]));
    for (const seed of DEFAULT_WORKFLOW_TRANSITIONS) {
      await tx.workflowTransition.create({
        data: {
          companyUuid,
          scopeType: "template",
          scopeUuid: template.uuid,
          key: seed.key,
          label: seed.label,
          fromStatusUuid: uuidByKey.get(seed.fromKey)!,
          toStatusUuid: uuidByKey.get(seed.toKey)!,
          sortOrder: seed.sortOrder,
          automationPolicy: "inherit",
          createdByUuid: createdByUuid ?? null,
        },
      });
    }

    return template;
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      const winner = await db.workflowTemplate.findFirst({
        where: { companyUuid, isDefault: true },
      });
      if (winner) return winner;
    }
    throw error;
  }
}

/**
 * Lazily materialize the project workflow config in inherit mode
 * (idempotent). The config carries the automation safety limit defaults.
 */
export async function ensureProjectWorkflowConfig(
  companyUuid: string,
  projectUuid: string,
  createdByUuid?: string | null,
  db: Db = prisma,
) {
  const existing = await db.projectWorkflowConfig.findUnique({
    where: { projectUuid },
  });
  if (existing) return existing;

  const template = await ensureCompanyDefaultTemplate(companyUuid, createdByUuid, db);
  return db.projectWorkflowConfig.create({
    data: {
      companyUuid,
      projectUuid,
      templateUuid: template.uuid,
      mode: "inherit",
      automationMode: "manual_gates",
      automationMaxConsecutive: DEFAULT_AUTOMATION_MAX_CONSECUTIVE,
      createdByUuid: createdByUuid ?? null,
    },
  });
}

// ===== Effective workflow resolution =====

export interface EffectiveWorkflow {
  mode: string;
  // template | project — where the effective statuses/transitions live.
  provenance: string;
  scopeUuid: string;
  templateUuid: string | null;
  templateRevisionAtOverride: number | null;
  statuses: Array<Record<string, unknown>>;
  transitions: Array<Record<string, unknown>>;
  // Adjacency map: fromStatusUuid -> transitions.
  adjacency: Map<string, Array<Record<string, unknown>>>;
  bindings: Array<Record<string, unknown>>;
  automationMode: string;
  automationMaxConsecutive: number;
}

/**
 * Resolve the effective workflow snapshot for a project:
 * inherit mode reads live template rows; override mode reads project-scoped
 * copies. Bindings key to whichever status UUIDs are effective.
 */
export async function getEffectiveWorkflow(
  companyUuid: string,
  projectUuid: string,
  db: Db = prisma,
): Promise<EffectiveWorkflow> {
  const config = await ensureProjectWorkflowConfig(companyUuid, projectUuid, null, db);

  let scopeType: string;
  let scopeUuid: string;
  let provenance: string;
  if (config.mode === "override") {
    scopeType = "project";
    scopeUuid = projectUuid;
    provenance = "project";
  } else {
    const template = config.templateUuid
      ? await db.workflowTemplate.findFirst({
          where: { companyUuid, uuid: config.templateUuid },
        })
      : await ensureCompanyDefaultTemplate(companyUuid, null, db);
    scopeType = "template";
    scopeUuid = template.uuid;
    provenance = "template";
  }

  const [statuses, transitions, bindings] = await Promise.all([
    db.workflowStatus.findMany({
      where: { companyUuid, scopeType, scopeUuid, archivedAt: null },
      orderBy: { sortOrder: "asc" },
    }),
    db.workflowTransition.findMany({
      where: { companyUuid, scopeType, scopeUuid },
      orderBy: { sortOrder: "asc" },
    }),
    db.workflowStatusAgentBinding.findMany({
      where: { companyUuid, projectUuid },
    }),
  ]);

  // Effective snapshots are authority data shared through service and REST
  // layers. Freeze rows/collections so accidental caller mutation cannot
  // diverge from the persisted graph within an operation.
  const immutableStatuses = Object.freeze(
    statuses.map((row: Record<string, unknown>) => Object.freeze({ ...row })),
  ) as Array<Record<string, unknown>>;
  const immutableTransitions = Object.freeze(
    transitions.map((row: Record<string, unknown>) => Object.freeze({ ...row })),
  ) as Array<Record<string, unknown>>;
  const immutableBindings = Object.freeze(
    bindings.map((row: Record<string, unknown>) => Object.freeze({ ...row })),
  ) as Array<Record<string, unknown>>;

  const adjacency = new Map<string, Array<Record<string, unknown>>>();
  for (const t of immutableTransitions) {
    const fromStatusUuid = t.fromStatusUuid as string;
    const list = adjacency.get(fromStatusUuid) ?? [];
    list.push(t);
    adjacency.set(fromStatusUuid, list);
  }

  return Object.freeze({
    mode: config.mode,
    provenance,
    scopeUuid,
    templateUuid: config.templateUuid ?? null,
    templateRevisionAtOverride: config.templateRevisionAtOverride ?? null,
    statuses: immutableStatuses,
    transitions: immutableTransitions,
    adjacency,
    bindings: immutableBindings,
    automationMode: config.automationMode,
    automationMaxConsecutive: clampAutomationMaxConsecutive(config.automationMaxConsecutive),
  });
}

// ===== Copy-on-first-project-override =====

/**
 * Materialize a project-local override by copying the inherited template's
 * statuses and transitions into project scope. Copy-on-first-edit semantics:
 *
 * - idempotent: an already-overridden project is returned unchanged;
 * - provenance: config.templateRevisionAtOverride captures the template
 *   revision at copy time; future template edits do not alter the project;
 * - remapping: transition endpoints are remapped to the copied status UUIDs
 *   and existing agent bindings are re-pointed from template status UUIDs to
 *   their project-scoped copies.
 */
export async function materializeProjectOverride(
  companyUuid: string,
  projectUuid: string,
  actorUuid?: string | null,
  db: Db = prisma,
) {
  const config = await ensureProjectWorkflowConfig(companyUuid, projectUuid, actorUuid, db);
  if (config.mode === "override") {
    return { config, remapped: false };
  }

  const template = config.templateUuid
    ? await db.workflowTemplate.findFirst({
        where: { companyUuid, uuid: config.templateUuid },
      })
    : await ensureCompanyDefaultTemplate(companyUuid, actorUuid, db);
  if (!template) {
    throw new WorkflowValidationError(
      "template_not_found",
      "Inherited workflow template not found for project",
    );
  }

  const templateStatuses = await db.workflowStatus.findMany({
    where: {
      companyUuid,
      scopeType: "template",
      scopeUuid: template.uuid,
      archivedAt: null,
    },
    orderBy: { sortOrder: "asc" },
  });
  const templateTransitions = await db.workflowTransition.findMany({
    where: { companyUuid, scopeType: "template", scopeUuid: template.uuid },
    orderBy: { sortOrder: "asc" },
  });

  validateWorkflowGraph(templateStatuses, templateTransitions);

  return db.$transaction(async (tx: Db) => {
    const current = await tx.projectWorkflowConfig.findUnique({ where: { projectUuid } });
    if (current.mode === "override") {
      return { config: current, remapped: false };
    }

    // Copy statuses into project scope, preserving key/order/metadata.
    const statusMap = new Map<string, string>();
    for (const s of templateStatuses) {
      const copy = await tx.workflowStatus.create({
        data: {
          companyUuid,
          scopeType: "project",
          scopeUuid: projectUuid,
          key: s.key,
          label: s.label,
          description: s.description,
          color: s.color,
          icon: s.icon,
          sortOrder: s.sortOrder,
          lifecycleCategory: s.lifecycleCategory,
          enterCoreStatus: s.enterCoreStatus,
          isInitial: s.isInitial,
          isTerminal: s.isTerminal,
          isSystemSeeded: false,
        },
      });
      statusMap.set(s.uuid, copy.uuid);
    }

    // Copy transitions with remapped endpoints.
    for (const t of templateTransitions) {
      const from = statusMap.get(t.fromStatusUuid);
      const to = statusMap.get(t.toStatusUuid);
      if (!from || !to) {
        throw new WorkflowValidationError(
          "dangling_status_reference",
          "Template transition references an archived or missing status",
        );
      }
      await tx.workflowTransition.create({
        data: {
          companyUuid,
          scopeType: "project",
          scopeUuid: projectUuid,
          key: t.key,
          label: t.label,
          fromStatusUuid: from,
          toStatusUuid: to,
          sortOrder: t.sortOrder,
          automationPolicy: t.automationPolicy,
          createdByUuid: actorUuid ?? null,
        },
      });
    }

    // Remap existing bindings from template status UUIDs to copied rows.
    const bindings = await tx.workflowStatusAgentBinding.findMany({
      where: { companyUuid, projectUuid },
    });
    for (const b of bindings) {
      const mapped = statusMap.get(b.statusUuid);
      if (mapped && mapped !== b.statusUuid) {
        await tx.workflowStatusAgentBinding.update({
          where: { uuid: b.uuid },
          data: { statusUuid: mapped },
        });
      }
    }

    // Existing tasks must continue to reference effective statuses after the
    // copy. Otherwise their inherited template UUIDs would become dangling as
    // soon as the project flips to override mode. Remap them key-for-key in
    // the same transaction; null/foreign dangling values are left for lazy
    // repair rather than guessed here. Task.status is deliberately untouched —
    // this is only a workflow-plane re-keying between equivalent statuses.
    let remappedTaskCount = 0;
    for (const [templateStatusUuid, projectStatusUuid] of statusMap) {
      const remapped = await tx.task.updateMany({
        where: { companyUuid, projectUuid, workflowStatusUuid: templateStatusUuid },
        data: { workflowStatusUuid: projectStatusUuid },
      });
      remappedTaskCount += remapped.count;
    }

    const updated = await tx.projectWorkflowConfig.update({
      where: { projectUuid },
      data: {
        mode: "override",
        templateRevisionAtOverride: template.revision,
      },
    });

    return { config: updated, remapped: true, statusMap, remappedTaskCount };
  });
}

// ===== Task backfill / lazy resolution =====

/**
 * Resolve the workflow status UUID a task should point at given its core
 * lifecycle status, using the project's effective workflow. Returns null when
 * no matching status exists (caller keeps the task untouched).
 */
export async function resolveTaskWorkflowStatusUuid(
  companyUuid: string,
  projectUuid: string,
  coreStatus: string,
  db: Db = prisma,
): Promise<string | null> {
  const effective = await getEffectiveWorkflow(companyUuid, projectUuid, db);
  return pickStatusUuidForCoreStatus(effective.statuses as ResetStatusRow[], coreStatus);
}

function pickStatusUuidForCoreStatus(
  statuses: Array<{
    uuid: string;
    lifecycleCategory: string;
    isInitial?: boolean | null;
    sortOrder?: number | null;
    archivedAt?: Date | null;
  }>,
  coreStatus: string,
): string | null {
  const category = coreStatusToLifecycleCategory(coreStatus);
  // The default template groups closed under done (no separate closed
  // column), so fall back through the documented chain before giving up.
  const fallbacks = [category];
  if (category === "closed") fallbacks.push("done");
  fallbacks.push("todo");
  for (const cat of fallbacks) {
    const target = resolveWorkflowStatusForLifecycleCategory(statuses, cat);
    if (target) return target.uuid;
  }
  return null;
}

/**
 * Lazy resolution for a single task: if workflowStatusUuid is null or
 * dangling (pointing at a status that no longer exists in the company),
 * recompute it from the core lifecycle status and persist the repair.
 * Task.status itself is never modified.
 */
export async function lazyResolveTaskWorkflowStatus(
  companyUuid: string,
  task: { uuid: string; projectUuid: string; status: string; workflowStatusUuid?: string | null },
  db: Db = prisma,
): Promise<string | null> {
  if (task.workflowStatusUuid) {
    const existing = await db.workflowStatus.findFirst({
      where: { companyUuid, uuid: task.workflowStatusUuid },
    });
    if (existing && !existing.archivedAt) return existing.uuid;
  }
  const resolved = await resolveTaskWorkflowStatusUuid(
    companyUuid,
    task.projectUuid,
    task.status,
    db,
  );
  if (resolved && resolved !== task.workflowStatusUuid) {
    await db.task.update({
      where: { uuid: task.uuid },
      data: { workflowStatusUuid: resolved },
    });
  }
  return resolved;
}

/**
 * Backfill every null/dangling task in a project. Returns the number of
 * tasks repaired. Task.status rows are never modified.
 */
export async function backfillProjectTaskWorkflowStatuses(
  companyUuid: string,
  projectUuid: string,
  db: Db = prisma,
): Promise<number> {
  const pending = await db.task.findMany({
    where: { companyUuid, projectUuid, workflowStatusUuid: null },
    select: { uuid: true, status: true },
  });
  let repaired = 0;
  for (const t of pending) {
    const resolved = await resolveTaskWorkflowStatusUuid(
      companyUuid,
      projectUuid,
      t.status,
      db,
    );
    if (resolved) {
      await db.task.update({
        where: { uuid: t.uuid },
        data: { workflowStatusUuid: resolved },
      });
      repaired += 1;
    }
  }
  return repaired;
}

// ===== Automation circuit =====

/**
 * Get-or-create the per-task automation circuit row. Exactly one row exists
 * per task (enforced by the unique taskUuid constraint + upsert), carrying
 * the consecutive automated-transition counter and paused state that make
 * loop protection deterministic.
 */
export async function getOrCreateAutomationCircuit(
  companyUuid: string,
  taskUuid: string,
  db: Db = prisma,
) {
  return db.workflowAutomationCircuit.upsert({
    where: { taskUuid },
    create: {
      companyUuid,
      taskUuid,
      consecutiveAutomatedCount: 0,
    },
    update: {},
  });
}

/** True when the circuit has reached the project's automation budget. */
export function isAutomationPaused(
  circuit: { consecutiveAutomatedCount: number; pausedAt?: Date | null } | null | undefined,
  automationMaxConsecutive: number,
): boolean {
  if (!circuit) return false;
  if (circuit.pausedAt) return true;
  return (
    circuit.consecutiveAutomatedCount >= clampAutomationMaxConsecutive(automationMaxConsecutive)
  );
}


// ===== REST/effective-snapshot serialization =====

/**
 * JSON-safe effective workflow snapshot. The service-internal snapshot uses a
 * Map for adjacency; REST consumers receive the same data as a plain object.
 * Arrays/objects are frozen so callers cannot mutate the authority snapshot.
 */
export function serializeEffectiveWorkflow(effective: EffectiveWorkflow) {
  const adjacency: Record<string, Array<Record<string, unknown>>> = {};
  for (const [fromStatusUuid, transitions] of effective.adjacency.entries()) {
    adjacency[fromStatusUuid] = transitions.map((transition) => ({ ...transition }));
  }
  return Object.freeze({
    mode: effective.mode,
    provenance: effective.provenance,
    scopeUuid: effective.scopeUuid,
    templateUuid: effective.templateUuid,
    templateRevisionAtOverride: effective.templateRevisionAtOverride,
    statuses: Object.freeze(effective.statuses.map((status) => Object.freeze({ ...status }))),
    transitions: Object.freeze(effective.transitions.map((transition) => Object.freeze({ ...transition }))),
    adjacency: Object.freeze(adjacency),
    bindings: Object.freeze(effective.bindings.map((binding) => Object.freeze({ ...binding }))),
    automationMode: effective.automationMode,
    automationMaxConsecutive: clampAutomationMaxConsecutive(effective.automationMaxConsecutive),
  });
}

function emitProjectWorkflowChanged(companyUuid: string, projectUuid: string) {
  eventBus.emitChange({
    companyUuid,
    projectUuid,
    entityType: "project",
    entityUuid: projectUuid,
    action: "updated",
  });
}

async function auditWorkflowConfigured(
  companyUuid: string,
  projectUuid: string,
  actor: { actorType?: string; actorUuid?: string | null },
  value: Record<string, unknown>,
) {
  await createActivity({
    companyUuid,
    projectUuid,
    targetType: "project",
    targetUuid: projectUuid,
    actorType: actor.actorType ?? "system",
    actorUuid: actor.actorUuid ?? "",
    action: "workflow_configured",
    value,
  });
}

function requireOneOf<T extends readonly string[]>(value: unknown, allowed: T, code: string, label: string): T[number] {
  if (typeof value === "string" && (allowed as readonly string[]).includes(value)) {
    return value as T[number];
  }
  throw new WorkflowValidationError(code, `${label} must be one of: ${allowed.join(", ")}`);
}

function optionalCoreStatus(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value === "string" && (CORE_STATUSES as readonly string[]).includes(value)) return value;
  throw new WorkflowValidationError("invalid_enter_core_status", "enterCoreStatus must be a valid core lifecycle status or null");
}

// ===== Project override / configuration service operations =====

export interface ProjectWorkflowSettingsInput {
  automationMode?: string;
  automationMaxConsecutive?: number;
}

function validateWorkflowSettings(input: ProjectWorkflowSettingsInput) {
  const data: { automationMode?: string; automationMaxConsecutive?: number } = {};
  if (input.automationMode !== undefined) {
    data.automationMode = requireOneOf(input.automationMode, AUTOMATION_MODES, "invalid_automation_mode", "automationMode");
  }
  if (input.automationMaxConsecutive !== undefined) {
    data.automationMaxConsecutive = clampAutomationMaxConsecutive(input.automationMaxConsecutive);
  }
  return data;
}

/**
 * Materialize the project override (copy-on-first-edit) and optionally update
 * project automation settings. This is the service authority behind
 * PUT /api/projects/:uuid/workflow/override.
 */
export async function materializeProjectWorkflowOverride(
  companyUuid: string,
  projectUuid: string,
  input: ProjectWorkflowSettingsInput,
  actor: { actorType?: string; actorUuid?: string | null },
  db: Db = prisma,
) {
  const settings = validateWorkflowSettings(input);
  const result = await materializeProjectOverride(companyUuid, projectUuid, actor.actorUuid ?? null, db);
  let config = result.config;
  if (Object.keys(settings).length > 0) {
    config = await db.projectWorkflowConfig.update({
      where: { projectUuid },
      data: settings,
    });
  }
  await auditWorkflowConfigured(companyUuid, projectUuid, actor, {
    operation: "materialize_override",
    remapped: Boolean(result.remapped),
    remappedTaskCount: result.remappedTaskCount ?? 0,
    templateUuid: config.templateUuid ?? null,
    templateRevisionAtOverride: config.templateRevisionAtOverride ?? null,
    automationMode: config.automationMode,
    automationMaxConsecutive: clampAutomationMaxConsecutive(config.automationMaxConsecutive),
  });
  emitProjectWorkflowChanged(companyUuid, projectUuid);
  return {
    config,
    remapped: Boolean(result.remapped),
    remappedTaskCount: result.remappedTaskCount ?? 0,
    workflow: serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid, db)),
  };
}

/** Update project automation mode/budget without otherwise changing the graph. */
export async function updateProjectWorkflowSettings(
  companyUuid: string,
  projectUuid: string,
  input: ProjectWorkflowSettingsInput,
  actor: { actorType?: string; actorUuid?: string | null },
  db: Db = prisma,
) {
  const settings = validateWorkflowSettings(input);
  if (Object.keys(settings).length === 0) {
    throw new WorkflowValidationError("empty_workflow_settings", "At least one workflow setting is required");
  }
  await ensureProjectWorkflowConfig(companyUuid, projectUuid, actor.actorUuid ?? null, db);
  const config = await db.projectWorkflowConfig.update({
    where: { projectUuid },
    data: settings,
  });
  await auditWorkflowConfigured(companyUuid, projectUuid, actor, {
    operation: "update_settings",
    automationMode: config.automationMode,
    automationMaxConsecutive: clampAutomationMaxConsecutive(config.automationMaxConsecutive),
  });
  emitProjectWorkflowChanged(companyUuid, projectUuid);
  return {
    config,
    workflow: serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid, db)),
  };
}

interface ProjectWorkflowStatusInput {
  key?: string;
  label?: string;
  description?: string | null;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number;
  lifecycleCategory?: string;
  enterCoreStatus?: string | null;
  isInitial?: boolean;
  isTerminal?: boolean;
  archived?: boolean;
  /**
   * FR-1: when archiving a status that tasks currently use, the editor must
   * pick a migration target (same lifecycle category, non-archived, different
   * status). Tasks on the archived status are remapped in the same audited
   * transaction. Ignored for non-archive updates.
   */
  migrationTargetStatusUuid?: string | null;
}

function validateStatusInput(input: ProjectWorkflowStatusInput, creating: boolean) {
  const data: Record<string, unknown> = {};
  if (input.key !== undefined) {
    const key = validateWorkflowKey(input.key);
    if (!key) throw new WorkflowValidationError("invalid_status_key", "Status key must be lowercase alphanumeric/underscore and start with a letter");
    data.key = key;
  }
  if (creating && !data.key) {
    throw new WorkflowValidationError("invalid_status_key", "Status key is required");
  }
  if (input.label !== undefined) {
    const label = typeof input.label === "string" ? input.label.trim() : "";
    if (!label) throw new WorkflowValidationError("invalid_status_label", "Status label cannot be empty");
    data.label = label;
  }
  if (creating && !data.label) {
    throw new WorkflowValidationError("invalid_status_label", "Status label is required");
  }
  if (input.description !== undefined) data.description = input.description || null;
  if (input.color !== undefined) data.color = input.color || null;
  if (input.icon !== undefined) data.icon = input.icon || null;
  if (input.sortOrder !== undefined) {
    if (typeof input.sortOrder !== "number" || !Number.isFinite(input.sortOrder)) {
      throw new WorkflowValidationError("invalid_sort_order", "sortOrder must be a finite number");
    }
    data.sortOrder = Math.trunc(input.sortOrder);
  }
  if (input.lifecycleCategory !== undefined) {
    data.lifecycleCategory = requireOneOf(input.lifecycleCategory, LIFECYCLE_CATEGORIES, "invalid_lifecycle_category", "lifecycleCategory");
  }
  if (creating && !data.lifecycleCategory) {
    throw new WorkflowValidationError("invalid_lifecycle_category", "lifecycleCategory is required");
  }
  const enterCoreStatus = optionalCoreStatus(input.enterCoreStatus);
  if (enterCoreStatus !== undefined) data.enterCoreStatus = enterCoreStatus;
  if (input.isInitial !== undefined) data.isInitial = Boolean(input.isInitial);
  if (input.isTerminal !== undefined) data.isTerminal = Boolean(input.isTerminal);
  return data;
}

async function findEffectiveStatus(
  companyUuid: string,
  projectUuid: string,
  statusUuid: string,
  db: Db = prisma,
) {
  const effective = await getEffectiveWorkflow(companyUuid, projectUuid, db);
  return {
    effective,
    status: effective.statuses.find((status) => status.uuid === statusUuid) as Record<string, unknown> | undefined,
  };
}

/**
 * Resolve a status UUID across copy-on-first-edit. When the project is still
 * inheriting, the UUID belongs to the template; materialization copies it into
 * project scope under the same immutable key, which is then used as the stable
 * remapping key.
 */
async function materializeAndResolveStatus(
  companyUuid: string,
  projectUuid: string,
  statusUuid: string,
  actorUuid: string | null,
  db: Db = prisma,
) {
  // In override mode, status administration must also reach archived rows so
  // an editor can unarchive or delete them. Effective resolution intentionally
  // exposes only active rows, so use a direct project-scope lookup first.
  const existingProjectRow = await db.workflowStatus.findFirst({
    where: { companyUuid, scopeType: "project", scopeUuid: projectUuid, uuid: statusUuid },
  });
  if (existingProjectRow) {
    return { before: null, after: null, status: existingProjectRow };
  }

  const before = await findEffectiveStatus(companyUuid, projectUuid, statusUuid, db);
  if (!before.status) {
    throw new WorkflowValidationError("status_not_found", "Workflow status not found in the effective project workflow");
  }
  await materializeProjectOverride(companyUuid, projectUuid, actorUuid, db);
  const copied = await db.workflowStatus.findFirst({
    where: {
      companyUuid,
      scopeType: "project",
      scopeUuid: projectUuid,
      key: before.status.key,
    },
  });
  if (!copied) {
    throw new WorkflowValidationError("status_not_found", "Workflow status was not materialized into the project override");
  }
  return { before, after: null, status: copied };
}

/** Create a status in the project-local override, materializing that override first. */
export async function createProjectWorkflowStatus(
  companyUuid: string,
  projectUuid: string,
  input: ProjectWorkflowStatusInput,
  actor: { actorType?: string; actorUuid?: string | null },
  db: Db = prisma,
) {
  const data = validateStatusInput(input, true);
  await materializeProjectOverride(companyUuid, projectUuid, actor.actorUuid ?? null, db);
  const effective = await getEffectiveWorkflow(companyUuid, projectUuid, db);
  if (effective.statuses.some((status) => status.key === data.key)) {
    throw new WorkflowValidationError("duplicate_status_key", "A workflow status with this key already exists");
  }
  const status = await db.workflowStatus.create({
    data: {
      companyUuid,
      scopeType: "project",
      scopeUuid: projectUuid,
      ...data,
    },
  });
  await auditWorkflowConfigured(companyUuid, projectUuid, actor, {
    operation: "create_status",
    statusUuid: status.uuid,
    key: status.key,
  });
  emitProjectWorkflowChanged(companyUuid, projectUuid);
  return {
    status,
    workflow: serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid, db)),
  };
}

/** Patch editable metadata/ordering/lifecycle mapping of a project override status. */
export async function updateProjectWorkflowStatus(
  companyUuid: string,
  projectUuid: string,
  statusUuid: string,
  input: ProjectWorkflowStatusInput,
  actor: { actorType?: string; actorUuid?: string | null },
  db: Db = prisma,
) {
  const data = validateStatusInput(input, false);
  delete data.key; // machine keys are immutable after creation
  if (input.archived !== undefined) data.archivedAt = input.archived ? new Date() : null;
  if (Object.keys(data).length === 0) {
    throw new WorkflowValidationError("empty_status_update", "At least one status field is required");
  }
  const resolved = await materializeAndResolveStatus(companyUuid, projectUuid, statusUuid, actor.actorUuid ?? null, db);

  const { status, migratedTaskCount } = await db.$transaction(async (tx: Db) => {
    // FR-1: archiving is blocked while tasks still use the status unless the
    // editor supplies a migration target — mirrors deleteProjectWorkflowStatus
    // so deletion and archival share the same protection.
    let archiveMigratedTaskCount = 0;
    if (input.archived === true) {
      const current = await tx.workflowStatus.findFirst({
        where: { companyUuid, scopeType: "project", scopeUuid: projectUuid, uuid: resolved.status.uuid as string },
      });
      if (!current) throw new WorkflowValidationError("status_not_found", "Workflow status not found in project override");
      const tasksInUse = await tx.task.findMany({
        where: { companyUuid, projectUuid, workflowStatusUuid: current.uuid },
        select: { uuid: true },
      });
      if (tasksInUse.length > 0) {
        if (!input.migrationTargetStatusUuid) {
          throw new WorkflowValidationError("status_in_use", "Workflow status is in use; provide migrationTargetStatusUuid");
        }
        const target = await tx.workflowStatus.findFirst({
          where: {
            companyUuid,
            scopeType: "project",
            scopeUuid: projectUuid,
            uuid: input.migrationTargetStatusUuid,
            archivedAt: null,
          },
        });
        if (!target) throw new WorkflowValidationError("migration_target_not_found", "Migration target workflow status not found");
        if (target.uuid === current.uuid) {
          throw new WorkflowValidationError("invalid_migration_target", "Migration target must differ from the archived status");
        }
        if (target.lifecycleCategory !== current.lifecycleCategory) {
          throw new WorkflowValidationError("invalid_migration_target", "Migration target must have the same lifecycle category");
        }
        await tx.task.updateMany({
          where: { companyUuid, projectUuid, workflowStatusUuid: current.uuid },
          data: { workflowStatusUuid: target.uuid },
        });
        archiveMigratedTaskCount = tasksInUse.length;
      }
    }

    const updated = await tx.workflowStatus.update({
      where: { uuid: resolved.status.uuid as string },
      data,
    });
    const [statuses, transitions] = await Promise.all([
      tx.workflowStatus.findMany({
        where: { companyUuid, scopeType: "project", scopeUuid: projectUuid },
      }),
      tx.workflowTransition.findMany({
        where: { companyUuid, scopeType: "project", scopeUuid: projectUuid },
      }),
    ]);
    validateWorkflowGraph(statuses, transitions);
    return { status: updated, migratedTaskCount: archiveMigratedTaskCount };
  });

  await auditWorkflowConfigured(companyUuid, projectUuid, actor, {
    operation: input.archived ? "archive_status" : "update_status",
    statusUuid: status.uuid,
    key: status.key,
    archived: Boolean(status.archivedAt),
    ...(input.archived
      ? {
          migrationTargetStatusUuid: input.migrationTargetStatusUuid ?? null,
          migratedTaskCount,
        }
      : {}),
  });
  emitProjectWorkflowChanged(companyUuid, projectUuid);
  return {
    status,
    workflow: serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid, db)),
  };
}

/**
 * Delete a project override status. Tasks using it require an explicit migration
 * target in the same lifecycle category; the task remapping, edge/binding
 * cleanup, and status deletion are atomic and the remaining graph is revalidated.
 */
export async function deleteProjectWorkflowStatus(
  companyUuid: string,
  projectUuid: string,
  statusUuid: string,
  options: { migrationTargetStatusUuid?: string | null },
  actor: { actorType?: string; actorUuid?: string | null },
  db: Db = prisma,
) {
  const resolved = await materializeAndResolveStatus(companyUuid, projectUuid, statusUuid, actor.actorUuid ?? null, db);
  const projectStatusUuid = resolved.status.uuid as string;

  const result = await db.$transaction(async (tx: Db) => {
    const current = await tx.workflowStatus.findFirst({
      where: { companyUuid, scopeType: "project", scopeUuid: projectUuid, uuid: projectStatusUuid },
    });
    if (!current) throw new WorkflowValidationError("status_not_found", "Workflow status not found in project override");

    const tasksInUse = await tx.task.findMany({
      where: { companyUuid, projectUuid, workflowStatusUuid: projectStatusUuid },
      select: { uuid: true },
    });
    if (tasksInUse.length > 0) {
      if (!options.migrationTargetStatusUuid) {
        throw new WorkflowValidationError("status_in_use", "Workflow status is in use; provide migrationTargetStatusUuid");
      }
      const target = await tx.workflowStatus.findFirst({
        where: {
          companyUuid,
          scopeType: "project",
          scopeUuid: projectUuid,
          uuid: options.migrationTargetStatusUuid,
          archivedAt: null,
        },
      });
      if (!target) throw new WorkflowValidationError("migration_target_not_found", "Migration target workflow status not found");
      if (target.uuid === current.uuid) {
        throw new WorkflowValidationError("invalid_migration_target", "Migration target must differ from the deleted status");
      }
      if (target.lifecycleCategory !== current.lifecycleCategory) {
        throw new WorkflowValidationError("invalid_migration_target", "Migration target must have the same lifecycle category");
      }
      await tx.task.updateMany({
        where: { companyUuid, projectUuid, workflowStatusUuid: current.uuid },
        data: { workflowStatusUuid: target.uuid },
      });
    }

    await tx.workflowTransition.deleteMany({
      where: {
        companyUuid,
        scopeType: "project",
        scopeUuid: projectUuid,
        OR: [{ fromStatusUuid: current.uuid }, { toStatusUuid: current.uuid }],
      },
    });
    await tx.workflowStatusAgentBinding.deleteMany({
      where: { companyUuid, projectUuid, statusUuid: current.uuid },
    });
    await tx.workflowStatus.delete({ where: { uuid: current.uuid } });

    const [statuses, transitions] = await Promise.all([
      tx.workflowStatus.findMany({ where: { companyUuid, scopeType: "project", scopeUuid: projectUuid } }),
      tx.workflowTransition.findMany({ where: { companyUuid, scopeType: "project", scopeUuid: projectUuid } }),
    ]);
    validateWorkflowGraph(statuses, transitions);
    return { deletedUuid: current.uuid, migratedTaskCount: tasksInUse.length };
  });

  await auditWorkflowConfigured(companyUuid, projectUuid, actor, {
    operation: "delete_status",
    statusUuid: result.deletedUuid,
    migrationTargetStatusUuid: options.migrationTargetStatusUuid ?? null,
    migratedTaskCount: result.migratedTaskCount,
  });
  emitProjectWorkflowChanged(companyUuid, projectUuid);
  return {
    ...result,
    workflow: serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid, db)),
  };
}

// ===== Transition graph replacement =====

export interface ProjectWorkflowTransitionInput {
  key?: string;
  label?: string | null;
  fromStatusUuid?: string;
  toStatusUuid?: string;
  fromStatusKey?: string;
  toStatusKey?: string;
  sortOrder?: number;
  automationPolicy?: string;
}

/**
 * Atomically replace the project override transition graph. Endpoints may be
 * project status UUIDs or immutable status keys; keys are the stable contract
 * across the copy-on-first-edit remapping boundary.
 */
export async function replaceProjectWorkflowTransitions(
  companyUuid: string,
  projectUuid: string,
  inputs: ProjectWorkflowTransitionInput[],
  actor: { actorType?: string; actorUuid?: string | null },
  db: Db = prisma,
) {
  if (!Array.isArray(inputs)) {
    throw new WorkflowValidationError("invalid_transitions", "transitions must be an array");
  }
  await materializeProjectOverride(companyUuid, projectUuid, actor.actorUuid ?? null, db);
  const effective = await getEffectiveWorkflow(companyUuid, projectUuid, db);
  const statuses = effective.statuses as Array<{ uuid: string; key: string }>;
  const byUuid = new Map(statuses.map((status) => [status.uuid, status]));
  const byKey = new Map(statuses.map((status) => [status.key, status]));

  const rows = inputs.map((input, index) => {
    const from = (input.fromStatusUuid && byUuid.get(input.fromStatusUuid))
      || (input.fromStatusKey && byKey.get(validateWorkflowKey(input.fromStatusKey)))
      || null;
    const to = (input.toStatusUuid && byUuid.get(input.toStatusUuid))
      || (input.toStatusKey && byKey.get(validateWorkflowKey(input.toStatusKey)))
      || null;
    if (!from || !to) {
      throw new WorkflowValidationError("dangling_status_reference", `Transition ${index + 1} references an unknown workflow status`);
    }
    const key = input.key === undefined ? `transition_${index + 1}` : validateWorkflowKey(input.key);
    if (!key) throw new WorkflowValidationError("invalid_transition_key", "Transition keys must be lowercase alphanumeric/underscore");
    return {
      companyUuid,
      scopeType: "project",
      scopeUuid: projectUuid,
      key,
      label: input.label || null,
      fromStatusUuid: from.uuid,
      toStatusUuid: to.uuid,
      sortOrder: typeof input.sortOrder === "number" && Number.isFinite(input.sortOrder) ? Math.trunc(input.sortOrder) : index,
      automationPolicy: input.automationPolicy === undefined
        ? "inherit"
        : requireOneOf(input.automationPolicy, AUTOMATION_POLICIES, "invalid_automation_policy", "automationPolicy"),
      createdByUuid: actor.actorUuid ?? null,
    };
  });

  const keys = new Set<string>();
  for (const row of rows) {
    if (keys.has(row.key)) throw new WorkflowValidationError("duplicate_transition_key", "Transition keys must be unique within the workflow");
    keys.add(row.key);
  }
  validateWorkflowGraph(statuses, rows);

  await db.$transaction(async (tx: Db) => {
    await tx.workflowTransition.deleteMany({
      where: { companyUuid, scopeType: "project", scopeUuid: projectUuid },
    });
    if (rows.length > 0) {
      await tx.workflowTransition.createMany({ data: rows });
    }
  });

  await auditWorkflowConfigured(companyUuid, projectUuid, actor, {
    operation: "replace_transitions",
    transitionCount: rows.length,
  });
  emitProjectWorkflowChanged(companyUuid, projectUuid);
  return {
    transitionCount: rows.length,
    workflow: serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid, db)),
  };
}

// ===== Agent binding management =====

export interface ProjectWorkflowBindingInput {
  primaryAgentUuid?: string | null;
  primaryAgentInstanceUuid?: string | null;
  backupAgentUuid?: string | null;
  backupAgentInstanceUuid?: string | null;
  instructions?: string | null;
  enabled?: boolean;
}

async function validateBindingTargetAccess(
  companyUuid: string,
  projectUuid: string,
  input: ProjectWorkflowBindingInput,
  db: Db = prisma,
) {
  const validateAgent = async (agentUuid: string, label: string) => {
    const agent = await db.agent.findFirst({
      where: { companyUuid, uuid: agentUuid },
      select: { uuid: true, ownerUuid: true },
    });
    if (!agent) throw new WorkflowValidationError("binding_target_not_found", `${label} agent not found`);
    const allowed = await canActorAccessProject(companyUuid, { type: "agent", uuid: agentUuid }, projectUuid, "viewer", db);
    if (!allowed) throw new WorkflowValidationError("binding_target_access_denied", `${label} agent does not have access to this project`);
  };
  const validateInstance = async (instanceUuid: string, label: string) => {
    const instance = await db.agentInstance.findFirst({
      where: { companyUuid, uuid: instanceUuid },
      select: { agentUuid: true },
    });
    if (!instance) throw new WorkflowValidationError("binding_target_not_found", `${label} agent instance not found`);
    await validateAgent(instance.agentUuid, label);
  };

  if (input.primaryAgentUuid) await validateAgent(input.primaryAgentUuid, "Primary");
  if (input.primaryAgentInstanceUuid) await validateInstance(input.primaryAgentInstanceUuid, "Primary");
  if (input.backupAgentUuid) await validateAgent(input.backupAgentUuid, "Backup");
  if (input.backupAgentInstanceUuid) await validateInstance(input.backupAgentInstanceUuid, "Backup");
}

/** Create/update the one agent binding row for a workflow status. */
export async function upsertProjectWorkflowStatusBinding(
  companyUuid: string,
  projectUuid: string,
  statusUuid: string,
  input: ProjectWorkflowBindingInput,
  actor: { actorType?: string; actorUuid?: string | null },
  db: Db = prisma,
) {
  validateBindingTargets(input);
  const resolved = await materializeAndResolveStatus(companyUuid, projectUuid, statusUuid, actor.actorUuid ?? null, db);
  await validateBindingTargetAccess(companyUuid, projectUuid, input, db);

  const data = {
    primaryAgentUuid: input.primaryAgentUuid ?? null,
    primaryAgentInstanceUuid: input.primaryAgentInstanceUuid ?? null,
    backupAgentUuid: input.backupAgentUuid ?? null,
    backupAgentInstanceUuid: input.backupAgentInstanceUuid ?? null,
    instructions: input.instructions ?? null,
    enabled: input.enabled !== false,
  };
  const binding = await db.workflowStatusAgentBinding.upsert({
    where: {
      projectUuid_statusUuid: {
        projectUuid,
        statusUuid: resolved.status.uuid as string,
      },
    },
    create: {
      companyUuid,
      projectUuid,
      statusUuid: resolved.status.uuid as string,
      ...data,
    },
    update: data,
  });

  await auditWorkflowConfigured(companyUuid, projectUuid, actor, {
    operation: "upsert_agent_binding",
    bindingUuid: binding.uuid,
    statusUuid: binding.statusUuid,
    enabled: binding.enabled,
  });
  emitProjectWorkflowChanged(companyUuid, projectUuid);
  return {
    binding,
    workflow: serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid, db)),
  };
}

/** Disable/remove automation authority for a status while preserving audit history. */
export async function deleteProjectWorkflowStatusBinding(
  companyUuid: string,
  projectUuid: string,
  statusUuid: string,
  actor: { actorType?: string; actorUuid?: string | null },
  db: Db = prisma,
) {
  const resolved = await materializeAndResolveStatus(companyUuid, projectUuid, statusUuid, actor.actorUuid ?? null, db);
  const deleted = await db.workflowStatusAgentBinding.deleteMany({
    where: { companyUuid, projectUuid, statusUuid: resolved.status.uuid as string },
  });
  await auditWorkflowConfigured(companyUuid, projectUuid, actor, {
    operation: "delete_agent_binding",
    statusUuid: resolved.status.uuid as string,
    deleted: deleted.count,
  });
  emitProjectWorkflowChanged(companyUuid, projectUuid);
  return { deleted: deleted.count };
}

// ===== Reset to template =====

type ResetStatusRow = {
  uuid: string;
  key: string;
  label: string;
  lifecycleCategory: string;
  sortOrder: number;
  isInitial: boolean;
  isTerminal: boolean;
  archivedAt: Date | null;
};

/**
 * Template columns that tasks of a project column may move to on reset. Closed
 * tasks fall back to Done when the template has no Closed column, matching how
 * the board already groups them.
 */
function resetTargetsFor(lifecycleCategory: string, templateStatuses: ResetStatusRow[]): ResetStatusRow[] {
  const same = templateStatuses.filter((status) => status.lifecycleCategory === lifecycleCategory);
  if (same.length > 0 || lifecycleCategory !== "closed") return same;
  return templateStatuses.filter((status) => status.lifecycleCategory === "done");
}

async function loadResetContext(
  companyUuid: string,
  projectUuid: string,
  templateUuid: string | null,
  actorUuid: string | null,
  db: Db,
) {
  const template = templateUuid
    ? await db.workflowTemplate.findFirst({ where: { companyUuid, uuid: templateUuid } })
    : await ensureCompanyDefaultTemplate(companyUuid, actorUuid, db);
  if (!template) throw new WorkflowValidationError("template_not_found", "Workflow template not found");
  const projectStatuses = await db.workflowStatus.findMany({
    where: { companyUuid, scopeType: "project", scopeUuid: projectUuid },
    orderBy: { sortOrder: "asc" },
  }) as ResetStatusRow[];
  const templateStatuses = await db.workflowStatus.findMany({
    where: { companyUuid, scopeType: "template", scopeUuid: template.uuid, archivedAt: null },
    orderBy: { sortOrder: "asc" },
  }) as ResetStatusRow[];
  const templateTransitions = await db.workflowTransition.findMany({ where: { companyUuid, scopeType: "template", scopeUuid: template.uuid } });
  return { template, projectStatuses, templateStatuses, templateTransitions };
}

/**
 * Tasks not linked to any project column yet (new or dangling), grouped by the
 * column the board shows them in.
 */
async function unlinkedResetTasks(companyUuid: string, projectUuid: string, projectStatuses: ResetStatusRow[], db: Db) {
  const where = {
    companyUuid,
    projectUuid,
    OR: [
      { workflowStatusUuid: null },
      { workflowStatusUuid: { notIn: projectStatuses.map((status) => status.uuid) } },
    ],
  };
  const groups = await db.task.groupBy({ by: ["status"], where, _count: { _all: true } }) as Array<{
    status: string;
    _count: { _all: number };
  }>;
  return groups.map((group) => ({
    where: { ...where, status: group.status },
    count: group._count._all,
    columnUuid: pickStatusUuidForCoreStatus(projectStatuses, group.status),
  }));
}

/**
 * Preview a reset: where each project column's tasks can go, and what would
 * make the reset fail. The UI uses it to warn before anything is submitted.
 */
export async function getProjectWorkflowResetPlan(
  companyUuid: string,
  projectUuid: string,
  actorUuid: string | null,
  db: Db = prisma,
) {
  const config = await ensureProjectWorkflowConfig(companyUuid, projectUuid, actorUuid, db);
  const { projectStatuses, templateStatuses, templateTransitions } = await loadResetContext(
    companyUuid, projectUuid, config.templateUuid, actorUuid, db,
  );
  let templateError: string | null = null;
  try {
    validateWorkflowGraph(templateStatuses, templateTransitions);
  } catch (error) {
    if (!(error instanceof WorkflowValidationError)) throw error;
    templateError = error.message;
  }
  const counts = await db.task.groupBy({
    by: ["workflowStatusUuid"],
    where: { companyUuid, projectUuid, workflowStatusUuid: { in: projectStatuses.map((status) => status.uuid) } },
    _count: { _all: true },
  }) as Array<{ workflowStatusUuid: string | null; _count: { _all: number } }>;
  const taskCounts = new Map(counts.map((row) => [row.workflowStatusUuid, row._count._all]));
  for (const { columnUuid, count } of await unlinkedResetTasks(companyUuid, projectUuid, projectStatuses, db)) {
    if (columnUuid) taskCounts.set(columnUuid, (taskCounts.get(columnUuid) ?? 0) + count);
  }

  const columns = projectStatuses
    .map((status) => {
      const targets = resetTargetsFor(status.lifecycleCategory, templateStatuses);
      const taskCount = taskCounts.get(status.uuid) ?? 0;
      return {
        uuid: status.uuid,
        key: status.key,
        label: status.label,
        lifecycleCategory: status.lifecycleCategory,
        archived: status.archivedAt != null,
        taskCount,
        targets: targets.map(({ uuid, key, label }) => ({ uuid, key, label })),
        defaultTargetUuid: (targets.find((target) => target.key === status.key) ?? targets[0])?.uuid ?? null,
        blocked: taskCount > 0 && targets.length === 0,
      };
    })
    .filter((column) => !column.archived || column.taskCount > 0);
  return {
    columns,
    templateError,
    canReset: templateError === null && columns.every((column) => !column.blocked),
  };
}

/**
 * Reset a project override back to live template inheritance. Every task using
 * a project-local status must have an explicit mapping to an active template
 * status allowed by resetTargetsFor. Destructive cleanup and task remapping are
 * atomic.
 */
export async function resetProjectWorkflowToTemplate(
  companyUuid: string,
  projectUuid: string,
  migrationMap: Record<string, string>,
  actor: { actorType?: string; actorUuid?: string | null },
  db: Db = prisma,
) {
  const config = await ensureProjectWorkflowConfig(companyUuid, projectUuid, actor.actorUuid ?? null, db);
  if (config.mode === "inherit") {
    return {
      reset: false,
      migratedTaskCount: 0,
      workflow: serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid, db)),
    };
  }
  const { template, projectStatuses, templateStatuses, templateTransitions } = await loadResetContext(
    companyUuid, projectUuid, config.templateUuid, actor.actorUuid ?? null, db,
  );
  validateWorkflowGraph(templateStatuses, templateTransitions);
  const projectByUuid = new Map(projectStatuses.map((status) => [status.uuid, status]));
  const templateByUuid = new Map(templateStatuses.map((status) => [status.uuid, status]));
  const templateByKey = new Map(templateStatuses.map((status) => [status.key, status]));

  const normalizedMap = new Map<string, string>();
  for (const [from, rawTarget] of Object.entries(migrationMap ?? {})) {
    const source = projectByUuid.get(from);
    const target = templateByUuid.get(rawTarget) ?? templateByKey.get(validateWorkflowKey(rawTarget));
    if (!source) throw new WorkflowValidationError("migration_source_not_found", `Migration source ${from} is not a project workflow status`);
    if (!target) throw new WorkflowValidationError("migration_target_not_found", `Migration target ${rawTarget} is not an active template workflow status`);
    if (!resetTargetsFor(source.lifecycleCategory, templateStatuses).some((status) => status.uuid === target.uuid)) {
      throw new WorkflowValidationError("invalid_migration_target", "Reset migration targets must preserve lifecycle category");
    }
    normalizedMap.set(from, target.uuid);
  }

  const migratedTaskCount = await db.$transaction(async (tx: Db) => {
    // Link stragglers first so they follow the same migration map as the rest.
    for (const { where, columnUuid } of await unlinkedResetTasks(companyUuid, projectUuid, projectStatuses, tx)) {
      if (columnUuid) await tx.task.updateMany({ where, data: { workflowStatusUuid: columnUuid } });
    }
    // One statement per column: updating task by task could outlast the
    // transaction timeout on a large board.
    let migrated = 0;
    for (const [from, to] of normalizedMap) {
      const { count } = await tx.task.updateMany({
        where: { companyUuid, projectUuid, workflowStatusUuid: from },
        data: { workflowStatusUuid: to },
      });
      migrated += count;
    }
    const unmapped = await tx.task.findFirst({
      where: {
        companyUuid,
        projectUuid,
        workflowStatusUuid: { in: projectStatuses.map((status) => status.uuid) },
      },
      select: { uuid: true, workflowStatusUuid: true },
    });
    if (unmapped) {
      const label = projectStatuses.find((status) => status.uuid === unmapped.workflowStatusUuid)?.label;
      throw new WorkflowValidationError(
        "missing_status_migration",
        `Column "${label}" still has tasks but no template column to move them to`,
      );
    }
    await tx.workflowStatusAgentBinding.deleteMany({ where: { companyUuid, projectUuid } });
    await tx.workflowTransition.deleteMany({ where: { companyUuid, scopeType: "project", scopeUuid: projectUuid } });
    await tx.workflowStatus.deleteMany({ where: { companyUuid, scopeType: "project", scopeUuid: projectUuid } });
    await tx.projectWorkflowConfig.update({
      where: { projectUuid },
      data: { mode: "inherit", templateRevisionAtOverride: null, templateUuid: template.uuid },
    });
    return migrated;
  });

  await auditWorkflowConfigured(companyUuid, projectUuid, actor, {
    operation: "reset_to_template",
    templateUuid: template.uuid,
    migratedTaskCount,
  });
  emitProjectWorkflowChanged(companyUuid, projectUuid);
  return {
    reset: true,
    migratedTaskCount,
    workflow: serializeEffectiveWorkflow(await getEffectiveWorkflow(companyUuid, projectUuid, db)),
  };
}
