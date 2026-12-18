"use server";

// Server Actions for Project mutations
// Uses Service layer for database operations

import { revalidatePath } from "next/cache";
import { getServerAuthContext } from "@/lib/auth-server";
import * as projectService from "@/services/project.service";
import { isProjectVisibility, type ProjectVisibility } from "@/services/project-access.service";
import { denyUnlessProjectOperation } from "@/lib/project-access-action";
import { ApiError } from "@/lib/api-handler";

// Error response type
export interface ActionError {
  success: false;
  error: string;
}

// Success response type
export interface ActionSuccess<T> {
  success: true;
  data: T;
}

// Create project action
export async function createProject(
  name: string,
  description?: string,
  visibility: ProjectVisibility = "public"
): Promise<ActionSuccess<{ uuid: string }> | ActionError> {
  const auth = await getServerAuthContext();

  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  if (!isProjectVisibility(visibility)) {
    return { success: false, error: "Invalid visibility" };
  }

  const project = await projectService.createProject({
    companyUuid: auth.companyUuid,
    name,
    description,
    visibility,
    createdByUuid: auth.actorUuid,
    actor: { type: "user", uuid: auth.actorUuid },
  });

  // Revalidate projects list
  revalidatePath("/projects");

  return { success: true, data: { uuid: project.uuid } };
}

/**
 * Update project settings server action. Legacy workflow fields are accepted
 * for backward compatibility but ignored (document_first is always available).
 *
 * ---
 * Server action cập nhật cài đặt project. Hai field workflow cũ được nhận để
 * tương thích ngược nhưng bỏ qua hoàn toàn.
 */
export async function updateProject(
  uuid: string,
  data: {
    name?: string;
    description?: string;
    /** @deprecated Accepted-and-ignored; document_first is always available by permission. */
    documentFirstEnabled?: boolean;
    /** @deprecated Accepted-and-ignored; preselect is stored per user in the UI. */
    defaultWorkflowType?: string;
  }
): Promise<ActionSuccess<{ uuid: string }> | ActionError> {
  const auth = await getServerAuthContext();

  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectOperation(auth, uuid, "manage_project");
  if (denied) return denied;

  let project;
  try {
    project = await projectService.updateProject(auth.companyUuid, uuid, {
      name: data.name,
      description: data.description,
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return { success: false, error: error.message };
    }
    return { success: false, error: "Failed to update project" };
  }
  if (!project) {
    return { success: false, error: "Project not found" };
  }

  // Revalidate
  revalidatePath("/projects");
  revalidatePath(`/projects/${uuid}/dashboard`);

  return { success: true, data: { uuid: project.uuid } };
}

// Delete project action
export async function deleteProject(
  uuid: string
): Promise<ActionSuccess<null> | ActionError> {
  const auth = await getServerAuthContext();

  if (!auth) {
    return { success: false, error: "Unauthorized" };
  }
  const denied = await denyUnlessProjectOperation(auth, uuid, "manage_project");
  if (denied) return denied;

  const deleted = await projectService.deleteProject(auth.companyUuid, uuid);
  if (!deleted) {
    return { success: false, error: "Project not found" };
  }

  // Revalidate projects list
  revalidatePath("/projects");

  return { success: true, data: null };
}
