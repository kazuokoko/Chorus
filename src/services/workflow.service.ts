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

export class WorkflowValidationError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WorkflowValidationError";
    this.code = code;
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
    return await db.$transaction(async (tx: Db) => {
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

  const adjacency = new Map<string, Array<Record<string, unknown>>>();
  for (const t of transitions) {
    const list = adjacency.get(t.fromStatusUuid) ?? [];
    list.push(t);
    adjacency.set(t.fromStatusUuid, list);
  }

  return {
    mode: config.mode,
    provenance,
    scopeUuid,
    templateUuid: config.templateUuid ?? null,
    templateRevisionAtOverride: config.templateRevisionAtOverride ?? null,
    statuses,
    transitions,
    adjacency,
    bindings,
    automationMode: config.automationMode,
    automationMaxConsecutive: clampAutomationMaxConsecutive(config.automationMaxConsecutive),
  };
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

    // Remap existing tasks in the same atomic copy. While inheriting, tasks
    // legitimately point at template status rows; once the project materializes
    // an override those references must move to the project-scoped copies, or a
    // later company-template migration/deletion could still reach into (or
    // strand) an override project. Task.status is deliberately untouched — this
    // is only a workflow-plane re-keying between equivalent statuses.
    for (const [templateStatusUuid, projectStatusUuid] of statusMap) {
      await tx.task.updateMany({
        where: { companyUuid, projectUuid, workflowStatusUuid: templateStatusUuid },
        data: { workflowStatusUuid: projectStatusUuid },
      });
    }

    const updated = await tx.projectWorkflowConfig.update({
      where: { projectUuid },
      data: {
        mode: "override",
        templateRevisionAtOverride: template.revision,
      },
    });

    return { config: updated, remapped: true, statusMap };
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
  const category = coreStatusToLifecycleCategory(coreStatus);
  const statuses = effective.statuses as Array<{
    uuid: string;
    lifecycleCategory: string;
    isInitial?: boolean | null;
    sortOrder?: number | null;
    archivedAt?: Date | null;
  }>;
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
