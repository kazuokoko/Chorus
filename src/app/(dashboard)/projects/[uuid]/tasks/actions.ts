"use server";

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import { listTasks, updateTask, getTaskByUuid, getProjectTaskDependencies, checkDependenciesResolved, checkAcceptanceCriteriaGate } from "@/services/task.service";
import { createActivity } from "@/services/activity.service";
import { getProjectWorkflowWithBindings } from "@/services/workflow-ui.service";
import {
  transitionTaskWorkflow,
  resumeWorkflowAutomation,
  WorkflowTransitionError,
} from "@/services/workflow-transition.service";
import logger from "@/lib/logger";
import { denyUnlessEntityAccess, denyUnlessProjectAccess } from "@/lib/project-access-action";

// Map column IDs to task statuses
const columnToStatusMap: Record<string, string> = {
  todo: "open",
  in_progress: "in_progress",
  to_verify: "to_verify",
  done: "done",
};

export async function moveTaskToColumnAction(
  taskUuid: string,
  columnId: string,
  projectUuid: string
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    // Verify task exists and belongs to this company
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    // Get the new status from the column
    const newStatus = columnToStatusMap[columnId];
    if (!newStatus) {
      return { success: false, error: "Invalid column" };
    }

    // Dependency check when moving to in_progress
    if (newStatus === "in_progress") {
      const depResult = await checkDependenciesResolved(taskUuid);
      if (!depResult.resolved) {
        return { success: false, error: "Dependencies not resolved", blocked: true, blockers: depResult.blockers };
      }
    }

    // Don't allow moving to done directly for non-verified tasks
    // Done column should only be reached through verify action
    if (newStatus === "done" && task.status !== "to_verify") {
      // When dragging to done column, set to_verify instead
      await updateTask(taskUuid, { status: "to_verify" }, { actorType: auth.type, actorUuid: auth.actorUuid });
    } else if (newStatus === "done" && task.status === "to_verify") {
      // If task is in to_verify and dragged to done, verify it
      const gate = await checkAcceptanceCriteriaGate(taskUuid);
      if (!gate.allowed) {
        return { success: false, error: gate.reason || "Not all required acceptance criteria are passed", gateBlocked: true, unresolvedCriteria: gate.unresolvedCriteria || [] };
      }
      await updateTask(taskUuid, { status: "done" }, { actorType: auth.type, actorUuid: auth.actorUuid });
    } else {
      await updateTask(taskUuid, { status: newStatus }, { actorType: auth.type, actorUuid: auth.actorUuid });
    }

    revalidatePath(`/projects/${projectUuid}/tasks`);
    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to move task");
    return { success: false, error: "Failed to move task" };
  }
}

export async function forceMoveTaskToColumnAction(
  taskUuid: string,
  status: string
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const task = await getTaskByUuid(auth.companyUuid, taskUuid);
    if (!task) {
      return { success: false, error: "Task not found" };
    }

    await updateTask(taskUuid, { status }, { actorType: auth.type, actorUuid: auth.actorUuid });

    await createActivity({
      companyUuid: auth.companyUuid,
      projectUuid: task.projectUuid,
      targetType: "task",
      targetUuid: task.uuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      action: "force_status_change",
      value: JSON.stringify({
        from: task.status,
        to: status,
      }),
    });

    return { success: true };
  } catch (error) {
    logger.error({ err: error }, "Failed to force move task");
    return { success: false, error: "Failed to force move task" };
  }
}

export async function fetchTasksAction(projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false as const, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const { tasks } = await listTasks({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip: 0,
      take: 1000,
    });
    return { success: true as const, data: tasks };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch tasks");
    return { success: false as const, error: "Failed to fetch tasks" };
  }
}

export async function getProjectDependenciesAction(projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { nodes: [], edges: [] };
  }
  if (await denyUnlessProjectAccess(auth, projectUuid, "viewer")) {
    return { nodes: [], edges: [] };
  }

  try {
    return await getProjectTaskDependencies(auth.companyUuid, projectUuid);
  } catch (error) {
    logger.error({ err: error }, "Failed to get project dependencies");
    return { nodes: [], edges: [] };
  }
}

export async function getProjectWorkflowAction(projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false as const, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const data = await getProjectWorkflowWithBindings(auth.companyUuid, projectUuid);
    return { success: true as const, data };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch project workflow");
    return { success: false as const, error: "Failed to fetch project workflow" };
  }
}

export async function transitionTaskWorkflowAction(params: {
  taskUuid: string;
  targetStatusUuid: string;
  expectedWorkflowStatusUuid?: string;
  projectUuid: string;
  force?: boolean;
}) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false as const, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", params.taskUuid, "editor");
  if (denied) return denied;

  try {
    const result = await transitionTaskWorkflow({
      companyUuid: auth.companyUuid,
      projectUuid: params.projectUuid,
      taskUuid: params.taskUuid,
      targetStatusUuid: params.targetStatusUuid,
      expectedWorkflowStatusUuid: params.expectedWorkflowStatusUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
      actorKind: "human",
      force: params.force,
      source: "board",
    });
    revalidatePath(`/projects/${params.projectUuid}/tasks`);
    return { success: true as const, data: result };
  } catch (error) {
    if (error instanceof WorkflowTransitionError) {
      const details = (error.details ?? {}) as Record<string, unknown>;
      if (error.code === "blocked_by_dependencies") {
        return {
          success: false as const,
          error: error.message,
          rejectionCode: error.code,
          blocked: true as const,
          blockers: Array.isArray(details.blockers) ? details.blockers : [],
        };
      }
      if (error.code === "acceptance_criteria_gate") {
        return {
          success: false as const,
          error: error.message,
          rejectionCode: error.code,
          gateBlocked: true as const,
          unresolvedCriteria: Array.isArray(details.unresolvedCriteria) ? details.unresolvedCriteria : [],
        };
      }
      return {
        success: false as const,
        error: error.message,
        rejectionCode: error.code,
      };
    }
    logger.error({ err: error }, "Failed to transition task workflow");
    return { success: false as const, error: "Failed to transition task" };
  }
}

export async function resumeWorkflowAutomationAction(
  taskUuid: string,
  projectUuid: string,
) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false as const, error: "Unauthorized" };
  }
  const denied = await denyUnlessEntityAccess(auth, "task", taskUuid, "editor");
  if (denied) return denied;

  try {
    const circuit = await resumeWorkflowAutomation({
      companyUuid: auth.companyUuid,
      projectUuid,
      taskUuid,
      actorType: auth.type,
      actorUuid: auth.actorUuid,
    });
    revalidatePath(`/projects/${projectUuid}/tasks`);
    return { success: true as const, circuit };
  } catch (error) {
    logger.error({ err: error }, "Failed to resume workflow automation");
    return { success: false as const, error: "Failed to resume workflow automation" };
  }
}
