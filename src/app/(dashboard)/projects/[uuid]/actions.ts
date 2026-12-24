"use server";

import { redirect } from "next/navigation";
import { getServerAuthContext } from "@/lib/auth-server";
import { deleteProject } from "@/services/project.service";
import { ApiError } from "@/lib/api-handler";
import {
  CwdServiceError,
  type ProjectAgentCwdMutations,
  updateProjectWithAgentCwds,
} from "@/services/project-agent-cwd.service";
import { revalidatePath } from "next/cache";
import {
  getActiveSessionsForProject,
  getActiveWorkersForProject,
  type TaskSessionInfo,
} from "@/services/session.service";
import logger from "@/lib/logger";
import {
  denyUnlessProjectAccess,
  denyUnlessProjectOperation,
} from "@/lib/project-access-action";

export async function deleteProjectAction(projectUuid: string) {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectOperation(auth, projectUuid, "manage_project");
  if (denied) return denied;

  try {
    const deleted = await deleteProject(auth.companyUuid, projectUuid, auth);
    if (!deleted) {
      return { success: false, error: "Project not found" };
    }
  } catch (error) {
    logger.error({ err: error }, "Failed to delete project");
    return { success: false, error: "Failed to delete project" };
  }

  redirect("/projects");
}

/**
 * Update project settings and Agent cwd preferences. Legacy workflow fields
 * are accepted for backward compatibility but ignored by the backend.
 *
 * ---
 * Cập nhật cài đặt project và cwd của Agent. Hai field workflow cũ được nhận
 * để tương thích ngược nhưng backend bỏ qua hoàn toàn.
 */
export async function updateProjectAction(
  projectUuid: string,
  data: {
    name?: string;
    description?: string | null;
    /** @deprecated Accepted-and-ignored; document_first is always available by permission. */
    documentFirstEnabled?: boolean;
    /** @deprecated Accepted-and-ignored; preselect is stored per user in the UI. */
    defaultWorkflowType?: string;
    agentCwds: ProjectAgentCwdMutations;
  },
): Promise<
  | { success: true; data: Awaited<ReturnType<typeof updateProjectWithAgentCwds>> }
  | { success: false; error: { code: string; message: string; agentUuid?: string } }
> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: { code: "UNAUTHORIZED", message: "Unauthorized" } };
  }
  const denied = await denyUnlessProjectOperation(auth, projectUuid, "manage_project");
  if (denied) {
    return {
      success: false,
      error: {
        code: denied.error.endsWith("not found") ? "NOT_FOUND" : "FORBIDDEN",
        message: denied.error,
      },
    };
  }

  try {
    // Deprecated workflow fields in `data` are intentionally not forwarded.
    const updated = await updateProjectWithAgentCwds({
      name: data.name,
      description: data.description,
      agentCwds: data.agentCwds,
      companyUuid: auth.companyUuid,
      userUuid: auth.actorUuid,
      projectUuid,
      auth,
    });
    revalidatePath(`/projects/${projectUuid}/dashboard`);
    return { success: true, data: updated };
  } catch (error) {
    if (error instanceof CwdServiceError) {
      return {
        success: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.agentUuid ? { agentUuid: error.agentUuid } : {}),
        },
      };
    }
    if (error instanceof ApiError) {
      return { success: false, error: { code: error.code, message: error.message } };
    }
    logger.error({ err: error }, "Failed to update project");
    return {
      success: false,
      error: { code: "INTERNAL_ERROR", message: "Failed to update project" },
    };
  }
}

export async function getProjectActiveSessionsAction(projectUuid: string): Promise<{
  success: boolean;
  data?: TaskSessionInfo[];
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const sessions = await getActiveSessionsForProject(auth.companyUuid, projectUuid);
    return { success: true, data: sessions };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch active sessions");
    return { success: false, error: "Failed to fetch active sessions" };
  }
}

/** Data payload of {@link getProjectActiveWorkersAction}. */
export interface ProjectActiveWorkersData {
  /** Slot-capped worker list (≤ 7) for rendering the pixel canvas. */
  workers: TaskSessionInfo[];
  /** TRUE total active worker count, even when `workers` is capped at 7. */
  workerCount: number;
}

/**
 * Active workers for the project Pixel Workspace page.
 *
 * Result shape is deliberately SEPARATE from {@link getProjectActiveSessionsAction}'s
 * plain `TaskSessionInfo[]`: the Pixel Workspace page must show the TRUE total
 * worker count even when the visual canvas slots are capped at 7, so this action
 * returns `{ workers (capped ≤7 for slots), workerCount (true total) }`.
 *
 * @param projectUuid - project whose active workers should be listed
 * @returns `{ success, data?: { workers, workerCount }, error? }`; same auth and
 *   project-access gating (viewer) as the sessions action.
 */
export async function getProjectActiveWorkersAction(projectUuid: string): Promise<{
  success: boolean;
  data?: { workers: TaskSessionInfo[]; workerCount: number };
  error?: string;
}> {
  const auth = await getServerAuthContext();
  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectAccess(auth, projectUuid, "viewer");
  if (denied) return denied;

  try {
    const result = await getActiveWorkersForProject(auth.companyUuid, projectUuid);
    return { success: true, data: result };
  } catch (error) {
    logger.error({ err: error }, "Failed to fetch active workers");
    return { success: false, error: "Failed to fetch active workers" };
  }
}
