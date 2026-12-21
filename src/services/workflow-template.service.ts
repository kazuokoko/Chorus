// src/services/workflow-template.service.ts
// Company default workflow-template management: read, atomic update with
// revision bump, archive/delete with in-use protection and cross-project
// migration. Project overrides are never touched here — copy-on-first-edit
// materialization means template edits reach only inherit-mode projects.
//
// Runtime transition execution, project override editing and MCP tools are
// separate tasks; this module is the workspace-settings management surface.

import { prisma } from "@/lib/prisma";
import {
  AUTOMATION_POLICIES,
  CORE_STATUSES,
  LIFECYCLE_CATEGORIES,
  WorkflowValidationError,
  ensureCompanyDefaultTemplate,
  validateWorkflowGraph,
  validateWorkflowKey,
} from "@/services/workflow.service";
import { createActivityInTx } from "@/services/activity.service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

// ===== Errors =====

/** In-use protection failure, carrying structured usage details for the UI. */
export class TemplateStatusInUseError extends Error {
  code = "status_in_use";
  statusUuid: string;
  statusKey: string;
  usageCount: number;
  projectCount: number;
  constructor(statusUuid: string, statusKey: string, usageCount: number, projectCount: number) {
    super(
      `Workflow status "${statusKey}" is used by ${usageCount} task(s) across ${projectCount} project(s); supply a migration target`,
    );
    this.name = "TemplateStatusInUseError";
    this.statusUuid = statusUuid;
    this.statusKey = statusKey;
    this.usageCount = usageCount;
    this.projectCount = projectCount;
  }
}

// ===== Inherit-scope resolution =====

/**
 * Projects in mode=override own project-scoped copies and must NEVER be
 * mutated by company-template operations. Every project without an override
 * config row is effectively inheriting: wave-1 lazy resolution
 * (ensureProjectWorkflowConfig) materializes missing configs in inherit
 * mode, so absence of an override row means the project reads the live
 * template. Usage discovery, task migration, binding migration and audit
 * grouping are therefore scoped to projects NOT in this override set.
 */
export async function listOverrideProjectUuids(companyUuid: string, db: Db): Promise<string[]> {
  const rows = await db.projectWorkflowConfig.findMany({
    where: { companyUuid, mode: "override" },
    select: { projectUuid: true },
  });
  return rows.map((r: { projectUuid: string }) => r.projectUuid);
}

// ===== Migration target compatibility =====

/**
 * Migration moves tasks between workflow statuses without touching
 * Task.status (the core lifecycle plane is synchronized by the transition
 * engine, which is a separate task). To keep the two planes from diverging,
 * a migration target must be lifecycle-compatible with the source: same
 * lifecycleCategory and same enterCoreStatus. Moving a task across
 * categories (e.g. in_progress -> done) would silently re-classify its
 * board state while its core lifecycle still says in_progress, so such
 * targets are rejected.
 */
export function assertLifecycleCompatibleTarget(
  source: { key?: string; lifecycleCategory: string; enterCoreStatus?: string | null },
  target: { key?: string; lifecycleCategory: string; enterCoreStatus?: string | null },
): void {
  if (
    source.lifecycleCategory !== target.lifecycleCategory ||
    (source.enterCoreStatus ?? null) !== (target.enterCoreStatus ?? null)
  ) {
    throw new WorkflowValidationError(
      "incompatible_migration_target",
      `Migration target must be lifecycle-compatible with the source status (same lifecycleCategory and enterCoreStatus): ` +
        `"${source.key ?? "source"}" (${source.lifecycleCategory}) cannot migrate to "${target.key ?? "target"}" (${target.lifecycleCategory})`,
    );
  }
}

// ===== Input types =====

export interface TemplateStatusInput {
  uuid?: string | null;
  key: string;
  label: string;
  description?: string | null;
  color?: string | null;
  icon?: string | null;
  sortOrder?: number | null;
  lifecycleCategory: string;
  enterCoreStatus?: string | null;
  isInitial?: boolean;
  isTerminal?: boolean;
}

export interface TemplateTransitionInput {
  key: string;
  label?: string | null;
  fromKey: string;
  toKey: string;
  sortOrder?: number | null;
  automationPolicy?: string | null;
}

