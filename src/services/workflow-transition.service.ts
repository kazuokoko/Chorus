// src/services/workflow-transition.service.ts
// Transactional write authority for transitions in the workflow state plane.
// The engine locks the task row, validates directed edges and stale-source
// expectations, synchronizes the mapped core lifecycle through task.service's
// shared transactional side effects, persists automation circuit state, writes
// audit rows atomically, and emits events only after commit.

import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { ApiError } from "@/lib/api-handler";
import { eventBus } from "@/lib/event-bus";
import logger from "@/lib/logger";
import { createActivityInTx } from "@/services/activity.service";
import { canActorAccessProject } from "@/services/project-access.service";
import { lockResearchProject } from "@/services/research-eligibility.service";
import {
  applyTaskUpdateInTx,
  checkAcceptanceCriteriaGate,
  checkDependenciesResolved,
  getTask,
} from "@/services/task.service";
import {
  clampAutomationMaxConsecutive,
  coreStatusToLifecycleCategory,
  getEffectiveWorkflow,
  isAutomationPaused,
  lifecycleCategoryDefaultCoreStatus,
  resolveWorkflowStatusForLifecycleCategory,
} from "@/services/workflow.service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export const WORKFLOW_ACTOR_KINDS = ["human", "assignee_agent", "workflow_agent", "system"] as const;
export const WORKFLOW_TRANSITION_SOURCES = ["board", "task_api", "mcp", "automation", "migration"] as const;

export type WorkflowActorKind = (typeof WORKFLOW_ACTOR_KINDS)[number];
export type WorkflowTransitionSource = (typeof WORKFLOW_TRANSITION_SOURCES)[number];

export interface TransitionTaskWorkflowInput {
  companyUuid: string;
  projectUuid: string;
  taskUuid: string;
  targetStatusUuid?: string;
  transitionUuid?: string;
  expectedWorkflowStatusUuid?: string;
  actorType: string;
  actorUuid: string;
  actorKind: WorkflowActorKind;
  force?: boolean;
  source: WorkflowTransitionSource;
  sessionUuid?: string;
  sessionName?: string;
}

export interface WorkflowTransitionSuccess {
  ok: true;
  taskUuid: string;
  projectUuid: string;
  fromWorkflowStatusUuid: string;
  toWorkflowStatusUuid: string;
  transitionUuid: string;
  transitionKey: string;
  fromCoreStatus: string;
  toCoreStatus: string;
  coreStatusChanged: boolean;
  automation: {
    automated: boolean;
    consecutiveAutomatedCount: number;
    budget: number;
    paused: boolean;
    reset: boolean;
  };
  task: unknown;
}

export class WorkflowTransitionError extends ApiError {
  constructor(code: string, message: string, status = 409, details?: unknown) {
    super(code, message, status, details);
    this.name = "WorkflowTransitionError";
  }
}

export interface WorkflowStatusRow {
  uuid: string;
  key: string;
  label: string;
  lifecycleCategory: string;
  enterCoreStatus: string | null;
  isInitial: boolean;
  isTerminal: boolean;
  sortOrder: number;
}

export interface WorkflowTransitionRow {
  uuid: string;
  key: string;
  label?: string | null;
  fromStatusUuid: string;
  toStatusUuid: string;
  automationPolicy: string;
}

export interface WorkflowBindingRow {
  uuid: string;
  statusUuid: string;
  primaryAgentUuid?: string | null;
  primaryAgentInstanceUuid?: string | null;
  backupAgentUuid?: string | null;
  backupAgentInstanceUuid?: string | null;
  instructions?: string | null;
  enabled: boolean;
}

function asStatuses(rows: Array<Record<string, unknown>>): WorkflowStatusRow[] {
  return rows as unknown as WorkflowStatusRow[];
}

function asTransitions(rows: Array<Record<string, unknown>>): WorkflowTransitionRow[] {
  return rows as unknown as WorkflowTransitionRow[];
}

function asBindings(rows: Array<Record<string, unknown>>): WorkflowBindingRow[] {
  return rows as unknown as WorkflowBindingRow[];
}

function actorTypeForActivity(actorType: string): string {
  return actorType === "user" || actorType === "agent" || actorType === "super_admin"
    ? actorType
    : "system";
}

async function resolveInstanceAgentUuid(tx: Db, companyUuid: string, instanceUuid?: string | null) {
  if (!instanceUuid) return null;
  const instance = await tx.agentInstance.findFirst({
    where: { companyUuid, uuid: instanceUuid },
    select: { agentUuid: true },
  });
  return instance?.agentUuid ?? null;
}

