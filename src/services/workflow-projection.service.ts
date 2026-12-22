// src/services/workflow-projection.service.ts
// Reverse projection from the legacy core lifecycle plane into the canonical
// workflow state plane. This module is deliberately small and free of imports
// from task.service.ts so task.service can use it inside its core-status
// transaction without creating a service dependency cycle.

import { randomUUID } from "node:crypto";
import { createActivityInTx } from "@/services/activity.service";
import {
  clampAutomationMaxConsecutive,
  coreStatusToLifecycleCategory,
  getEffectiveWorkflow,
  isAutomationPaused,
  resolveWorkflowStatusForLifecycleCategory,
} from "@/services/workflow.service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

interface WorkflowStatusLike {
  uuid: string;
  key?: string | null;
  label?: string | null;
  lifecycleCategory: string;
  isInitial?: boolean | null;
  sortOrder?: number | null;
  archivedAt?: Date | null;
}

interface WorkflowTransitionLike {
  uuid?: string;
  key?: string | null;
  label?: string | null;
  automationPolicy?: string | null;
  fromStatusUuid: string;
  toStatusUuid: string;
}

// Mirrors actorTypeForActivity in workflow-transition.service.ts. Copied
// locally instead of imported because that module imports task.service, which
// imports this module (projection → transition → task → projection would
// cycle).
function actorTypeForActivity(actorType: string): string {
  return actorType === "user" || actorType === "agent" || actorType === "super_admin"
    ? actorType
    : "system";
}

// Mirror of bindingRecipientRole in workflow-transition.service.ts for the
// same cycle-avoidance reason.
interface ProjectionBindingRow {
  uuid: string;
  enabled: boolean;
  primaryAgentUuid?: string | null;
  primaryAgentInstanceUuid?: string | null;
  backupAgentUuid?: string | null;
  backupAgentInstanceUuid?: string | null;
  instructions?: string | null;
}