export interface UpdateTemplateInput {
  name?: string | null;
  description?: string | null;
  statuses: TemplateStatusInput[];
  transitions: TemplateTransitionInput[];
  // removedStatusUuid -> target status key or uuid (for in-use removed rows)
  statusMigrations?: Record<string, string>;
}

export interface MigrationSummary {
  statusUuid: string;
  statusKey: string;
  targetStatusUuid: string;
  targetStatusKey: string;
  tasksMigrated: number;
  projectsAffected: number;
  bindingsRemapped: number;
  bindingsDropped: number;
}

// ===== Read =====

/**
 * Read the company default template with its statuses (including archived
 * rows, for the management UI) and transitions. Lazily materializes the
 * seeded default when the company has none yet.
 */
export async function getCompanyDefaultTemplateDetail(companyUuid: string, db: Db = prisma) {
  const template = await ensureCompanyDefaultTemplate(companyUuid, null, db);
  const [statuses, transitions] = await Promise.all([
    db.workflowStatus.findMany({
      where: { companyUuid, scopeType: "template", scopeUuid: template.uuid },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
    db.workflowTransition.findMany({
      where: { companyUuid, scopeType: "template", scopeUuid: template.uuid },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    }),
  ]);
  return { template, statuses, transitions };
}

// ===== Shared validation helpers =====

function validateStatusInputs(statuses: TemplateStatusInput[]): void {
  if (!Array.isArray(statuses) || statuses.length === 0) {
    throw new WorkflowValidationError("empty_statuses", "Workflow requires at least one status");
  }
  const seenKeys = new Set<string>();
  for (const s of statuses) {
    const key = validateWorkflowKey(s.key);
    if (!key) {
      throw new WorkflowValidationError(
        "invalid_status_key",
        `Invalid workflow status key: ${String(s.key)}`,
      );
    }
    if (seenKeys.has(key)) {
      throw new WorkflowValidationError("duplicate_status_key", `Duplicate status key: ${key}`);
    }
    seenKeys.add(key);
    if (typeof s.label !== "string" || !s.label.trim()) {
      throw new WorkflowValidationError("invalid_status_label", `Status "${key}" requires a label`);
    }
    if (!(LIFECYCLE_CATEGORIES as readonly string[]).includes(s.lifecycleCategory)) {
      throw new WorkflowValidationError(
        "invalid_lifecycle_category",
        `Invalid lifecycle category for status "${key}"`,
      );
    }
    if (
      s.enterCoreStatus != null &&
      !(CORE_STATUSES as readonly string[]).includes(s.enterCoreStatus)
    ) {
      throw new WorkflowValidationError(
        "invalid_enter_core_status",
        `Invalid enterCoreStatus for status "${key}"`,
      );
    }
  }
}

function validateTransitionInputs(
  transitions: TemplateTransitionInput[],
  validKeys: Set<string>,
): void {
  const seenKeys = new Set<string>();
  for (const t of transitions) {
    const key = validateWorkflowKey(t.key);
    if (!key) {
      throw new WorkflowValidationError(
        "invalid_transition_key",
        `Invalid workflow transition key: ${String(t.key)}`,
      );
    }
    if (seenKeys.has(key)) {
      throw new WorkflowValidationError("duplicate_transition_key", `Duplicate transition key: ${key}`);
    }
    seenKeys.add(key);
    if (!validKeys.has(t.fromKey) || !validKeys.has(t.toKey)) {
      throw new WorkflowValidationError(
        "dangling_status_reference",
        `Transition "${key}" references an unknown status key`,
      );
    }
    if (t.fromKey === t.toKey) {
      throw new WorkflowValidationError(
        "self_loop_transition",
        `Transition "${key}" is a self-loop`,
      );
    }
    if (
      t.automationPolicy != null &&
      !(AUTOMATION_POLICIES as readonly string[]).includes(t.automationPolicy)
    ) {
      throw new WorkflowValidationError(
        "invalid_automation_policy",
        `Invalid automation policy on transition "${key}"`,
      );
    }
  }
}

// ===== Usage / migration =====

interface UsageRow {
  projectUuid: string;
  count: number;
}

async function countStatusUsage(
  tx: Db,
  companyUuid: string,
  statusUuid: string,
  overrideProjectUuids: string[],
): Promise<{ total: number; perProject: UsageRow[] }> {
  const grouped = await tx.task.groupBy({
    by: ["projectUuid"],
    where: {
      companyUuid,
      workflowStatusUuid: statusUuid,
      // Only effectively-inheriting projects read template status rows;
      // override projects must never be mutated by template operations.
      projectUuid: { notIn: overrideProjectUuids },
    },
    _count: { _all: true },
  });
  const perProject: UsageRow[] = grouped.map((g: { projectUuid: string; _count: { _all: number } }) => ({
    projectUuid: g.projectUuid,
    count: g._count._all,
  }));
  return {
    total: perProject.reduce((sum, row) => sum + row.count, 0),
    perProject,
  };
}

/**
 * Migrate every task in the company pointing at `fromStatusUuid` to
 * `toStatusUuid`, remap (or drop colliding) agent bindings, and write one
 * audited activity row per affected project capturing before/after state.
 * Returns null when nothing referenced the status.
 */
async function migrateStatusUsage(
  tx: Db,
  companyUuid: string,
  params: {
    fromStatusUuid: string;
    fromKey: string;
    toStatusUuid: string;
    toKey: string;
    actorType: string;
    actorUuid: string;
    overrideProjectUuids: string[];
    // Post-commit publish callbacks for the audited activity rows are
    // collected here and invoked by the caller AFTER the transaction commits
    // (listeners read through the global client, so firing them inside the
    // transaction would race the commit).
    publishQueue: Array<() => void>;
  },
): Promise<MigrationSummary | null> {
  const usage = await countStatusUsage(
    tx, companyUuid, params.fromStatusUuid, params.overrideProjectUuids,
  );

  // Remap bindings keying the template status UUID (inheriting projects only —
  // override-project bindings point at project-scoped copies and are never
  // touched by template operations).
  const bindings = await tx.workflowStatusAgentBinding.findMany({
    where: {
      companyUuid,
      statusUuid: params.fromStatusUuid,
      projectUuid: { notIn: params.overrideProjectUuids },
    },
  });
  let bindingsRemapped = 0;
  let bindingsDropped = 0;
  for (const binding of bindings) {
    const collision = await tx.workflowStatusAgentBinding.findFirst({
      where: {
        companyUuid,
        projectUuid: binding.projectUuid,
        statusUuid: params.toStatusUuid,
      },
    });
    if (collision) {
      await tx.workflowStatusAgentBinding.delete({ where: { uuid: binding.uuid } });
      bindingsDropped += 1;
    } else {
      await tx.workflowStatusAgentBinding.update({
        where: { uuid: binding.uuid },
        data: { statusUuid: params.toStatusUuid },
      });
      bindingsRemapped += 1;
    }
  }

  if (usage.total === 0 && bindings.length === 0) return null;

  for (const row of usage.perProject) {
    const result = await tx.task.updateMany({
      where: { companyUuid, projectUuid: row.projectUuid, workflowStatusUuid: params.fromStatusUuid },
      data: { workflowStatusUuid: params.toStatusUuid },
    });
    const count = typeof result?.count === "number" ? result.count : row.count;
    const audited = await createActivityInTx(tx, {
      companyUuid,
      projectUuid: row.projectUuid,
      targetType: "project",
      targetUuid: row.projectUuid,
      actorType: params.actorType,
      actorUuid: params.actorUuid,
      action: "workflow_configured",
      value: {
        event: "template_status_migrated",
        before: { statusUuid: params.fromStatusUuid, statusKey: params.fromKey },
        after: { statusUuid: params.toStatusUuid, statusKey: params.toKey },
        tasksMigrated: count,
      },
    });
    params.publishQueue.push(audited.publish);
  }

  return {
    statusUuid: params.fromStatusUuid,
    statusKey: params.fromKey,
    targetStatusUuid: params.toStatusUuid,
    targetStatusKey: params.toKey,
    tasksMigrated: usage.total,
    projectsAffected: usage.perProject.length,
    bindingsRemapped,
    bindingsDropped,
  };
}

// ===== Atomic template update =====

/**
 * Atomically replace the company default template's metadata, ordered
 * statuses and directed transitions. Exactly one revision increment per
 * successful save. Statuses omitted from the payload are removed; in-use
 * removals require an explicit migration target in `statusMigrations` and
 * are applied across all affected (inheriting) projects in the same
 * transaction with per-project audit rows. Materialized project overrides
 * live in project scope and are never touched here.
 */
export async function updateCompanyDefaultTemplate(
  companyUuid: string,
  input: UpdateTemplateInput,
  actor: { actorType: string; actorUuid: string },
  db: Db = prisma,
) {
  validateStatusInputs(input.statuses);
  const keySet = new Set(input.statuses.map((s) => validateWorkflowKey(s.key)));
  validateTransitionInputs(input.transitions ?? [], keySet);

  if (input.name != null && (typeof input.name !== "string" || !input.name.trim())) {
    throw new WorkflowValidationError("invalid_template_name", "Template name cannot be empty");
  }

  const migrations: MigrationSummary[] = [];
  const publishQueue: Array<() => void> = [];

  // Lazy materialization manages its own transaction; run it before ours.
  const ensured = await ensureCompanyDefaultTemplate(companyUuid, actor.actorUuid, db);

  const result = await db.$transaction(async (tx: Db) => {
    const overrideProjectUuids = await listOverrideProjectUuids(companyUuid, tx);
    const template = await tx.workflowTemplate.findFirst({
      where: { companyUuid, uuid: ensured.uuid },
    });
    if (!template) {
      throw new WorkflowValidationError("template_not_found", "Company default template not found");
    }
    const existing = await tx.workflowStatus.findMany({
      where: { companyUuid, scopeType: "template", scopeUuid: template.uuid, archivedAt: null },
    });
    const existingByUuid = new Map<string, { uuid: string; key: string }>(
      existing.map((s: { uuid: string; key: string }) => [s.uuid, s]),
    );

    // Partition input rows into updates (matched by uuid) and creates.
    const keptUuids = new Set<string>();
    for (const s of input.statuses) {
      if (s.uuid) {
        const match = existingByUuid.get(s.uuid);
        if (!match) {
          throw new WorkflowValidationError(
            "status_not_in_template",
            "Status uuid does not belong to the company default template",
          );
        }
        keptUuids.add(s.uuid);
      }
    }

    const removed = existing.filter((s: { uuid: string }) => !keptUuids.has(s.uuid));

    // Persist creates first so every final status has a uuid.
    const uuidByKey = new Map<string, string>();
    for (const s of input.statuses) {
      if (s.uuid) uuidByKey.set(validateWorkflowKey(s.key), s.uuid);
    }
    for (let i = 0; i < input.statuses.length; i++) {
      const s = input.statuses[i];
      const key = validateWorkflowKey(s.key);
      const data = {
        key,
        label: s.label.trim(),
        description: s.description ?? null,
        color: s.color ?? null,
        icon: s.icon ?? null,
        sortOrder: typeof s.sortOrder === "number" ? s.sortOrder : i,
        lifecycleCategory: s.lifecycleCategory,
        enterCoreStatus: s.enterCoreStatus ?? null,
        isInitial: !!s.isInitial,
        isTerminal: !!s.isTerminal,
      };
      if (s.uuid) {
        // Keys are immutable once created.
        const prior = existingByUuid.get(s.uuid)!;
        if (prior.key !== key) {
          throw new WorkflowValidationError(
            "immutable_status_key",
            `Status key is immutable (attempted ${prior.key} -> ${key})`,
          );
        }
        await tx.workflowStatus.update({ where: { uuid: s.uuid }, data });
      } else {
        // Reject key collisions with kept existing rows.
        const collision = existing.find(
          (row: { uuid: string; key: string }) => row.key === key && keptUuids.has(row.uuid),
        );
        if (collision) {
          throw new WorkflowValidationError("duplicate_status_key", `Duplicate status key: ${key}`);
        }
        // A key previously archived in this template cannot be re-created
        // (unique scope key); revive the archived row instead.
        const archivedRow = await tx.workflowStatus.findFirst({
          where: { companyUuid, scopeType: "template", scopeUuid: template.uuid, key },
        });
        if (archivedRow) {
          if (!archivedRow.archivedAt) {
            throw new WorkflowValidationError("duplicate_status_key", `Duplicate status key: ${key}`);
          }
          await tx.workflowStatus.update({
            where: { uuid: archivedRow.uuid },
            data: { ...data, archivedAt: null },
          });
          uuidByKey.set(key, archivedRow.uuid);
        } else {
          const created = await tx.workflowStatus.create({
            data: {
              companyUuid,
              scopeType: "template",
              scopeUuid: template.uuid,
              ...data,
              isSystemSeeded: false,
            },
          });
          uuidByKey.set(key, created.uuid);
        }
      }
    }

    // Graph validation in uuid space over the final active set.
    const finalStatuses = input.statuses.map((s, i) => ({
      uuid: uuidByKey.get(validateWorkflowKey(s.key))!,
      key: validateWorkflowKey(s.key),
      isInitial: !!s.isInitial,
      isTerminal: !!s.isTerminal,
      sortOrder: typeof s.sortOrder === "number" ? s.sortOrder : i,
    }));
    const finalTransitions = (input.transitions ?? []).map((t, i) => ({
      fromStatusUuid: uuidByKey.get(t.fromKey)!,
      toStatusUuid: uuidByKey.get(t.toKey)!,
      sortOrder: typeof t.sortOrder === "number" ? t.sortOrder : i,
    }));
    validateWorkflowGraph(finalStatuses, finalTransitions);

    // Resolve migrations for removed statuses and apply them.
    for (const row of removed) {
      const usage = await countStatusUsage(tx, companyUuid, row.uuid, overrideProjectUuids);
      const targetRef = input.statusMigrations?.[row.uuid] ?? input.statusMigrations?.[row.key];
      if (usage.total > 0 && !targetRef) {
        throw new TemplateStatusInUseError(row.uuid, row.key, usage.total, usage.perProject.length);
      }
      if (targetRef) {
        const targetUuid = uuidByKey.get(targetRef) ??
          (finalStatuses.some((s) => s.uuid === targetRef) ? targetRef : undefined);
        if (!targetUuid) {
          throw new WorkflowValidationError(
            "invalid_migration_target",
            `Migration target for status "${row.key}" is not part of the saved template`,
          );
        }
        const targetInput = input.statuses.find(
          (s) => uuidByKey.get(validateWorkflowKey(s.key)) === targetUuid,
        );
        if (targetInput) {
          assertLifecycleCompatibleTarget(row, {
            key: validateWorkflowKey(targetInput.key),
            lifecycleCategory: targetInput.lifecycleCategory,
            enterCoreStatus: targetInput.enterCoreStatus ?? null,
          });
        }
        const summary = await migrateStatusUsage(tx, companyUuid, {
          fromStatusUuid: row.uuid,
          fromKey: row.key,
          toStatusUuid: targetUuid,
          toKey: finalStatuses.find((s) => s.uuid === targetUuid)?.key ?? targetRef,
          actorType: actor.actorType,
          actorUuid: actor.actorUuid,
          overrideProjectUuids,
          publishQueue,
        });
        if (summary) migrations.push(summary);
      } else {
        // Unused: still drop dangling bindings in inheriting projects so no
        // rows key a vanished template status. Override projects untouched.
        await tx.workflowStatusAgentBinding.deleteMany({
          where: {
            companyUuid,
            statusUuid: row.uuid,
            projectUuid: { notIn: overrideProjectUuids },
          },
        });
      }
      // Edges touching the removed status vanish with the graph rewrite.
      await tx.workflowStatus.delete({ where: { uuid: row.uuid } });
    }

    // Replace the transition set wholesale.
    await tx.workflowTransition.deleteMany({
      where: { companyUuid, scopeType: "template", scopeUuid: template.uuid },
    });
    for (let i = 0; i < (input.transitions ?? []).length; i++) {
      const t = input.transitions[i];
      await tx.workflowTransition.create({
        data: {
          companyUuid,
          scopeType: "template",
          scopeUuid: template.uuid,
          key: validateWorkflowKey(t.key),
          label: t.label ?? null,
          fromStatusUuid: uuidByKey.get(t.fromKey)!,
          toStatusUuid: uuidByKey.get(t.toKey)!,
          sortOrder: typeof t.sortOrder === "number" ? t.sortOrder : i,
          automationPolicy: t.automationPolicy ?? "inherit",
          createdByUuid: actor.actorUuid,
        },
      });
    }

    // Exactly one revision increment per successful save.
    const updatedTemplate = await tx.workflowTemplate.update({
      where: { uuid: template.uuid },
      data: {
        ...(input.name != null ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        revision: { increment: 1 },
      },
    });

    return { template: updatedTemplate };
  });

  // Publish audited migration activities exactly once, after commit.
  for (const publish of publishQueue) publish();

  const detail = await getCompanyDefaultTemplateDetail(companyUuid, db);
  return { ...detail, template: result.template, migrations };
}

// ===== Single-status archive / delete =====

async function resolveTemplateStatus(
  companyUuid: string,
  statusUuid: string,
  templateUuid: string,
  db: Db,
) {
  const status = await db.workflowStatus.findFirst({
    where: { companyUuid, scopeType: "template", scopeUuid: templateUuid, uuid: statusUuid },
  });
  if (!status) {
    throw new WorkflowValidationError("status_not_found", "Workflow status not found in company default template");
  }
  return status;
}

async function resolveMigrationTarget(
  tx: Db,
  companyUuid: string,
  templateUuid: string,
  fromStatusUuid: string,
  targetRef: string,
) {
  const target = await tx.workflowStatus.findFirst({
    where: {
      companyUuid,
      scopeType: "template",
      scopeUuid: templateUuid,
      archivedAt: null,
      OR: [{ uuid: targetRef }, { key: targetRef }],
    },
  });
  if (!target || target.uuid === fromStatusUuid) {
    throw new WorkflowValidationError(
      "invalid_migration_target",
      "Migration target must be a different active status in the template",
    );
  }
  return target;
}

function assertGraphRemainsValid(
  activeStatuses: Array<{ uuid: string; isInitial: boolean; isTerminal: boolean; archivedAt?: Date | null }>,
  transitions: Array<{ fromStatusUuid: string; toStatusUuid: string }>,
  removingUuid: string,
) {
  const remainingStatuses = activeStatuses.filter((s) => s.uuid !== removingUuid);
  const remainingTransitions = transitions.filter(
    (t) => t.fromStatusUuid !== removingUuid && t.toStatusUuid !== removingUuid,
  );
  validateWorkflowGraph(remainingStatuses, remainingTransitions);
}

/**
 * Archive a template status. Blocked while tasks use it unless a migration
 * target is supplied; the migration is applied across all affected projects
 * in the same transaction with audited before/after activity rows.
 */
export async function archiveTemplateStatus(
  companyUuid: string,
  statusUuid: string,
  options: { migrationTargetUuid?: string | null },
  actor: { actorType: string; actorUuid: string },
  db: Db = prisma,
) {
  let migration: MigrationSummary | null = null;
  const publishQueue: Array<() => void> = [];

  const template = await ensureCompanyDefaultTemplate(companyUuid, null, db);

  const result = await db.$transaction(async (tx: Db) => {
    const overrideProjectUuids = await listOverrideProjectUuids(companyUuid, tx);
    const status = await resolveTemplateStatus(companyUuid, statusUuid, template.uuid, tx);
    if (status.archivedAt) {
      throw new WorkflowValidationError("status_already_archived", "Workflow status is already archived");
    }

    const activeStatuses = await tx.workflowStatus.findMany({
      where: { companyUuid, scopeType: "template", scopeUuid: template.uuid, archivedAt: null },
    });
    const transitions = await tx.workflowTransition.findMany({
      where: { companyUuid, scopeType: "template", scopeUuid: template.uuid },
    });

    const usage = await countStatusUsage(tx, companyUuid, status.uuid, overrideProjectUuids);
    if (usage.total > 0 && !options.migrationTargetUuid) {
      throw new TemplateStatusInUseError(status.uuid, status.key, usage.total, usage.perProject.length);
    }

    if (options.migrationTargetUuid) {
      const target = await resolveMigrationTarget(
        tx, companyUuid, template.uuid, status.uuid, options.migrationTargetUuid,
      );
      assertLifecycleCompatibleTarget(status, target);
      migration = await migrateStatusUsage(tx, companyUuid, {
        fromStatusUuid: status.uuid,
        fromKey: status.key,
        toStatusUuid: target.uuid,
        toKey: target.key,
        actorType: actor.actorType,
        actorUuid: actor.actorUuid,
        overrideProjectUuids,
        publishQueue,
      });
    } else {
      await tx.workflowStatusAgentBinding.deleteMany({
        where: {
          companyUuid,
          statusUuid: status.uuid,
          projectUuid: { notIn: overrideProjectUuids },
        },
      });
    }

    assertGraphRemainsValid(activeStatuses, transitions, status.uuid);

    // Edges touching the archived status are removed — they would dangle
    // against the active graph otherwise.
    await tx.workflowTransition.deleteMany({
      where: {
        companyUuid,
        scopeType: "template",
        scopeUuid: template.uuid,
        OR: [{ fromStatusUuid: status.uuid }, { toStatusUuid: status.uuid }],
      },
    });

    const archived = await tx.workflowStatus.update({
      where: { uuid: status.uuid },
      data: { archivedAt: new Date() },
    });
    const updatedTemplate = await tx.workflowTemplate.update({
      where: { uuid: template.uuid },
      data: { revision: { increment: 1 } },
    });
    return { status: archived, template: updatedTemplate };
  });

  // Publish audited migration activities exactly once, after commit.
  for (const publish of publishQueue) publish();

  return { ...result, migration };
}

/**
 * Delete a template status. Allowed when unused; when in use a migration
 * target is required and applied consistently across all affected projects
 * with audited before/after state.
 */
export async function deleteTemplateStatus(
  companyUuid: string,
  statusUuid: string,
  options: { migrationTargetUuid?: string | null },
  actor: { actorType: string; actorUuid: string },
  db: Db = prisma,
) {
  let migration: MigrationSummary | null = null;
  const publishQueue: Array<() => void> = [];

  const template = await ensureCompanyDefaultTemplate(companyUuid, null, db);

  const result = await db.$transaction(async (tx: Db) => {
    const overrideProjectUuids = await listOverrideProjectUuids(companyUuid, tx);
    const status = await resolveTemplateStatus(companyUuid, statusUuid, template.uuid, tx);

    const activeStatuses = await tx.workflowStatus.findMany({
      where: { companyUuid, scopeType: "template", scopeUuid: template.uuid, archivedAt: null },
    });
    const transitions = await tx.workflowTransition.findMany({
      where: { companyUuid, scopeType: "template", scopeUuid: template.uuid },
    });

    const usage = await countStatusUsage(tx, companyUuid, status.uuid, overrideProjectUuids);
    if (usage.total > 0 && !options.migrationTargetUuid) {
      throw new TemplateStatusInUseError(status.uuid, status.key, usage.total, usage.perProject.length);
    }

    if (options.migrationTargetUuid) {
      const target = await resolveMigrationTarget(
        tx, companyUuid, template.uuid, status.uuid, options.migrationTargetUuid,
      );
      assertLifecycleCompatibleTarget(status, target);
      migration = await migrateStatusUsage(tx, companyUuid, {
        fromStatusUuid: status.uuid,
        fromKey: status.key,
        toStatusUuid: target.uuid,
        toKey: target.key,
        actorType: actor.actorType,
        actorUuid: actor.actorUuid,
        overrideProjectUuids,
        publishQueue,
      });
    } else {
      await tx.workflowStatusAgentBinding.deleteMany({
        where: {
          companyUuid,
          statusUuid: status.uuid,
          projectUuid: { notIn: overrideProjectUuids },
        },
      });
    }

    assertGraphRemainsValid(activeStatuses, transitions, status.uuid);

    await tx.workflowTransition.deleteMany({
      where: {
        companyUuid,
        scopeType: "template",
        scopeUuid: template.uuid,
        OR: [{ fromStatusUuid: status.uuid }, { toStatusUuid: status.uuid }],
      },
    });
    await tx.workflowStatus.delete({ where: { uuid: status.uuid } });
    const updatedTemplate = await tx.workflowTemplate.update({
      where: { uuid: template.uuid },
      data: { revision: { increment: 1 } },
    });
    return { deleted: true, template: updatedTemplate };
  });

  // Publish audited migration activities exactly once, after commit.
  for (const publish of publishQueue) publish();

  return { ...result, migration };
}