export async function bindingLogicalAgents(tx: Db, companyUuid: string, binding?: WorkflowBindingRow | null) {
  if (!binding) return { primary: null as string | null, backup: null as string | null };
  const [primary, backup] = await Promise.all([
    binding.primaryAgentUuid
      ? Promise.resolve(binding.primaryAgentUuid)
      : resolveInstanceAgentUuid(tx, companyUuid, binding.primaryAgentInstanceUuid),
    binding.backupAgentUuid
      ? Promise.resolve(binding.backupAgentUuid)
      : resolveInstanceAgentUuid(tx, companyUuid, binding.backupAgentInstanceUuid),
  ]);
  return { primary, backup };
}

export async function taskAssigneeLogicalAgentUuid(
  tx: Db,
  companyUuid: string,
  task: { assigneeType?: string | null; assigneeUuid?: string | null },
) {
  if (task.assigneeType === "agent") return task.assigneeUuid ?? null;
  if (task.assigneeType === "agent_instance") {
    return resolveInstanceAgentUuid(tx, companyUuid, task.assigneeUuid);
  }
  return null;
}

function bindingRecipientRole(binding: WorkflowBindingRow | undefined): "primary" | "backup" | "none" {
  if (!binding || !binding.enabled) return "none";
  if (binding.primaryAgentUuid || binding.primaryAgentInstanceUuid) return "primary";
  if (binding.backupAgentUuid || binding.backupAgentInstanceUuid) return "backup";
  return "none";
}

function coreStatusBelongsToCategory(coreStatus: string, lifecycleCategory: string) {
  return coreStatusToLifecycleCategory(coreStatus) === lifecycleCategory;
}

export function deriveTargetCoreStatus(currentCoreStatus: string, targetStatus: WorkflowStatusRow): string {
  if (targetStatus.enterCoreStatus) return targetStatus.enterCoreStatus;
  if (coreStatusBelongsToCategory(currentCoreStatus, targetStatus.lifecycleCategory)) {
    return currentCoreStatus;
  }
  return lifecycleCategoryDefaultCoreStatus(targetStatus.lifecycleCategory);
}

function isAutomatedTransition(input: TransitionTaskWorkflowInput) {
  // Only the bound workflow-agent authority counts as automated execution.
  // Source metadata is caller-supplied provenance, not an authority signal:
  // an assignee agent must never self-label source="automation" to bypass the
  // human acceptance gate or consume/profit from the automation circuit.
  return input.actorKind === "workflow_agent";
}

export function isProtectedFinalTransition(targetStatus: WorkflowStatusRow, targetCoreStatus: string) {
  return targetStatus.isTerminal || targetStatus.lifecycleCategory === "done" || targetStatus.lifecycleCategory === "closed" || targetCoreStatus === "done" || targetCoreStatus === "closed";
}

async function checkAutomatedFinalCriteria(tx: Db, taskUuid: string) {
  const rows = await tx.acceptanceCriterion.findMany({
    where: { taskUuid },
    orderBy: { sortOrder: "asc" },
    select: {
      uuid: true,
      description: true,
      required: true,
      status: true,
      devStatus: true,
      devEvidence: true,
    },
  });
  const invalid = rows.filter((row: { required: boolean; devStatus: string; devEvidence: string | null }) =>
    row.required && (row.devStatus !== "passed" || !row.devEvidence?.trim()),
  );
  return {
    allowed: invalid.length === 0,
    invalidCriteria: invalid,
    criteriaSnapshot: rows.map((row: { uuid: string; description: string; required: boolean; status: string; devStatus: string; devEvidence: string | null }) => ({
      uuid: row.uuid,
      description: row.description,
      required: row.required,
      status: row.status,
      devStatus: row.devStatus,
      hasEvidence: Boolean(row.devEvidence?.trim()),
      devEvidence: row.devEvidence ?? null,
    })),
  };
}

async function writeRejection(
  tx: Db,
  postCommit: Array<() => void>,
  input: TransitionTaskWorkflowInput,
  code: string,
  message: string,
  value: Record<string, unknown>,
  status = 409,
  details?: unknown,
) {
  const activity = await createActivityInTx(tx, {
    companyUuid: input.companyUuid,
    projectUuid: input.projectUuid,
    targetType: "task",
    targetUuid: input.taskUuid,
    actorType: actorTypeForActivity(input.actorType),
    actorUuid: input.actorUuid,
    action: "workflow_transition_rejected",
    value: {
      reason: code,
      ...value,
    },
    sessionUuid: input.sessionUuid,
    sessionName: input.sessionName,
  });
  postCommit.push(activity.publish);
  return new WorkflowTransitionError(code, message, status, details);
}

