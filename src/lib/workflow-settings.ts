// Shared project workflow-settings invariant (tech design §D2).
// Kept dependency-light so every project-settings write path (updateProject,
// project-agent-cwd updates and setVisibility) enforces the same rule.

import { ApiError } from "@/lib/api-handler";

export const WORKFLOW_TYPES = ["idea_first", "document_first"] as const;
export type WorkflowType = (typeof WORKFLOW_TYPES)[number];

/**
 * Enforce the project workflow-settings invariant (tech design §D2):
 * - a project may never be `documentFirstEnabled=false` with
 *   `defaultWorkflowType=document_first`;
 * - disabling the capability atomically resets defaultWorkflowType to idea_first
 *   in the same transaction unless the caller explicitly asked for document_first
 *   (which is rejected while disabled);
 * - setting defaultWorkflowType=document_first while the capability is disabled
 *   is rejected clearly.
 */
export function resolveWorkflowSettingsUpdate(
  current: { documentFirstEnabled: boolean; defaultWorkflowType: string },
  update: { documentFirstEnabled?: boolean; defaultWorkflowType?: string },
): { documentFirstEnabled?: boolean; defaultWorkflowType?: string } {
  let nextEnabled = update.documentFirstEnabled ?? current.documentFirstEnabled;
  let nextDefault = update.defaultWorkflowType ?? current.defaultWorkflowType;

  if (update.defaultWorkflowType !== undefined) {
    if (!(WORKFLOW_TYPES as readonly string[]).includes(update.defaultWorkflowType)) {
      throw new ApiError(
        "VALIDATION_ERROR",
        `Invalid defaultWorkflowType '${update.defaultWorkflowType}'; expected idea_first or document_first`,
        400,
      );
    }
  }

  if (update.documentFirstEnabled === false) {
    nextEnabled = false;
    if (update.defaultWorkflowType === "document_first") {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Cannot set defaultWorkflowType=document_first while documentFirstEnabled is false",
        400,
      );
    }
    // Disabling the capability always resets default to idea_first atomically.
    nextDefault = "idea_first";
  } else if (!nextEnabled && nextDefault === "document_first") {
    if (update.defaultWorkflowType === "document_first") {
      throw new ApiError(
        "VALIDATION_ERROR",
        "Cannot set defaultWorkflowType=document_first while documentFirstEnabled is false",
        400,
      );
    }
    // Invariant repair for any pre-existing inconsistent row.
    nextDefault = "idea_first";
  }

  const data: { documentFirstEnabled?: boolean; defaultWorkflowType?: string } = {};
  if (update.documentFirstEnabled !== undefined) data.documentFirstEnabled = nextEnabled;
  if (update.defaultWorkflowType !== undefined || nextDefault !== current.defaultWorkflowType) {
    data.defaultWorkflowType = nextDefault;
  }
  return data;
}
