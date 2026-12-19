// Single source of truth for document-first workflow run statuses.
// Shared by server services and client UI so status badges never drift from the
// service-side active/terminal classification.

export const ACTIVE_RUN_STATUSES = [
  "surveying",
  "clarifying",
  "survey_review",
  "planning",
  "proposal_review",
  "implementing",
  "verifying",
] as const;

export const TERMINAL_RUN_STATUSES = ["done", "cancelled"] as const;

export type DocumentWorkflowRunStatus =
  | (typeof ACTIVE_RUN_STATUSES)[number]
  | (typeof TERMINAL_RUN_STATUSES)[number];

/** True when `status` is a non-terminal (active) run status. */
export function isActiveRunStatus(status: string): boolean {
  return (ACTIVE_RUN_STATUSES as readonly string[]).includes(status);
}

/** True when `status` is a terminal run status. */
export function isTerminalRunStatus(status: string): boolean {
  return (TERMINAL_RUN_STATUSES as readonly string[]).includes(status);
}
