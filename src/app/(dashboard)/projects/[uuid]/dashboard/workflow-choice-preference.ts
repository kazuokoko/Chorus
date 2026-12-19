// Workflow-choice preference for the unified "Start A Feature" dialog.
// Lựa chọn workflow cho popup "Bắt đầu một chức năng".
//
// The popup offers two workflows — Idea-first and Document-first. The last
// choice is remembered PER USER (and per company) across all projects in
// localStorage; the first-time default is always Idea-first. We deliberately
// do NOT persist a project-level default (PRD decision D4 =
// remember_last_per_user).
//
// Key format is fixed by the approved proposal:
//   chorus:lastWorkflowChoice:{companyUuid}:{userUuid}

export type WorkflowChoice = "idea_first" | "document_first";

export const DEFAULT_WORKFLOW_CHOICE: WorkflowChoice = "idea_first";

const VALID_CHOICES: readonly WorkflowChoice[] = ["idea_first", "document_first"];

/**
 * Build the localStorage key for a user's last workflow choice.
 * Tạo khóa localStorage lưu lựa chọn workflow gần nhất của người dùng.
 */
export function workflowChoiceStorageKey(
  companyUuid: string,
  userUuid: string,
): string {
  return `chorus:lastWorkflowChoice:${companyUuid}:${userUuid}`;
}

/**
 * Read the remembered workflow choice for a user.
 *
 * Returns null when either identity is missing (server render, unauthenticated
 * shell, tests), when storage is unavailable, or when the stored value is not
 * a valid workflow — callers fall back to DEFAULT_WORKFLOW_CHOICE.
 * Đọc lựa chọn workflow đã lưu; trả về null nếu chưa có/không hợp lệ.
 */
export function readWorkflowChoice(
  companyUuid?: string | null,
  userUuid?: string | null,
): WorkflowChoice | null {
  if (typeof window === "undefined") return null;
  if (!companyUuid || !userUuid) return null;
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(
      workflowChoiceStorageKey(companyUuid, userUuid),
    );
  } catch {
    // localStorage can throw (privacy mode, disabled storage) — degrade to default.
    return null;
  }
  return VALID_CHOICES.includes(raw as WorkflowChoice)
    ? (raw as WorkflowChoice)
    : null;
}

/**
 * Persist the user's workflow choice. Best-effort: no-op on the server or
 * when identity/storage is unavailable.
 * Lưu lựa chọn workflow của người dùng (best-effort, không ném lỗi).
 */
export function storeWorkflowChoice(
  choice: WorkflowChoice,
  companyUuid?: string | null,
  userUuid?: string | null,
): void {
  if (typeof window === "undefined") return;
  if (!companyUuid || !userUuid) return;
  try {
    window.localStorage.setItem(
      workflowChoiceStorageKey(companyUuid, userUuid),
      choice,
    );
  } catch {
    // Best-effort: a failed write just means the choice isn't remembered.
  }
}
