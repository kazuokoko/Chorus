// src/app/api/settings/workflow-template/shared.ts
// Shared authorization + error mapping helpers for the workspace workflow
// template settings routes (kept out of route files because Next.js restricts
// route module exports to HTTP verbs).

import { ApiError } from "@/lib/api-handler";
import { errors } from "@/lib/api-response";
import { isAgent, isUser } from "@/lib/auth";
import type { AuthContext } from "@/types/auth";
import { TemplateStatusInUseError } from "@/services/workflow-template.service";
import { WorkflowValidationError } from "@/services/workflow.service";

/**
 * Workspace-settings administration rules for company template mutation.
 *
 * v1 workflow configuration is human UI/REST-only by design (Tech Design —
 * no MCP configuration tools, no agent permission bit grants company-template
 * authority). Mutations therefore require:
 *
 * - auth.type === "user" — agents are ALWAYS rejected, even with
 *   project:admin or document:write, because no permission bit represents
 *   company-template authority in v1; and
 * - workspaceAdmin === true — the same workspace-administration concept used
 *   for workspace user administration (local-user.service requireAdmin).
 *   Project editors without workspaceAdmin are denied even though they may
 *   edit project-level workflow overrides.
 */
export function requireTemplateMutationActor(auth: AuthContext | null) {
  if (!auth) return { auth: null, denied: errors.unauthorized() };
  if (isAgent(auth)) {
    return {
      auth: null,
      denied: errors.forbidden(
        "Workflow template configuration is human-only; agents cannot mutate the company template",
      ),
    };
  }
  if (!isUser(auth)) {
    return {
      auth: null,
      denied: errors.forbidden("Only workspace administrators can manage the workflow template"),
    };
  }
  if (auth.workspaceAdmin !== true) {
    return {
      auth: null,
      denied: errors.forbidden("Workspace administrator access required to manage the workflow template"),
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
