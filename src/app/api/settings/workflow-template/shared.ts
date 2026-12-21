// src/app/api/settings/workflow-template/shared.ts
// Shared authorization + error mapping helpers for the workspace workflow
// template settings routes (kept out of route files because Next.js restricts
// route module exports to HTTP verbs).

import { ApiError } from "@/lib/api-handler";
import { errors } from "@/lib/api-response";
import { hasPermission, isAgent, isUser } from "@/lib/auth";
import type { AuthContext } from "@/types/auth";
import { TemplateStatusInUseError } from "@/services/workflow-template.service";
import { WorkflowValidationError } from "@/services/workflow.service";

/**
 * Workspace-settings administration rules for template mutation: users manage
 * workspace settings directly; agents require the project:admin permission
 * bit, so project editors (project:write) cannot mutate the company template
 * even though they may edit project-level overrides.
 */
export function requireTemplateMutationActor(auth: AuthContext | null) {
  if (!auth) return { auth: null, denied: errors.unauthorized() };
  if (isAgent(auth)) {
    if (!hasPermission(auth, "project:admin")) {
      return { auth: null, denied: errors.forbidden("Missing permission: project:admin") };
    }
  } else if (!isUser(auth)) {
    return {
      auth: null,
      denied: errors.forbidden("Only users or permitted agents can manage the workflow template"),
    };
  }
  return { auth, denied: null };
}

export function mapTemplateServiceError(error: unknown): never {
  if (error instanceof TemplateStatusInUseError) {
    throw new ApiError("STATUS_IN_USE", error.message, 409, {
      statusUuid: error.statusUuid,
      statusKey: error.statusKey,
      usageCount: error.usageCount,
      projectCount: error.projectCount,
    });
  }
  if (error instanceof WorkflowValidationError) {
    throw new ApiError("WORKFLOW_VALIDATION", error.message, 400, { code: error.code });
  }
  throw error;
}
