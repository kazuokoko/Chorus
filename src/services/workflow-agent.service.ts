// src/services/workflow-agent.service.ts
// Agent-facing workflow read/execution contract. The read model exposes the
// effective workflow plus caller-specific transition authority; execution only
// chooses the narrowest valid agent actor kind and delegates all graph, gate,
// audit, and lifecycle writes to workflow-transition.service.

import { prisma } from "@/lib/prisma";
import { canActorAccessProject } from "@/services/project-access.service";
import {
  clampAutomationMaxConsecutive,
  coreStatusToLifecycleCategory,
  getEffectiveWorkflow,
  isAutomationPaused,
  resolveWorkflowStatusForLifecycleCategory,
  serializeEffectiveWorkflow,
} from "@/services/workflow.service";
import {
  authorizeWorkflowActor,
  bindingLogicalAgents,
  deriveTargetCoreStatus,
  isProtectedFinalTransition,
  taskAssigneeLogicalAgentUuid,
  transitionTaskWorkflow,
  WorkflowTransitionError,
  type WorkflowActorKind,
  type WorkflowBindingRow,
  type WorkflowStatusRow,
  type WorkflowTransitionRow,
  type WorkflowTransitionSuccess,
} from "@/services/workflow-transition.service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

interface ActorRef {
  type: "agent";
  uuid: string;
}