export async function authorizeWorkflowActor(
  tx: Db,
  input: TransitionTaskWorkflowInput,
  task: { assigneeType?: string | null; assigneeUuid?: string | null },
  currentBinding: WorkflowBindingRow | undefined,
  transition: WorkflowTransitionRow,
  targetStatus: WorkflowStatusRow,
  targetCoreStatus: string,
  automationMode: string,
): Promise<{ allowed: boolean; reason?: string; bindingRole?: "primary" | "backup" }> {
  if (input.actorKind === "system") {
    return { allowed: true };
  }

  if (input.actorKind === "human") {
    if (input.actorType === "super_admin") return { allowed: true };
    if (input.actorType !== "user") return { allowed: false, reason: "human_actor_required" };
    const allowed = await canActorAccessProject(
      input.companyUuid,
      { type: "user", uuid: input.actorUuid },
      input.projectUuid,
      "editor",
      tx,
    );
    return allowed ? { allowed: true } : { allowed: false, reason: "project_editor_required" };
  }

  if (input.actorType !== "agent") {
    return { allowed: false, reason: "agent_actor_required" };
  }
  // Unlike the human board path, the bound-agent path is itself the write
  // authority. The caller therefore needs existing project visibility plus the
  // task:write API capability (enforced by the transport), not independent
  // project-editor membership.
  const projectAllowed = await canActorAccessProject(
    input.companyUuid,
    { type: "agent", uuid: input.actorUuid },
    input.projectUuid,
    "viewer",
    tx,
  );
  if (!projectAllowed) return { allowed: false, reason: "project_access_denied" };

  let bindingRole: "primary" | "backup" | undefined;
  if (input.actorKind === "assignee_agent") {
    const assigneeAgentUuid = await taskAssigneeLogicalAgentUuid(tx, input.companyUuid, task);
    if (assigneeAgentUuid !== input.actorUuid) {
      return { allowed: false, reason: "assignee_required" };
    }
  } else {
    if (!currentBinding?.enabled) return { allowed: false, reason: "workflow_binding_required" };
    const logical = await bindingLogicalAgents(tx, input.companyUuid, currentBinding);
    if (logical.primary === input.actorUuid) {
      bindingRole = "primary";
    } else if (logical.backup === input.actorUuid) {
      bindingRole = "backup";
    } else {
      return { allowed: false, reason: "workflow_binding_required" };
    }
  }

  if (transition.automationPolicy === "manual_only") {
    return { allowed: false, reason: "manual_only_transition" };
  }

  if (isProtectedFinalTransition(targetStatus, targetCoreStatus)) {
    // In full_auto an `inherit` edge inherits the project's automated-final
    // allowance; `final_completion_allowed` is the explicit per-edge opt-in.
    // Both remain human-gated in manual_gates and agent_handoff.
    const allowedFinal =
      automationMode === "full_auto" &&
      (transition.automationPolicy === "final_completion_allowed" || transition.automationPolicy === "inherit");
    if (!allowedFinal) return { allowed: false, reason: "final_completion_human_gate" };
    return { allowed: true, bindingRole };
  }

  if (transition.automationPolicy === "agent_allowed") return { allowed: true, bindingRole };
  if (
    transition.automationPolicy === "inherit" &&
    (automationMode === "agent_handoff" || automationMode === "full_auto")
  ) {
    return { allowed: true, bindingRole };
  }
  return { allowed: false, reason: "automation_policy_denied" };
}

/**
 * Execute a directed workflow transition. Domain rejections are returned after
 * their audit row has committed; infrastructure failures throw and therefore
 * roll back every state/audit/circuit write in the transaction.
 */
