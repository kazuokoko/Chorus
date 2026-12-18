// src/lib/activity-action-display.ts
// Display metadata (i18n key + color) for Activity action values.
// Metadata hiển thị (i18n key + màu) cho các action value của Activity.
// Unknown/dynamic actions fall back to a neutral "other action" label instead
// of masquerading as `updated`.

export interface ActivityActionDisplay {
  /** Translation key under the `activity` namespace root (e.g. `activity.actionCreated`). */
  i18nKey: string;
  /** Semantic text color class, tuned for light + dark themes. */
  color: string;
}

const POSITIVE = "text-[#5A9E6F] dark:text-[#6FD19A]";
const INFO = "text-[#1976D2] dark:text-[#5AA9F0]";
const DANGER = "text-[#D32F2F] dark:text-[#F08078]";
const PURPLE = "text-[#7B1FA2] dark:text-[#C98FE0]";
const TEAL = "text-[#00796B] dark:text-[#4FD1C0]";
const NEUTRAL = "text-muted-foreground";

export const ACTIVITY_ACTION_FALLBACK: ActivityActionDisplay = {
  i18nKey: "activity.actionOther",
  color: NEUTRAL,
};

export const ACTIVITY_ACTION_DISPLAY: Record<string, ActivityActionDisplay> = {
  created: { i18nKey: "activity.actionCreated", color: POSITIVE },
  updated: { i18nKey: "activity.actionUpdated", color: INFO },
  approved: { i18nKey: "activity.actionApproved", color: POSITIVE },
  rejected: { i18nKey: "activity.actionRejected", color: DANGER },
  claimed: { i18nKey: "activity.actionClaimed", color: PURPLE },
  completed: { i18nKey: "activity.actionCompleted", color: TEAL },
  revoked: { i18nKey: "activity.actionRevoked", color: DANGER },
  deleted: { i18nKey: "activity.actionDeleted", color: DANGER },
  assigned: { i18nKey: "activity.actionAssigned", color: INFO },
  started: { i18nKey: "activity.actionStarted", color: POSITIVE },
  submitted: { i18nKey: "activity.actionSubmitted", color: INFO },
  verified: { i18nKey: "activity.actionVerified", color: TEAL },
  released: { i18nKey: "activity.actionReleased", color: DANGER },
  reopened: { i18nKey: "activity.actionReopened", color: INFO },
  mentioned: { i18nKey: "activity.actionMentioned", color: INFO },
  edited: { i18nKey: "activity.actionEdited", color: INFO },
  moved: { i18nKey: "activity.actionMoved", color: INFO },
  reparented: { i18nKey: "activity.actionReparented", color: INFO },
  status_changed: { i18nKey: "activity.actionStatusChanged", color: INFO },

  task_created: { i18nKey: "activity.actionCreated", color: POSITIVE },
  task_updated: { i18nKey: "activity.actionUpdated", color: INFO },
  task_assigned: { i18nKey: "activity.actionAssigned", color: INFO },
  task_claimed: { i18nKey: "activity.actionClaimed", color: PURPLE },
  task_started: { i18nKey: "activity.actionStarted", color: POSITIVE },
  task_submitted: { i18nKey: "activity.actionSubmitted", color: INFO },
  task_submitted_for_verify: { i18nKey: "activity.actionSubmitted", color: INFO },
  task_completed: { i18nKey: "activity.actionCompleted", color: TEAL },
  task_verified: { i18nKey: "activity.actionVerified", color: TEAL },
  task_released: { i18nKey: "activity.actionReleased", color: DANGER },
  task_reopened: { i18nKey: "activity.actionReopened", color: INFO },
  task_status_changed: { i18nKey: "activity.actionStatusChanged", color: INFO },
  task_draft_added: { i18nKey: "activity.actionAdded", color: POSITIVE },
  task_draft_updated: { i18nKey: "activity.actionUpdated", color: INFO },
  task_draft_removed: { i18nKey: "activity.actionRemoved", color: DANGER },

  idea_created: { i18nKey: "activity.actionCreated", color: POSITIVE },
  idea_claimed: { i18nKey: "activity.actionClaimed", color: PURPLE },
  idea_released: { i18nKey: "activity.actionReleased", color: DANGER },
  idea_status_changed: { i18nKey: "activity.actionStatusChanged", color: INFO },
  idea_edited: { i18nKey: "activity.actionEdited", color: INFO },
  idea_reparented: { i18nKey: "activity.actionReparented", color: INFO },

  proposal_created: { i18nKey: "activity.actionCreated", color: POSITIVE },
  proposal_updated: { i18nKey: "activity.actionUpdated", color: INFO },
  proposal_submitted: { i18nKey: "activity.actionSubmitted", color: INFO },
  proposal_approved: { i18nKey: "activity.actionApproved", color: POSITIVE },
  proposal_rejected: { i18nKey: "activity.actionRejected", color: DANGER },
  proposal_rejected_to_draft: { i18nKey: "activity.actionRejected", color: DANGER },
  proposal_revoked: { i18nKey: "activity.actionRevoked", color: DANGER },

  document_created: { i18nKey: "activity.actionCreated", color: POSITIVE },
  document_updated: { i18nKey: "activity.actionUpdated", color: INFO },
  document_draft_added: { i18nKey: "activity.actionAdded", color: POSITIVE },
  document_draft_updated: { i18nKey: "activity.actionUpdated", color: INFO },
  document_draft_removed: { i18nKey: "activity.actionRemoved", color: DANGER },

  elaboration_started: { i18nKey: "activity.actionStarted", color: POSITIVE },
  elaboration_answered: { i18nKey: "activity.actionAnswered", color: INFO },
  elaboration_resolved: { i18nKey: "activity.actionResolved", color: TEAL },
  elaboration_skipped: { i18nKey: "activity.actionSkipped", color: NEUTRAL },
  elaboration_verified: { i18nKey: "activity.actionVerified", color: TEAL },
  elaboration_requested: { i18nKey: "activity.actionRequested", color: INFO },
  elaboration_followup: { i18nKey: "activity.actionRequested", color: INFO },

  document_workflow_survey_requested: {
    i18nKey: "notifications.types.document_workflow_survey_requested",
    color: INFO,
  },
  document_workflow_survey_submitted: {
    i18nKey: "notifications.types.document_workflow_survey_submitted",
    color: INFO,
  },
  document_workflow_survey_approved: {
    i18nKey: "notifications.types.document_workflow_survey_approved",
    color: POSITIVE,
  },
  document_workflow_changes_requested: {
    i18nKey: "notifications.types.document_workflow_changes_requested",
    color: INFO,
  },
  document_workflow_proposal_submitted: {
    i18nKey: "notifications.types.document_workflow_proposal_submitted",
    color: INFO,
  },
  document_workflow_proposal_rejected: {
    i18nKey: "notifications.types.document_workflow_proposal_rejected",
    color: DANGER,
  },
  document_workflow_proposal_revoked: {
    i18nKey: "notifications.types.document_workflow_proposal_revoked",
    color: DANGER,
  },
  document_workflow_proposal_closed: {
    i18nKey: "notifications.types.document_workflow_proposal_closed",
    color: INFO,
  },
  document_workflow_implementation_started: {
    i18nKey: "notifications.types.document_workflow_implementation_started",
    color: POSITIVE,
  },
  document_workflow_elaboration_requested: {
    i18nKey: "notifications.types.document_workflow_elaboration_requested",
    color: INFO,
  },
  document_workflow_elaboration_answered: {
    i18nKey: "notifications.types.document_workflow_elaboration_answered",
    color: INFO,
  },
  document_workflow_cancelled: {
    i18nKey: "notifications.types.document_workflow_cancelled",
    color: DANGER,
  },
  document_workflow_done: {
    i18nKey: "notifications.types.document_workflow_done",
    color: TEAL,
  },

  comment_added: { i18nKey: "activity.actionCommented", color: INFO },
  review_requested: { i18nKey: "activity.actionRequested", color: INFO },
  report_created: { i18nKey: "activity.actionCreated", color: POSITIVE },
  reference_added: { i18nKey: "activity.actionAdded", color: POSITIVE },
  reference_removed: { i18nKey: "activity.actionRemoved", color: DANGER },

  project_member_added: { i18nKey: "activity.actionAdded", color: POSITIVE },
  project_member_removed: { i18nKey: "activity.actionRemoved", color: DANGER },
  project_member_role_changed: { i18nKey: "activity.actionUpdated", color: INFO },
  project_visibility_changed: { i18nKey: "activity.actionUpdated", color: INFO },
  project_group_changed: { i18nKey: "activity.actionMoved", color: INFO },
  project_agent_team_assigned: {
    i18nKey: "groupDashboard.activity.project_agent_team_assigned",
    color: INFO,
  },
  project_agent_team_unassigned: {
    i18nKey: "groupDashboard.activity.project_agent_team_unassigned",
    color: DANGER,
  },

  start_development: { i18nKey: "activity.actionStarted", color: POSITIVE },
  execution_started: { i18nKey: "activity.actionStarted", color: POSITIVE },
  force_status_change: { i18nKey: "activity.actionStatusChanged", color: INFO },
  yolo_requested: { i18nKey: "activity.actionRequested", color: INFO },
  research_requested: { i18nKey: "activity.actionRequested", color: INFO },
  product_delegated: { i18nKey: "activity.actionAssigned", color: INFO },
};

/**
 * Resolve an Activity action string to its translation key + color.
 * Tra action string thành i18n key + màu tương ứng.
 *
 * @param action Raw `activity.action` value from DB. / Giá trị action gốc từ DB.
 * @returns Known display metadata or the neutral `activity.actionOther` fallback.
 *          Metadata hiển thị đã biết hoặc fallback trung lập `activity.actionOther`.
 */
export function getActivityActionDisplay(action: string): ActivityActionDisplay {
  return ACTIVITY_ACTION_DISPLAY[action] ?? ACTIVITY_ACTION_FALLBACK;
}
