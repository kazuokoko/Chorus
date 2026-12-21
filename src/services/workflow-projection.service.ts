// src/services/workflow-projection.service.ts
// Reverse projection from the legacy core lifecycle plane into the canonical
// workflow state plane. This module is deliberately small and free of imports
// from task.service.ts so task.service can use it inside its core-status
// transaction without creating a service dependency cycle.

import {
  coreStatusToLifecycleCategory,
  getEffectiveWorkflow,
  resolveWorkflowStatusForLifecycleCategory,
} from "@/services/workflow.service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

interface WorkflowStatusLike {
  uuid: string;
  lifecycleCategory: string;
  isInitial?: boolean | null;
  sortOrder?: number | null;
  archivedAt?: Date | null;
}

interface WorkflowTransitionLike {
  uuid?: string;
  fromStatusUuid: string;
  toStatusUuid: string;
}

/** Breadth-first reachability over the effective directed workflow graph. */
export function hasWorkflowPath(
  transitions: WorkflowTransitionLike[],
  fromStatusUuid: string,
  toStatusUuid: string,
): boolean {
  if (fromStatusUuid === toStatusUuid) return true;
  const adjacency = new Map<string, string[]>();
  for (const transition of transitions) {
    const list = adjacency.get(transition.fromStatusUuid) ?? [];
    list.push(transition.toStatusUuid);
    adjacency.set(transition.fromStatusUuid, list);
  }
  const seen = new Set<string>([fromStatusUuid]);
  const queue = [fromStatusUuid];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const next of adjacency.get(current) ?? []) {
      if (next === toStatusUuid) return true;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return false;
}

function resolveCategoryTarget(
  statuses: WorkflowStatusLike[],
  lifecycleCategory: string,
): WorkflowStatusLike | null {
  const fallbacks = [lifecycleCategory];
  // The migrated default board intentionally has no separate Closed column;
  // closed tasks are grouped in Done. Keep that compatibility chain here.
  if (lifecycleCategory === "closed") fallbacks.push("done");
  for (const category of fallbacks) {
    const target = resolveWorkflowStatusForLifecycleCategory(statuses, category);
    if (target) return target;
  }
  return null;
}

export interface ReverseProjectionResult {
  workflowStatusUuid: string | null;
  changed: boolean;
  usedConfiguredPath: boolean;
  compatibilityWarning: boolean;
  lifecycleCategory: string;
}

/**
 * Project a legacy core lifecycle transition into workflow state. Call inside
 * the same transaction that changes Task.status.
 *
 * Semantics from the workflow tech design:
 * - if the current workflow status already belongs to the resulting lifecycle
 *   category, leave it untouched;
 * - otherwise select the category's initial/default workflow status;
 * - prefer a target reachable through the configured directed graph;
 * - when no path exists, still move the pointer as a system compatibility
 *   migration and write an audit warning. This is not a user/agent edge bypass.
 */
export async function projectCoreStatusChangeIntoWorkflow(
  tx: Db,
  params: {
    companyUuid: string;
    projectUuid: string;
    taskUuid: string;
    fromCoreStatus: string;
    toCoreStatus: string;
    actorType?: string;
    actorUuid?: string;
  },
): Promise<ReverseProjectionResult> {
  const task = await tx.task.findUnique({
    where: { uuid: params.taskUuid },
    select: { workflowStatusUuid: true },
  });
  if (!task) {
    return {
      workflowStatusUuid: null,
      changed: false,
      usedConfiguredPath: false,
      compatibilityWarning: false,
      lifecycleCategory: coreStatusToLifecycleCategory(params.toCoreStatus),
    };
  }

  const lifecycleCategory = coreStatusToLifecycleCategory(params.toCoreStatus);
  const effective = await getEffectiveWorkflow(params.companyUuid, params.projectUuid, tx);
  const statuses = effective.statuses as unknown as WorkflowStatusLike[];
  const transitions = effective.transitions as unknown as WorkflowTransitionLike[];
  const current = statuses.find((status) => status.uuid === task.workflowStatusUuid) ?? null;

  if (current?.lifecycleCategory === lifecycleCategory) {
    return {
      workflowStatusUuid: current.uuid,
      changed: false,
      usedConfiguredPath: true,
      compatibilityWarning: false,
      lifecycleCategory,
    };
  }

  const target = resolveCategoryTarget(statuses, lifecycleCategory);
  if (!target) {
    return {
      workflowStatusUuid: task.workflowStatusUuid ?? null,
      changed: false,
      usedConfiguredPath: false,
      compatibilityWarning: false,
      lifecycleCategory,
    };
  }

  if (target.uuid === task.workflowStatusUuid) {
    return {
      workflowStatusUuid: target.uuid,
      changed: false,
      usedConfiguredPath: true,
      compatibilityWarning: false,
      lifecycleCategory,
    };
  }

  const usedConfiguredPath = current
    ? hasWorkflowPath(transitions, current.uuid, target.uuid)
    : true;

  await tx.task.update({
    where: { uuid: params.taskUuid },
    data: { workflowStatusUuid: target.uuid },
  });

  if (current && !usedConfiguredPath) {
    await tx.activity.create({
      data: {
        companyUuid: params.companyUuid,
        projectUuid: params.projectUuid,
        targetType: "task",
        targetUuid: params.taskUuid,
        actorType: params.actorType ?? "system",
        actorUuid: params.actorUuid ?? "",
        action: "workflow_compatibility_projection",
        value: {
          reason: "no_configured_path",
          fromWorkflowStatusUuid: current.uuid,
          toWorkflowStatusUuid: target.uuid,
          fromCoreStatus: params.fromCoreStatus,
          toCoreStatus: params.toCoreStatus,
          lifecycleCategory,
        },
      },
    });
  }

  return {
    workflowStatusUuid: target.uuid,
    changed: true,
    usedConfiguredPath,
    compatibilityWarning: Boolean(current && !usedConfiguredPath),
    lifecycleCategory,
  };
}