export async function transitionTaskWorkflow(
  input: TransitionTaskWorkflowInput,
): Promise<WorkflowTransitionSuccess> {
  if (!WORKFLOW_ACTOR_KINDS.includes(input.actorKind)) {
    throw new WorkflowTransitionError("invalid_actor_kind", "Invalid workflow actor kind", 400);
  }
  if (!WORKFLOW_TRANSITION_SOURCES.includes(input.source)) {
    throw new WorkflowTransitionError("invalid_transition_source", "Invalid workflow transition source", 400);
  }

  const postCommit: Array<() => void> = [];
  let rejection: WorkflowTransitionError | null = null;

  const outcome = await prisma.$transaction(async (tx) => {
    // Lock in a deterministic order: project research lock first (same lock used
    // by legacy core transitions), then the task row itself. The SELECT FOR UPDATE
    // is the concurrency primitive behind stale-source protection.
    await lockResearchProject(tx, input.companyUuid, input.projectUuid);
    await tx.$queryRaw`SELECT uuid FROM "Task" WHERE uuid = ${input.taskUuid} AND "companyUuid" = ${input.companyUuid} FOR UPDATE`;

    let task = await tx.task.findFirst({
      where: { companyUuid: input.companyUuid, uuid: input.taskUuid },
    });
    if (!task || task.projectUuid !== input.projectUuid) {
      throw new WorkflowTransitionError("task_not_found", "Task not found", 404);
    }

    const effective = await getEffectiveWorkflow(input.companyUuid, input.projectUuid, tx);
    const statuses = asStatuses(effective.statuses);
    const transitions = asTransitions(effective.transitions);
    const bindings = asBindings(effective.bindings);
    const statusByUuid = new Map(statuses.map((status) => [status.uuid, status]));

    // Lazy repair of null/dangling workflow state is part of workflow authority.
    let currentWorkflowStatusUuid = task.workflowStatusUuid as string | null;
    if (!currentWorkflowStatusUuid || !statusByUuid.has(currentWorkflowStatusUuid)) {
      const category = coreStatusToLifecycleCategory(task.status);
      const fallbackCategories = category === "closed" ? [category, "done", "todo"] : [category, "todo"];
      let resolved: WorkflowStatusRow | null = null;
      for (const fallback of fallbackCategories) {
        resolved = resolveWorkflowStatusForLifecycleCategory(statuses, fallback) as WorkflowStatusRow | null;
        if (resolved) break;
      }
      if (!resolved) {
        rejection = await writeRejection(
          tx,
          postCommit,
          input,
          "workflow_status_unresolvable",
          "Task workflow status cannot be resolved in the effective workflow",
          { coreStatus: task.status },
        );
        return { rejection };
      }
      await tx.task.update({
        where: { uuid: input.taskUuid },
        data: { workflowStatusUuid: resolved.uuid },
      });
      currentWorkflowStatusUuid = resolved.uuid;
      task = { ...task, workflowStatusUuid: resolved.uuid };
    }

    const currentStatus = statusByUuid.get(currentWorkflowStatusUuid)!;
    const baseAuditValue = {
      fromWorkflowStatusUuid: currentWorkflowStatusUuid,
      fromWorkflowStatusKey: currentStatus.key,
      targetWorkflowStatusUuid: input.targetStatusUuid ?? null,
      actorKind: input.actorKind,
      source: input.source,
    };

    if (
      input.expectedWorkflowStatusUuid &&
      input.expectedWorkflowStatusUuid !== currentWorkflowStatusUuid
    ) {
      rejection = await writeRejection(
        tx,
        postCommit,
        input,
        "stale_source",
        "Task workflow status changed before the transition was executed",
        {
          ...baseAuditValue,
          expectedWorkflowStatusUuid: input.expectedWorkflowStatusUuid,
          actualWorkflowStatusUuid: currentWorkflowStatusUuid,
        },
      );
      return { rejection };
    }

    if (input.targetStatusUuid && !statusByUuid.has(input.targetStatusUuid)) {
      rejection = await writeRejection(
        tx,
        postCommit,
        input,
        "target_status_not_found",
        "Target workflow status is not part of the effective project workflow",
        baseAuditValue,
        400,
      );
      return { rejection };
    }

    // Target selection is deliberately explicit in fan-out workflows. A single
    // outgoing edge may be inferred for legacy convenience; multiple outgoing
    // edges require either targetStatusUuid or transitionUuid so automation can
    // never choose a business path implicitly.
    const outgoing = transitions.filter((transition) =>
      transition.fromStatusUuid === currentWorkflowStatusUuid,
    );
    let transition: WorkflowTransitionRow | undefined;
    if (input.transitionUuid) {
      transition = outgoing.find((candidate) => candidate.uuid === input.transitionUuid);
      if (transition && input.targetStatusUuid && transition.toStatusUuid !== input.targetStatusUuid) {
        transition = undefined;
      }
    } else if (input.targetStatusUuid) {
      transition = outgoing.find((candidate) => candidate.toStatusUuid === input.targetStatusUuid);
    } else if (outgoing.length === 1) {
      transition = outgoing[0];
    }

    if (!transition) {
      const explicitTargetRequired = !input.targetStatusUuid && !input.transitionUuid && outgoing.length > 1;
      rejection = await writeRejection(
        tx,
        postCommit,
        input,
        explicitTargetRequired ? "explicit_target_required" : "invalid_transition",
        explicitTargetRequired
          ? "Multiple outgoing workflow transitions are configured; specify targetStatusUuid or transitionUuid"
          : input.targetStatusUuid
            ? `No directed workflow transition exists from ${currentStatus.key} to ${statusByUuid.get(input.targetStatusUuid)?.key ?? input.targetStatusUuid}`
            : "No matching directed workflow transition exists from the current workflow status",
        {
          ...baseAuditValue,
          outgoingTransitionCount: outgoing.length,
          transitionUuid: input.transitionUuid ?? null,
        },
        explicitTargetRequired ? 400 : 409,
      );
      return { rejection };
    }

    const targetStatus = statusByUuid.get(transition.toStatusUuid);
    if (!targetStatus) {
      rejection = await writeRejection(
        tx,
        postCommit,
        input,
        "target_status_not_found",
        "Target workflow status is not part of the effective project workflow",
        {
          ...baseAuditValue,
          targetWorkflowStatusUuid: transition.toStatusUuid,
          transitionUuid: transition.uuid,
        },
        400,
      );
      return { rejection };
    }

    const targetCoreStatus = deriveTargetCoreStatus(task.status, targetStatus);
    const currentBinding = bindings.find((binding) => binding.statusUuid === currentWorkflowStatusUuid && binding.enabled);
    const targetBinding = bindings.find((binding) => binding.statusUuid === targetStatus.uuid && binding.enabled);

    const authorization = await authorizeWorkflowActor(
      tx,
      input,
      task,
      currentBinding,
      transition,
      targetStatus,
      targetCoreStatus,
      effective.automationMode,
    );
    if (!authorization.allowed) {
      rejection = await writeRejection(
        tx,
        postCommit,
        input,
        authorization.reason ?? "workflow_actor_denied",
        "Actor is not authorized to execute this workflow transition",
        {
          ...baseAuditValue,
          toWorkflowStatusUuid: targetStatus.uuid,
          toWorkflowStatusKey: targetStatus.key,
          transitionUuid: transition.uuid,
          transitionKey: transition.key,
        },
        403,
      );
      return { rejection };
    }

    // Existing dependency gate: execution-like lifecycle entries follow exactly
    // the legacy in_progress rules. Force remains restricted to user/super_admin.
    const forceAllowed = Boolean(input.force && (input.actorType === "user" || input.actorType === "super_admin"));
    if (targetCoreStatus === "in_progress") {
      const dependencies = await checkDependenciesResolved(input.taskUuid, tx);
      if (!dependencies.resolved && !forceAllowed) {
        rejection = await writeRejection(
          tx,
          postCommit,
          input,
          "blocked_by_dependencies",
          "Task dependencies are not resolved",
          {
            ...baseAuditValue,
            toWorkflowStatusUuid: targetStatus.uuid,
            transitionUuid: transition.uuid,
            blockers: dependencies.blockers,
          },
          409,
          { blocked: true, blockers: dependencies.blockers },
        );
        return { rejection };
      }
      if (!dependencies.resolved && forceAllowed) {
        const forced = await createActivityInTx(tx, {
          companyUuid: input.companyUuid,
          projectUuid: input.projectUuid,
          targetType: "task",
          targetUuid: input.taskUuid,
          actorType: input.actorType,
          actorUuid: input.actorUuid,
          action: "force_status_change",
          value: {
            from: task.status,
            to: targetCoreStatus,
            blockers: dependencies.blockers,
            workflowTransitionUuid: transition.uuid,
          },
          sessionUuid: input.sessionUuid,
          sessionName: input.sessionName,
        });
        postCommit.push(forced.publish);
      }
    }

    const automated = isAutomatedTransition(input);
    const automatedFinal = automated && isProtectedFinalTransition(targetStatus, targetCoreStatus);
    let automatedCriteriaSnapshot: unknown = null;
    if (automatedFinal) {
      // Automated completion is protected for every terminal/done-like target,
      // including a custom terminal that maps to closed rather than done.
      const criteria = await checkAutomatedFinalCriteria(tx, input.taskUuid);
      automatedCriteriaSnapshot = criteria.criteriaSnapshot;
      if (!criteria.allowed) {
        rejection = await writeRejection(
          tx,
          postCommit,
          input,
          "acceptance_criteria_not_ready",
          "Automated final completion requires every required criterion to be dev-passed with evidence",
          {
            ...baseAuditValue,
            toWorkflowStatusUuid: targetStatus.uuid,
            transitionUuid: transition.uuid,
            invalidCriteria: criteria.invalidCriteria,
          },
        );
        return { rejection };
      }
    } else if (targetCoreStatus === "done") {
      const gate = await checkAcceptanceCriteriaGate(input.taskUuid, tx);
      if (!gate.allowed) {
        rejection = await writeRejection(
          tx,
          postCommit,
          input,
          "acceptance_criteria_gate",
          gate.reason ?? "Acceptance criteria are not passed",
          {
            ...baseAuditValue,
            toWorkflowStatusUuid: targetStatus.uuid,
            transitionUuid: transition.uuid,
            acceptanceSummary: gate.summary,
          },
          409,
          { summary: gate.summary, unresolvedCriteria: gate.unresolvedCriteria },
        );
        return { rejection };
      }
    }

    const budget = clampAutomationMaxConsecutive(effective.automationMaxConsecutive);
    const circuit = await tx.workflowAutomationCircuit.upsert({
      where: { taskUuid: input.taskUuid },
      create: { companyUuid: input.companyUuid, taskUuid: input.taskUuid, consecutiveAutomatedCount: 0 },
      update: {},
    });
    if (automated && isAutomationPaused(circuit, budget)) {
      rejection = await writeRejection(
        tx,
        postCommit,
        input,
        "automation_paused",
        "Workflow automation is paused for this task; a project editor must move it manually or resume automation",
        {
          ...baseAuditValue,
          toWorkflowStatusUuid: targetStatus.uuid,
          transitionUuid: transition.uuid,
          automationBudgetCount: circuit.consecutiveAutomatedCount,
          automationMaxConsecutive: budget,
        },
      );
      return { rejection };
    }

    const manualHumanReset = input.actorKind === "human" && (input.actorType === "user" || input.actorType === "super_admin");
    const nextCount = automated ? circuit.consecutiveAutomatedCount + 1 : manualHumanReset ? 0 : circuit.consecutiveAutomatedCount;
    const pauseNow = automated && nextCount >= budget;
    const automationPaused = pauseNow || (!manualHumanReset && isAutomationPaused(circuit, budget));
    const entryEventKey = `${input.taskUuid}:${transition.uuid}:${targetStatus.uuid}:${nextCount}:${randomUUID()}`;
    await tx.workflowAutomationCircuit.update({
      where: { taskUuid: input.taskUuid },
      data: {
        consecutiveAutomatedCount: nextCount,
        pausedAt: pauseNow ? new Date() : manualHumanReset ? null : circuit.pausedAt,
        lastEntryEventKey: automated ? entryEventKey : manualHumanReset ? null : circuit.lastEntryEventKey,
      },
    });

    // Workflow state and core lifecycle state commit together. The exact target
    // workflow status is written first, then the shared core update side effects
    // run with reverse projection disabled so they cannot override that choice.
    await tx.task.update({
      where: { uuid: input.taskUuid },
      data: { workflowStatusUuid: targetStatus.uuid },
    });
    if (targetCoreStatus !== task.status) {
      await applyTaskUpdateInTx(
        tx,
        input.taskUuid,
        { status: targetCoreStatus },
        { actorType: input.actorType, actorUuid: input.actorUuid },
        { skipWorkflowProjection: true },
      );
    }

    const auditBase = {
      taskUuid: input.taskUuid,
      projectUuid: input.projectUuid,
      fromWorkflowStatusUuid: currentWorkflowStatusUuid,
      fromWorkflowStatusKey: currentStatus.key,
      fromWorkflowStatusLabel: currentStatus.label,
      toWorkflowStatusUuid: targetStatus.uuid,
      toWorkflowStatusKey: targetStatus.key,
      toWorkflowStatusLabel: targetStatus.label,
      transitionUuid: transition.uuid,
      transitionKey: transition.key,
      transitionLabel: transition.label ?? null,
      coreFromStatus: task.status,
      coreToStatus: targetCoreStatus,
      actorType: actorTypeForActivity(input.actorType),
      actorUuid: input.actorUuid,
      actorKind: input.actorKind,
      source: input.source,
      provenance: {
        source: input.source,
        actorKind: input.actorKind,
        actorType: actorTypeForActivity(input.actorType),
        actorUuid: input.actorUuid,
      },
      automationBudgetCount: nextCount,
      automationMaxConsecutive: budget,
      automationPaused,
      automationBudget: {
        count: nextCount,
        maxConsecutive: budget,
        paused: automationPaused,
      },
    };

    const outgoingTransitions = transitions
      .filter((t) => t.fromStatusUuid === targetStatus.uuid)
      .map((t) => {
        const dest = statusByUuid.get(t.toStatusUuid);
        return {
          uuid: t.uuid,
          key: t.key,
          label: t.label ?? null,
          toStatusUuid: t.toStatusUuid,
          toStatusKey: dest?.key ?? null,
          toStatusLabel: dest?.label ?? null,
          automationPolicy: t.automationPolicy,
        };
      });

    const transitioned = await createActivityInTx(tx, {
      companyUuid: input.companyUuid,
      projectUuid: input.projectUuid,
      targetType: "task",
      targetUuid: input.taskUuid,
      actorType: actorTypeForActivity(input.actorType),
      actorUuid: input.actorUuid,
      action: "workflow_transitioned",
      value: auditBase,
      sessionUuid: input.sessionUuid,
      sessionName: input.sessionName,
    });
    postCommit.push(transitioned.publish);

    const entered = await createActivityInTx(tx, {
      companyUuid: input.companyUuid,
      projectUuid: input.projectUuid,
      targetType: "task",
      targetUuid: input.taskUuid,
      actorType: actorTypeForActivity(input.actorType),
      actorUuid: input.actorUuid,
      action: "workflow_status_entered",
      value: {
        ...auditBase,
        entryEventKey,
        automationBindingUuid: targetBinding?.uuid ?? null,
        binding: targetBinding
          ? {
              uuid: targetBinding.uuid,
              enabled: targetBinding.enabled,
              primaryAgentUuid: targetBinding.primaryAgentUuid ?? null,
              primaryAgentInstanceUuid: targetBinding.primaryAgentInstanceUuid ?? null,
              backupAgentUuid: targetBinding.backupAgentUuid ?? null,
              backupAgentInstanceUuid: targetBinding.backupAgentInstanceUuid ?? null,
              instructions: targetBinding.instructions ?? null,
            }
          : null,
        instructions: targetBinding?.instructions ?? null,
        outgoingTransitions,
        deliveryRecipientRole: automationPaused ? "none" : bindingRecipientRole(targetBinding),
        stalledOutcome: automationPaused ? "automation_paused" : null,
      },
      sessionUuid: input.sessionUuid,
      sessionName: input.sessionName,
    });
    postCommit.push(entered.publish);

    if (automatedFinal) {
      const finalAudit = await createActivityInTx(tx, {
        companyUuid: input.companyUuid,
        projectUuid: input.projectUuid,
        targetType: "task",
        targetUuid: input.taskUuid,
        actorType: actorTypeForActivity(input.actorType),
        actorUuid: input.actorUuid,
        action: "workflow_final_completion_auto",
        value: {
          ...auditBase,
          criteriaSnapshot: automatedCriteriaSnapshot,
        },
        sessionUuid: input.sessionUuid,
        sessionName: input.sessionName,
      });
      postCommit.push(finalAudit.publish);
    }

    if (pauseNow) {
      const paused = await createActivityInTx(tx, {
        companyUuid: input.companyUuid,
        projectUuid: input.projectUuid,
        targetType: "task",
        targetUuid: input.taskUuid,
        actorType: actorTypeForActivity(input.actorType),
        actorUuid: input.actorUuid,
        action: "workflow_automation_paused",
        value: {
          ...auditBase,
          reason: "automation_budget_reached",
        },
        sessionUuid: input.sessionUuid,
        sessionName: input.sessionName,
      });
      postCommit.push(paused.publish);
    }

    return {
      rejection: null,
      currentWorkflowStatusUuid,
      currentStatus,
      targetStatus,
      transition,
      fromCoreStatus: task.status as string,
      targetCoreStatus,
      automated,
      manualHumanReset,
      nextCount,
      budget,
      pauseNow,
      proposalUuid: task.proposalUuid as string | null,
    };
  });

  if (rejection || outcome.rejection) {
    for (const publish of postCommit.splice(0)) publish();
    throw rejection ?? outcome.rejection;
  }

  // Publish audit events only after the transaction has committed, then emit
  // the realtime change event. Notification/trigger listeners therefore never
  // observe a workflow entry whose state update rolled back.
  for (const publish of postCommit.splice(0)) publish();
  eventBus.emitChange({
    companyUuid: input.companyUuid,
    projectUuid: input.projectUuid,
    entityType: "task",
    entityUuid: input.taskUuid,
    action: "updated",
    actorUuid: input.actorUuid,
  });

  if (outcome.targetCoreStatus !== outcome.fromCoreStatus && outcome.proposalUuid) {
    try {
      const { projectDocumentWorkflowTaskRollup } = await import("@/services/document-workflow.service");
      await projectDocumentWorkflowTaskRollup(input.taskUuid);
    } catch (err) {
      logger.warn({ err, taskUuid: input.taskUuid }, "Document workflow task rollup failed");
    }
  }

  const formattedTask = await getTask(input.companyUuid, input.taskUuid);
  return {
    ok: true,
    taskUuid: input.taskUuid,
    projectUuid: input.projectUuid,
    fromWorkflowStatusUuid: outcome.currentWorkflowStatusUuid,
    toWorkflowStatusUuid: outcome.targetStatus.uuid,
    transitionUuid: outcome.transition.uuid,
    transitionKey: outcome.transition.key,
    fromCoreStatus: outcome.fromCoreStatus,
    toCoreStatus: outcome.targetCoreStatus,
    coreStatusChanged: outcome.targetCoreStatus !== outcome.fromCoreStatus,
    automation: {
      automated: outcome.automated,
      consecutiveAutomatedCount: outcome.nextCount,
      budget: outcome.budget,
      paused: outcome.pauseNow,
      reset: outcome.manualHumanReset,
    },
    task: formattedTask,
  };
}