interface TaskRow {
  uuid: string;
  projectUuid: string;
  status: string;
  workflowStatusUuid?: string | null;
  assigneeType?: string | null;
  assigneeUuid?: string | null;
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

function stripInternalId(row: Record<string, unknown>) {
  const rest = { ...row };
  delete rest.id;
  return rest;
}

/** Serialize workflow configuration for agents without database serial ids. */
function serializeWorkflowForAgent(effective: Parameters<typeof serializeEffectiveWorkflow>[0]) {
  const serialized = serializeEffectiveWorkflow(effective) as Record<string, unknown> & {
    statuses: ReadonlyArray<Record<string, unknown>>;
    transitions: ReadonlyArray<Record<string, unknown>>;
    bindings: ReadonlyArray<Record<string, unknown>>;
    adjacency: Record<string, ReadonlyArray<Record<string, unknown>>>;
  };
  return {
    ...serialized,
    statuses: serialized.statuses.map(stripInternalId),
    transitions: serialized.transitions.map(stripInternalId),
    bindings: serialized.bindings.map(stripInternalId),
    adjacency: Object.fromEntries(Object.entries(serialized.adjacency).map(([fromStatusUuid, transitions]) => [
      fromStatusUuid,
      transitions.map(stripInternalId),
    ])),
  };
}

function resolveCurrentWorkflowStatus(
  task: TaskRow,
  statuses: WorkflowStatusRow[],
): { storedWorkflowStatusUuid: string | null; status: WorkflowStatusRow | null; repaired: boolean } {
  const stored = task.workflowStatusUuid ?? null;
  const storedStatus = stored ? statuses.find((status) => status.uuid === stored) ?? null : null;
  if (storedStatus) {
    return { storedWorkflowStatusUuid: stored, status: storedStatus, repaired: false };
  }
  const category = coreStatusToLifecycleCategory(task.status);
  const fallbacks = category === "closed" ? [category, "done", "todo"] : [category, "todo"];
  for (const fallback of fallbacks) {
    const resolved = resolveWorkflowStatusForLifecycleCategory(statuses, fallback) as WorkflowStatusRow | null;
    if (resolved) return { storedWorkflowStatusUuid: stored, status: resolved, repaired: true };
  }
  return { storedWorkflowStatusUuid: stored, status: null, repaired: true };
}

async function loadTaskWorkflowContext(companyUuid: string, taskUuid: string, db: Db = prisma) {
  const task = await db.task.findFirst({
    where: { companyUuid, uuid: taskUuid },
  }) as TaskRow | null;
  if (!task) return null;
  const effective = await getEffectiveWorkflow(companyUuid, task.projectUuid, db);
  const statuses = asStatuses(effective.statuses);
  const transitions = asTransitions(effective.transitions);
  const bindings = asBindings(effective.bindings);
  const current = resolveCurrentWorkflowStatus(task, statuses);
  const currentBinding = current.status
    ? bindings.find((binding) => binding.statusUuid === current.status!.uuid && binding.enabled)
    : undefined;
  const circuit = db.workflowAutomationCircuit?.findUnique
    ? await db.workflowAutomationCircuit.findUnique({ where: { taskUuid } })
    : null;
  return { task, effective, statuses, transitions, bindings, current, currentBinding, circuit };
}

async function resolveAgentActorKind(
  db: Db,
  companyUuid: string,
  task: TaskRow,
  currentBinding: WorkflowBindingRow | undefined,
  actorUuid: string,
): Promise<{ actorKind: WorkflowActorKind; bindingRole: "primary" | "backup" | null; assigneeLogicalAgentUuid: string | null }> {
  const logical = await bindingLogicalAgents(db, companyUuid, currentBinding);
  const bindingRole = logical.primary === actorUuid ? "primary" : logical.backup === actorUuid ? "backup" : null;
  const assigneeLogicalAgentUuid = await taskAssigneeLogicalAgentUuid(db, companyUuid, task);
  if (bindingRole) return { actorKind: "workflow_agent", bindingRole, assigneeLogicalAgentUuid };
  if (assigneeLogicalAgentUuid === actorUuid) return { actorKind: "assignee_agent", bindingRole, assigneeLogicalAgentUuid };
  // Use the workflow-agent lane for unauthorized callers so the authoritative
  // service emits the binding rejection rather than an assignee-centric one.
  return { actorKind: "workflow_agent", bindingRole, assigneeLogicalAgentUuid };
}

export interface GetTaskWorkflowInput {
  companyUuid: string;
  taskUuid: string;
  actor: ActorRef;
}

/**
 * Read the effective workflow state for one task from an agent's point of
 * view. Project-viewer authorization is checked here as well as by the MCP
 * transport wrapper; task workflow state is never lazily repaired or mutated.
 */
export async function getTaskWorkflowForActor(input: GetTaskWorkflowInput, db: Db = prisma) {
  const context = await loadTaskWorkflowContext(input.companyUuid, input.taskUuid, db);
  if (!context) {
    throw new WorkflowTransitionError("task_not_found", "Task not found", 404);
  }
  const { task, effective, statuses, transitions, current, currentBinding, circuit } = context;

  const projectAllowed = await canActorAccessProject(
    input.companyUuid,
    input.actor,
    task.projectUuid,
    "viewer",
    db,
  );
  if (!projectAllowed) {
    throw new WorkflowTransitionError("project_access_denied", "Insufficient project access", 403);
  }
  if (!current.status) {
    throw new WorkflowTransitionError(
      "workflow_status_unresolvable",
      "Task workflow status cannot be resolved in the effective workflow",
      409,
    );
  }

  const actorResolution = await resolveAgentActorKind(db, input.companyUuid, task, currentBinding, input.actor.uuid);
  const statusByUuid = new Map(statuses.map((status) => [status.uuid, status]));
  const outgoing = transitions.filter((transition) => transition.fromStatusUuid === current.status!.uuid);
  const outgoingTransitions = await Promise.all(outgoing.map(async (transition) => {
    const targetStatus = statusByUuid.get(transition.toStatusUuid);
    const targetCoreStatus = targetStatus ? deriveTargetCoreStatus(task.status, targetStatus) : null;
    const evaluation = targetStatus
      ? await authorizeWorkflowActor(
          db,
          {
            companyUuid: input.companyUuid,
            projectUuid: task.projectUuid,
            taskUuid: task.uuid,
            actorType: "agent",
            actorUuid: input.actor.uuid,
            actorKind: actorResolution.actorKind,
            source: "mcp",
          },
          task,
          currentBinding,
          transition,
          targetStatus,
          targetCoreStatus!,
          effective.automationMode,
        )
      : { allowed: false, reason: "target_status_not_found" as const };
    const final = targetStatus ? isProtectedFinalTransition(targetStatus, targetCoreStatus!) : false;
    return {
      uuid: transition.uuid,
      key: transition.key,
      label: transition.label ?? null,
      fromStatusUuid: transition.fromStatusUuid,
      toStatusUuid: transition.toStatusUuid,
      toStatusKey: targetStatus?.key ?? null,
      toStatusLabel: targetStatus?.label ?? null,
      targetLifecycleCategory: targetStatus?.lifecycleCategory ?? null,
      targetCoreStatus,
      automationPolicy: transition.automationPolicy,
      protectedFinal: final,
      allowed: evaluation.allowed,
      rejectionReason: evaluation.allowed ? null : evaluation.reason ?? "workflow_actor_denied",
    };
  }));
  const allowedTransitions = outgoingTransitions.filter((transition) => transition.allowed);
  const budget = clampAutomationMaxConsecutive(effective.automationMaxConsecutive);
  const logicalBinding = await bindingLogicalAgents(db, input.companyUuid, currentBinding);

  return {
    taskUuid: task.uuid,
    projectUuid: task.projectUuid,
    coreStatus: task.status,
    workflowStatusUuid: current.status.uuid,
    storedWorkflowStatusUuid: current.storedWorkflowStatusUuid,
    workflowStatusResolvedLazily: current.repaired,
    workflowStatus: {
      uuid: current.status.uuid,
      key: current.status.key,
      label: current.status.label,
      lifecycleCategory: current.status.lifecycleCategory,
      enterCoreStatus: current.status.enterCoreStatus,
      isInitial: current.status.isInitial,
      isTerminal: current.status.isTerminal,
      sortOrder: current.status.sortOrder,
    },
    workflow: serializeWorkflowForAgent(effective),
    activeBinding: currentBinding
      ? {
          uuid: currentBinding.uuid,
          statusUuid: currentBinding.statusUuid,
          enabled: currentBinding.enabled,
          primaryAgentUuid: currentBinding.primaryAgentUuid ?? null,
          primaryAgentInstanceUuid: currentBinding.primaryAgentInstanceUuid ?? null,
          backupAgentUuid: currentBinding.backupAgentUuid ?? null,
          backupAgentInstanceUuid: currentBinding.backupAgentInstanceUuid ?? null,
          logicalPrimaryAgentUuid: logicalBinding.primary,
          logicalBackupAgentUuid: logicalBinding.backup,
          instructions: currentBinding.instructions ?? null,
        }
      : null,
    instructions: currentBinding?.instructions ?? null,
    actor: {
      actorUuid: input.actor.uuid,
      actorKind: actorResolution.actorKind,
      bindingRole: actorResolution.bindingRole,
      assigneeLogicalAgentUuid: actorResolution.assigneeLogicalAgentUuid,
      canTransition: allowedTransitions.length > 0,
    },
    automation: {
      mode: effective.automationMode,
      maxConsecutive: budget,
      budget,
      consecutiveAutomatedCount: circuit?.consecutiveAutomatedCount ?? 0,
      paused: isAutomationPaused(circuit, budget),
      pausedAt: circuit?.pausedAt ?? null,
    },
    outgoingTransitions,
    allowedTransitions,
    outgoingTransitionCount: outgoingTransitions.length,
    explicitTargetRequired: outgoingTransitions.length > 1,
  };
}

export interface TransitionTaskWorkflowAsAgentInput {
  companyUuid: string;
  taskUuid: string;
  actorUuid: string;
  targetStatusUuid?: string;
  transitionUuid?: string;
  expectedWorkflowStatusUuid?: string;
  sessionUuid?: string;
  sessionName?: string;
}

/**
 * Resolve the correct narrow agent authority lane, then execute through the
 * canonical transition engine. A bound primary/backup uses workflow-agent
 * authority; an unbound task assignee uses the legacy-compatible assignee lane.
 */
export async function transitionTaskWorkflowAsAgent(
  input: TransitionTaskWorkflowAsAgentInput,
  db: Db = prisma,
): Promise<WorkflowTransitionSuccess> {
  const context = await loadTaskWorkflowContext(input.companyUuid, input.taskUuid, db);
  if (!context) {
    throw new WorkflowTransitionError("task_not_found", "Task not found", 404);
  }
  const actorResolution = await resolveAgentActorKind(
    db,
    input.companyUuid,
    context.task,
    context.currentBinding,
    input.actorUuid,
  );
  return transitionTaskWorkflow({
    companyUuid: input.companyUuid,
    projectUuid: context.task.projectUuid,
    taskUuid: input.taskUuid,
    targetStatusUuid: input.targetStatusUuid,
    transitionUuid: input.transitionUuid,
    expectedWorkflowStatusUuid: input.expectedWorkflowStatusUuid,
    actorType: "agent",
    actorUuid: input.actorUuid,
    actorKind: actorResolution.actorKind,
    source: "mcp",
    sessionUuid: input.sessionUuid,
    sessionName: input.sessionName,
  });
}