function bindingRecipientRole(binding: ProjectionBindingRow | null): "primary" | "backup" | "none" {
  if (!binding || !binding.enabled) return "none";
  if (binding.primaryAgentUuid || binding.primaryAgentInstanceUuid) return "primary";
  if (binding.backupAgentUuid || binding.backupAgentInstanceUuid) return "backup";
  return "none";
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
  /**
   * Publishes the canonical workflow_status_entered activity event. Must be
   * called AFTER the enclosing transaction commits (listeners read through the
   * global Prisma client). Present only when changed === true.
   */
  publish?: () => void;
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
        actorType: actorTypeForActivity(params.actorType ?? "system"),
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

  // FR-7 parity with the transition lane: entering an agent-bound workflow
  // status from a legacy core-status mutator must emit the same canonical
  // workflow_status_entered audit/notification payload so the bound agent is
  // woken. FR-13 parity: agent-driven legacy entries count into the per-task
  // automation circuit exactly like automated engine transitions, and human
  // ('user'/'super_admin') entries reset it — so a bound agent can never
  // drive an unbounded wake loop through the legacy lane either. The
  // projection lane cannot reject the move (the core status update is already
  // committed by the caller's transaction), so an exhausted circuit is
  // enforced by emitting truthful paused fields with no wake instead.
  const actorTypeRaw = params.actorType ?? "system";
  const automated = actorTypeRaw === "agent";
  const manualHuman = actorTypeRaw === "user" || actorTypeRaw === "super_admin";
  const automationBudget = clampAutomationMaxConsecutive(effective.automationMaxConsecutive);

  let circuit = await tx.workflowAutomationCircuit.findFirst({
    where: { taskUuid: params.taskUuid },
  });
  if (!circuit && automated) {
    circuit = await tx.workflowAutomationCircuit.upsert({
      where: { taskUuid: params.taskUuid },
      create: { companyUuid: params.companyUuid, taskUuid: params.taskUuid, consecutiveAutomatedCount: 0 },
      update: {},
    });
  }
  const circuitWasPaused = isAutomationPaused(circuit, automationBudget);
  // Mirror workflow-transition.service: only fresh automated entries count
  // (a paused circuit stays saturated); a manual human entry resets it.
  const increment = automated && !circuitWasPaused;
  const nextCount = circuit
    ? increment
      ? circuit.consecutiveAutomatedCount + 1
      : manualHuman
        ? 0
        : circuit.consecutiveAutomatedCount
    : 0;
  const pauseNow = increment && nextCount >= automationBudget;
  const automationPaused = pauseNow || (!manualHuman && circuitWasPaused);
  if (circuit) {
    await tx.workflowAutomationCircuit.update({
      where: { taskUuid: params.taskUuid },
      data: {
        consecutiveAutomatedCount: nextCount,
        pausedAt: pauseNow ? new Date() : manualHuman ? null : circuit.pausedAt,
        lastEntryEventKey: automated ? `${params.taskUuid}:projection:${target.uuid}:${nextCount}` : manualHuman ? null : circuit.lastEntryEventKey,
      },
    });
  }

  const binding = await tx.workflowStatusAgentBinding.findFirst({
    where: {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      statusUuid: target.uuid,
    },
  });
  const statusByUuid = new Map(statuses.map((status) => [status.uuid, status]));
  const outgoingTransitions = transitions
    .filter((transition) => transition.fromStatusUuid === target.uuid)
    .map((transition) => {
      const dest = statusByUuid.get(transition.toStatusUuid);
      return {
        uuid: transition.uuid ?? null,
        key: transition.key ?? null,
        label: transition.label ?? null,
        toStatusUuid: transition.toStatusUuid,
        toStatusKey: dest?.key ?? null,
        toStatusLabel: dest?.label ?? null,
        automationPolicy: transition.automationPolicy ?? null,
      };
    });

  const entered = await createActivityInTx(tx, {
    companyUuid: params.companyUuid,
    projectUuid: params.projectUuid,
    targetType: "task",
    targetUuid: params.taskUuid,
    actorType: actorTypeForActivity(params.actorType ?? "system"),
    actorUuid: params.actorUuid ?? "",
    action: "workflow_status_entered",
    value: {
      taskUuid: params.taskUuid,
      projectUuid: params.projectUuid,
      fromWorkflowStatusUuid: current?.uuid ?? null,
      fromWorkflowStatusKey: current?.key ?? null,
      fromWorkflowStatusLabel: current?.label ?? null,
      toWorkflowStatusUuid: target.uuid,
      toWorkflowStatusKey: target.key ?? null,
      toWorkflowStatusLabel: target.label ?? null,
      coreFromStatus: params.fromCoreStatus,
      coreToStatus: params.toCoreStatus,
      lifecycleCategory,
      actorType: actorTypeForActivity(params.actorType ?? "system"),
      actorUuid: params.actorUuid ?? "",
      actorKind: null,
      source: "legacy_projection",
      provenance: {
        source: "legacy_projection",
        actorKind: null,
        actorType: actorTypeForActivity(params.actorType ?? "system"),
        actorUuid: params.actorUuid ?? "",
      },
      automationPaused,
      automationBudgetCount: nextCount,
      automationMaxConsecutive: automationBudget,
      automationBudget: {
        count: nextCount,
        maxConsecutive: automationBudget,
        paused: automationPaused,
      },
      stalledOutcome: automationPaused ? "automation_paused" : null,
      entryEventKey: `${params.taskUuid}:projection:${target.uuid}:${nextCount}:${randomUUID()}`,
      automationBindingUuid: binding?.uuid ?? null,
      binding: binding
        ? {
            uuid: binding.uuid,
            enabled: binding.enabled,
            primaryAgentUuid: binding.primaryAgentUuid ?? null,
            primaryAgentInstanceUuid: binding.primaryAgentInstanceUuid ?? null,
            backupAgentUuid: binding.backupAgentUuid ?? null,
            backupAgentInstanceUuid: binding.backupAgentInstanceUuid ?? null,
            instructions: binding.instructions ?? null,
          }
        : null,
      instructions: binding?.instructions ?? null,
      outgoingTransitions,
      // Paused entries deliver no wake (FR-13): the projection lane cannot
      // reject the core move, so suppression is done via delivery fields the
      // notification listener honors.
      deliveryRecipientRole: automationPaused ? "none" : bindingRecipientRole(binding),
    },
  });

  // FR-13 parity with the transition lane: when this entry pushes the circuit
  // to its budget cap, the pause must be visible in the workflow history just
  // like the engine lane's `workflow_automation_paused` record. The core move
  // is already committed by the caller's transaction, so the pause record is
  // written in the same transaction and published after commit together with
  // the entry event.
  let pausedPublish: (() => void) | null = null;
  if (pauseNow) {
    const paused = await createActivityInTx(tx, {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      targetType: "task",
      targetUuid: params.taskUuid,
      actorType: actorTypeForActivity(params.actorType ?? "system"),
      actorUuid: params.actorUuid ?? "",
      action: "workflow_automation_paused",
      value: {
        taskUuid: params.taskUuid,
        projectUuid: params.projectUuid,
        fromWorkflowStatusUuid: current?.uuid ?? null,
        fromWorkflowStatusKey: current?.key ?? null,
        fromWorkflowStatusLabel: current?.label ?? null,
        toWorkflowStatusUuid: target.uuid,
        toWorkflowStatusKey: target.key ?? null,
        toWorkflowStatusLabel: target.label ?? null,
        coreFromStatus: params.fromCoreStatus,
        coreToStatus: params.toCoreStatus,
        lifecycleCategory,
        actorType: actorTypeForActivity(params.actorType ?? "system"),
        actorUuid: params.actorUuid ?? "",
        actorKind: null,
        source: "legacy_projection",
        provenance: {
          source: "legacy_projection",
          actorKind: null,
          actorType: actorTypeForActivity(params.actorType ?? "system"),
          actorUuid: params.actorUuid ?? "",
        },
        automationBudgetCount: nextCount,
        automationMaxConsecutive: automationBudget,
        automationPaused,
        automationBudget: {
          count: nextCount,
          maxConsecutive: automationBudget,
          paused: automationPaused,
        },
        reason: "automation_budget_reached",
      },
    });
    pausedPublish = paused.publish;
  }

  return {
    workflowStatusUuid: target.uuid,
    changed: true,
    usedConfiguredPath,
    compatibilityWarning: Boolean(current && !usedConfiguredPath),
    lifecycleCategory,
    // Both audit events (entry, and the pause record when the budget cap is
    // newly reached) must publish only after the enclosing transaction commits.
    publish: pausedPublish
      ? () => {
          entered.publish();
          pausedPublish?.();
        }
      : entered.publish,
  };
}