/**
 * Explicit editor recovery path for the automation circuit. This is separate
 * from a manual workflow move: it only resets the consecutive automated count
 * and paused state, then audits the recovery decision.
 */
export async function resumeWorkflowAutomation(params: {
  companyUuid: string;
  projectUuid: string;
  taskUuid: string;
  actorType: string;
  actorUuid: string;
}) {
  if (params.actorType !== "user" && params.actorType !== "super_admin") {
    throw new WorkflowTransitionError("project_editor_required", "Only a project editor can resume workflow automation", 403);
  }
  if (params.actorType === "user") {
    const allowed = await canActorAccessProject(
      params.companyUuid,
      { type: "user", uuid: params.actorUuid },
      params.projectUuid,
      "editor",
    );
    if (!allowed) {
      throw new WorkflowTransitionError("project_editor_required", "Only a project editor can resume workflow automation", 403);
    }
  }

  const postCommit: Array<() => void> = [];
  const circuit = await prisma.$transaction(async (tx) => {
    await lockResearchProject(tx, params.companyUuid, params.projectUuid);
    await tx.$queryRaw`SELECT uuid FROM "Task" WHERE uuid = ${params.taskUuid} AND "companyUuid" = ${params.companyUuid} FOR UPDATE`;
    const task = await tx.task.findFirst({
      where: { companyUuid: params.companyUuid, uuid: params.taskUuid, projectUuid: params.projectUuid },
      select: { uuid: true },
    });
    if (!task) throw new WorkflowTransitionError("task_not_found", "Task not found", 404);
    const row = await tx.workflowAutomationCircuit.upsert({
      where: { taskUuid: params.taskUuid },
      create: { companyUuid: params.companyUuid, taskUuid: params.taskUuid, consecutiveAutomatedCount: 0 },
      update: {},
    });
    const activity = await createActivityInTx(tx, {
      companyUuid: params.companyUuid,
      projectUuid: params.projectUuid,
      targetType: "task",
      targetUuid: params.taskUuid,
      actorType: params.actorType,
      actorUuid: params.actorUuid,
      action: "workflow_automation_resumed",
      value: {
        previousConsecutiveAutomatedCount: row.consecutiveAutomatedCount,
        consecutiveAutomatedCount: 0,
      },
    });
    postCommit.push(activity.publish);
    return tx.workflowAutomationCircuit.update({
      where: { taskUuid: params.taskUuid },
      data: { consecutiveAutomatedCount: 0, pausedAt: null, lastEntryEventKey: null },
    });
  });

  for (const publish of postCommit.splice(0)) publish();
  eventBus.emitChange({
    companyUuid: params.companyUuid,
    projectUuid: params.projectUuid,
    entityType: "task",
    entityUuid: params.taskUuid,
    action: "updated",
    actorUuid: params.actorUuid,
  });
  return circuit;
}
