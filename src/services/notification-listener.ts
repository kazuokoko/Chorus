// src/services/notification-listener.ts
// Subscribes to EventBus "activity" events and generates notifications.
// Zero invasion of existing service code — all wiring happens via EventBus.

import { eventBus } from "@/lib/event-bus";
import { prisma } from "@/lib/prisma";
import * as notificationService from "./notification.service";
import type { NotificationCreateParams } from "./notification.service";
import { resolveAssigneeAgentUuid } from "@/lib/uuid-resolver";
import { filterRecipientsByProjectAccess } from "./project-access.service";
import logger from "@/lib/logger";
import { getIdeaTeamOrchestrators } from "./idea-team.service";
import { listConnectionsForAgent } from "./daemon-connection.service";

const nlLogger = logger.child({ module: "notification-listener" });

const MAX_SEEN_WORKFLOW_ENTRY_KEYS = 2000;
const seenWorkflowEntryKeys = new Set<string>();

export function resetWorkflowStatusEntryDedupForTests(): void {
  seenWorkflowEntryKeys.clear();
}

function markWorkflowEntrySeen(entryEventKey: string): boolean {
  if (seenWorkflowEntryKeys.has(entryEventKey)) return false;
  if (seenWorkflowEntryKeys.size >= MAX_SEEN_WORKFLOW_ENTRY_KEYS) {
    const oldest = seenWorkflowEntryKeys.values().next().value;
    if (oldest !== undefined) seenWorkflowEntryKeys.delete(oldest);
  }
  seenWorkflowEntryKeys.add(entryEventKey);
  return true;
}

// Map (action, targetType) → notification type
// The activity action names from MCP tools are bare (e.g., "assigned", "submitted")
// while notification types are prefixed (e.g., "task_assigned").
function resolveNotificationType(action: string, targetType: string): string | null {
  // Document-first workflow run actions are already canonical notification
  // actions (all 13 lifecycle actions; 8 are agent-actionable wakes, the rest
  // are human notification-only / audit).
  if (targetType === "document_workflow_run" && action.startsWith("document_workflow_")) {
    return action;
  }
  const key = `${targetType}:${action}`;
  const mapping: Record<string, string> = {
    "task:assigned": "task_assigned",
    "task:status_changed": "task_status_changed",
    "task:submitted": "task_submitted_for_verify",
    "task:verified": "task_verified",
    "task:reopened": "task_reopened",
    "idea:assigned": "idea_claimed",
    "proposal:approved": "proposal_approved",
    "proposal:rejected_to_draft": "proposal_rejected",
    // comment_added is the same regardless of target type
    "task:comment_added": "comment_added",
    "idea:comment_added": "comment_added",
    "proposal:comment_added": "comment_added",
    "document:comment_added": "comment_added",
    // elaboration events (target type is always "idea")
    "idea:elaboration_started": "elaboration_requested",
    "idea:elaboration_answered": "elaboration_answered",
    // Human verified the elaboration → wake the Feature's assigned daemon agent to
    // write the proposal. Recipient is the agent (resolved in resolveRecipients);
    // deliberately NOT in PREF_FIELD_MAP so the agent wake is never preference-gated.
    "idea:elaboration_verified": "elaboration_verified",
    // Human clicked Start Development → wake the Feature's assigned daemon agent to
    // claim and execute ALL remaining tasks. Same agent-only wake shape as
    // elaboration_verified; deliberately NOT in PREF_FIELD_MAP so the agent wake
    // is never preference-gated.
    "idea:start_development": "start_development",
    // Human clicked Yolo → wake the Feature's assigned daemon agent to drive the
    // WHOLE idea to done via the yolo skill. Same agent-only wake shape as
    // start_development; deliberately NOT in PREF_FIELD_MAP so the agent wake is
    // never preference-gated.
    "idea:yolo_requested": "yolo_requested",
    // elaboration_followup is no longer emitted (the validate/follow-up
    // mechanism was removed); mapping retained for legacy activity rows.
    "idea:elaboration_followup": "elaboration_requested",
    "idea:elaboration_resolved": "elaboration_answered",
    "idea:elaboration_skipped": "elaboration_answered",
    "idea:report_created": "report_created",
    "task:workflow_status_entered": "workflow_status_entered",
  };
  return mapping[key] ?? null;
}

// Preference field name for each notification type
const PREF_FIELD_MAP: Record<string, keyof notificationService.NotificationPreferenceFields> = {
  task_assigned: "taskAssigned",
  task_status_changed: "taskStatusChanged",
  task_submitted_for_verify: "taskVerified",
  task_verified: "taskVerified",
  task_reopened: "taskReopened",
  proposal_submitted: "proposalSubmitted",
  proposal_approved: "proposalApproved",
  proposal_rejected: "proposalRejected",
  idea_claimed: "ideaClaimed",
  comment_added: "commentAdded",
  elaboration_requested: "elaborationRequested",
  elaboration_answered: "elaborationAnswered",
  mentioned: "mentioned",
};

interface ActivityEvent {
  uuid: string;
  companyUuid: string;
  projectUuid: string;
  targetType: string;
  targetUuid: string;
  actorType: string;
  actorUuid: string;
  action: string;
  value?: unknown;
  sessionUuid?: string;
  sessionName?: string;
}

interface Recipient {
  type: string; // "user" | "agent" — agent_instance is always resolved to "agent"
  uuid: string;
}

// ===== Resolution helpers =====

async function resolveEntityTitle(
  targetType: string,
  targetUuid: string
): Promise<string> {
  switch (targetType) {
    case "task": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { title: true },
      });
      return task?.title ?? "Unknown Task";
    }
    case "idea": {
      const idea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: { title: true },
      });
      return idea?.title ?? "Unknown Feature";
    }
    case "proposal": {
      const proposal = await prisma.proposal.findUnique({
        where: { uuid: targetUuid },
        select: { title: true },
      });
      return proposal?.title ?? "Unknown Proposal";
    }
    case "document": {
      const doc = await prisma.document.findUnique({
        where: { uuid: targetUuid },
        select: { title: true },
      });
      return doc?.title ?? "Unknown Document";
    }
    case "document_workflow_run": {
      const run = await prisma.documentWorkflowRun.findUnique({
        where: { uuid: targetUuid },
        select: { documentUuid: true },
      });
      if (run) {
        const doc = await prisma.document.findUnique({
          where: { uuid: run.documentUuid },
          select: { title: true },
        });
        if (doc?.title) return doc.title;
      }
      return "Document Workflow";
    }
    default:
      return "Unknown";
  }
}

async function resolveActorName(
  actorType: string,
  actorUuid: string
): Promise<string> {
  if (actorType === "user") {
    const user = await prisma.user.findUnique({
      where: { uuid: actorUuid },
      select: { name: true, email: true },
    });
    return user?.name || user?.email || "Unknown User";
  }
  if (actorType === "agent") {
    const agent = await prisma.agent.findUnique({
      where: { uuid: actorUuid },
      select: { name: true },
    });
    return agent?.name ?? "Unknown Agent";
  }
  return "Unknown";
}

async function resolveProjectName(companyUuid: string, projectUuid: string): Promise<string> {
  // Company-scoped: never resolve another tenant's project name.
  const project = await prisma.project.findFirst({
    where: { uuid: projectUuid, companyUuid },
    select: { name: true },
  });
  return project?.name ?? "Unknown Project";
}

// Resolve the owner of an agent. If the actor is a user, return the user directly.
// If the actor is an agent, return the agent's human owner (if set).
async function resolveAgentOwner(
  actorType: string,
  actorUuid: string
): Promise<Recipient | null> {
  if (actorType === "user") {
    return { type: "user", uuid: actorUuid };
  }
  if (actorType === "agent") {
    const agent = await prisma.agent.findUnique({
      where: { uuid: actorUuid },
      select: { ownerUuid: true },
    });
    if (agent?.ownerUuid) {
      return { type: "user", uuid: agent.ownerUuid };
    }
  }
  return null;
}

// Resolve an entity's polymorphic assignee into a wake/notification recipient.
// For `agent_instance` the recipient MUST be the owning AGENT, never the instance
// uuid — a daemon wake targets the agent, and the instance's assigneeUuid is an
// AgentInstance.uuid that no agent recipient would ever match. Returns null when
// the assignment is absent or an instance fails to resolve.
async function resolveAssigneeRecipient(
  companyUuid: string,
  assigneeType: string | null,
  assigneeUuid: string | null
): Promise<Recipient | null> {
  if (!assigneeType || !assigneeUuid) return null;
  if (assigneeType === "agent_instance") {
    const agentUuid = await resolveAssigneeAgentUuid(companyUuid, assigneeType, assigneeUuid);
    if (!agentUuid) return null;
    return { type: "agent", uuid: agentUuid };
  }
  return { type: assigneeType, uuid: assigneeUuid };
}

// ===== Recipient resolution per notification type =====

async function resolveRecipients(
  notificationType: string,
  targetType: string,
  targetUuid: string,
  companyUuid: string,
  actorType: string,
  actorUuid: string
): Promise<Recipient[]> {
  switch (notificationType) {
    case "task_assigned": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { assigneeType: true, assigneeUuid: true },
      });
      const recipient = await resolveAssigneeRecipient(companyUuid, task?.assigneeType ?? null, task?.assigneeUuid ?? null);
      return recipient ? [recipient] : [];
    }

    case "task_status_changed": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: {
          assigneeType: true,
          assigneeUuid: true,
          createdByUuid: true,
        },
      });
      if (!task) return [];
      const recipients: Recipient[] = [];
      const assigneeRecipient = await resolveAssigneeRecipient(companyUuid, task.assigneeType, task.assigneeUuid);
      if (assigneeRecipient) {
        recipients.push(assigneeRecipient);
      }
      // Creator could be user or agent; resolve type
      const creatorType = await resolveActorType(task.createdByUuid);
      if (creatorType) {
        recipients.push({ type: creatorType, uuid: task.createdByUuid });
      }
      return recipients;
    }

    case "task_submitted_for_verify": {
      // Notify the actor's owner (human) + task creator
      const recipients: Recipient[] = [];
      const ownerRecipient = await resolveAgentOwner(actorType, actorUuid);
      if (ownerRecipient) {
        recipients.push(ownerRecipient);
      }
      // Also notify task creator
      const submittedTask = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { createdByUuid: true },
      });
      if (submittedTask) {
        const creatorType = await resolveActorType(submittedTask.createdByUuid);
        if (creatorType) {
          recipients.push({ type: creatorType, uuid: submittedTask.createdByUuid });
        }
      }
      return recipients;
    }

    case "task_verified": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { assigneeType: true, assigneeUuid: true },
      });
      const recipient = await resolveAssigneeRecipient(companyUuid, task?.assigneeType ?? null, task?.assigneeUuid ?? null);
      return recipient ? [recipient] : [];
    }

    case "task_reopened": {
      const task = await prisma.task.findUnique({
        where: { uuid: targetUuid },
        select: { assigneeType: true, assigneeUuid: true },
      });
      const recipient = await resolveAssigneeRecipient(companyUuid, task?.assigneeType ?? null, task?.assigneeUuid ?? null);
      return recipient ? [recipient] : [];
    }

    case "proposal_approved":
    case "proposal_rejected": {
      const proposal = await prisma.proposal.findUnique({
        where: { uuid: targetUuid },
        select: { createdByUuid: true, createdByType: true, workflowType: true, documentWorkflowRunUuid: true },
      });
      // Linked document-first proposals have dedicated run-target wakes
      // (document_workflow_implementation_started / _proposal_rejected);
      // suppress the generic proposal wake to avoid duplicate turns.
      if (proposal && proposal.workflowType === "document_first" && proposal.documentWorkflowRunUuid) {
        return [];
      }
      if (proposal) {
        return [{ type: proposal.createdByType, uuid: proposal.createdByUuid }];
      }
      return [];
    }

    case "idea_claimed": {
      const idea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: { createdByUuid: true, assigneeType: true, assigneeUuid: true },
      });
      if (idea) {
        const recipients: Recipient[] = [
          // Notify idea creator
          { type: "user", uuid: idea.createdByUuid },
        ];
        // Also notify the assignee (e.g., agent assigned via UI). An
        // agent_instance assignee resolves to its owning agent.
        const assigneeRecipient = await resolveAssigneeRecipient(companyUuid, idea.assigneeType, idea.assigneeUuid);
        if (assigneeRecipient) {
          recipients.push(assigneeRecipient);
        }
        return recipients;
      }
      return [];
    }

    case "elaboration_requested": {
      // Notify Feature creator (user) + actor's owner (if actor is an agent)
      const reqIdea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: { createdByUuid: true },
      });
      if (!reqIdea) return [];
      const reqRecipients: Recipient[] = [];
      // Feature creator is always a user
      reqRecipients.push({ type: "user", uuid: reqIdea.createdByUuid });
      // Actor's owner (if actor is an agent, notify the human owner)
      const ownerRecipient = await resolveAgentOwner(actorType, actorUuid);
      if (ownerRecipient) {
        reqRecipients.push(ownerRecipient);
      }
      return reqRecipients;
    }

    case "report_created": {
      const reportIdea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: {
          createdByUuid: true,
          assigneeType: true,
          assigneeUuid: true,
        },
      });
      if (!reportIdea) return [];
      const reportRecipients: Recipient[] = [];

      // Creator: resolve type — Feature.createdByUuid can refer to either a user or an agent.
      const creatorType = await resolveActorType(reportIdea.createdByUuid);
      if (creatorType) {
        reportRecipients.push({ type: creatorType, uuid: reportIdea.createdByUuid });
        // If creator is an agent, also notify their human owner (if any).
        if (creatorType === "agent") {
          const creatorOwner = await resolveAgentOwner("agent", reportIdea.createdByUuid);
          if (creatorOwner) reportRecipients.push(creatorOwner);
        }
      }

      // Assignee + (if agent) their owner. An agent_instance assignee resolves to
      // its owning agent, so the wake targets the agent (never the instance uuid)
      // and the owner-notify follows from the resolved agent uuid.
      const assigneeRecipient = await resolveAssigneeRecipient(
        companyUuid,
        reportIdea.assigneeType,
        reportIdea.assigneeUuid
      );
      if (assigneeRecipient) {
        reportRecipients.push(assigneeRecipient);
        if (assigneeRecipient.type === "agent") {
          const assigneeOwner = await resolveAgentOwner("agent", assigneeRecipient.uuid);
          if (assigneeOwner) reportRecipients.push(assigneeOwner);
        }
      }

      return reportRecipients;
      // Dedup + actor-exclusion happen upstream in handleActivity.
    }

    case "elaboration_answered": {
      // Notify Feature assignee (the PM agent)
      const ansIdea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: {
          assigneeType: true,
          assigneeUuid: true,
          createdByUuid: true,
        },
      });
      if (!ansIdea) return [];
      const ansRecipients: Recipient[] = [];
      // For elaboration_answered from "answered" action: notify assignee (PM)
      // For elaboration_resolved/elaboration_skipped: notify idea creator
      // We distinguish based on the original action stored in the event
      // But since resolveRecipients only sees notificationType, and both map to
      // "elaboration_answered", we include both assignee and creator, then
      // the dedup + actor-exclusion in handleActivity will filter correctly.
      const ansAssignee = await resolveAssigneeRecipient(companyUuid, ansIdea.assigneeType, ansIdea.assigneeUuid);
      if (ansAssignee) {
        ansRecipients.push(ansAssignee);
      }
      ansRecipients.push({ type: "user", uuid: ansIdea.createdByUuid });
      return ansRecipients;
    }

    case "elaboration_verified":
    case "start_development":
    case "yolo_requested": {
      // Human stage-advance wakes (Verify Elaborate → write the proposal;
      // Start Development → claim and execute the remaining tasks; Yolo → drive
      // the whole idea to done via the yolo skill): wake ONLY the Feature's
      // assigned daemon agent. These are agent-only wakes: the
      // recipient list deliberately excludes the human creator (and any human),
      // so they never surface in a human's notification bell. If the Feature has
      // no assigned agent (or the assignee is a human), return [] — there is no
      // daemon to wake — which the chokepoint already treats as a no-op (no
      // silent error: the activity is still recorded, there is simply no wake
      // recipient). start_development additionally validated agent liveness at
      // the server action, so an empty result here is a rare race, not a path.
      const verifiedIdea = await prisma.idea.findUnique({
        where: { uuid: targetUuid },
        select: { assigneeType: true, assigneeUuid: true },
      });
      // Resolve the assignee to its agent: an agent_instance idea wakes its owning
      // agent (never the instance uuid). A human assignee resolves to a user
      // recipient — filtered out below so the agent-only wake invariant holds.
      const verifiedRecipient = await resolveAssigneeRecipient(
        companyUuid,
        verifiedIdea?.assigneeType ?? null,
        verifiedIdea?.assigneeUuid ?? null
      );
      if (verifiedRecipient && verifiedRecipient.type === "agent") {
        return [verifiedRecipient];
      }
      return [];
    }

    case "comment_added": {
      // Notify entity assignee + creator, but EXCLUDE the comment author
      const recipients: Recipient[] = [];

      if (targetType === "task") {
        const task = await prisma.task.findUnique({
          where: { uuid: targetUuid },
          select: {
            assigneeType: true,
            assigneeUuid: true,
            createdByUuid: true,
          },
        });
        if (task) {
          const taskAssignee = await resolveAssigneeRecipient(companyUuid, task.assigneeType, task.assigneeUuid);
          if (taskAssignee) {
            recipients.push(taskAssignee);
          }
          const creatorType = await resolveActorType(task.createdByUuid);
          if (creatorType) {
            recipients.push({ type: creatorType, uuid: task.createdByUuid });
          }
        }
      } else if (targetType === "idea") {
        const idea = await prisma.idea.findUnique({
          where: { uuid: targetUuid },
          select: {
            assigneeType: true,
            assigneeUuid: true,
            createdByUuid: true,
          },
        });
        if (idea) {
          const ideaAssignee = await resolveAssigneeRecipient(companyUuid, idea.assigneeType, idea.assigneeUuid);
          if (ideaAssignee) {
            recipients.push(ideaAssignee);
          }
          recipients.push({ type: "user", uuid: idea.createdByUuid });
        }
      } else if (targetType === "proposal") {
        const proposal = await prisma.proposal.findUnique({
          where: { uuid: targetUuid },
          select: { createdByUuid: true, createdByType: true },
        });
        if (proposal) {
          recipients.push({ type: proposal.createdByType, uuid: proposal.createdByUuid });
        }
      } else if (targetType === "document") {
        const doc = await prisma.document.findUnique({
          where: { uuid: targetUuid },
          select: { createdByUuid: true },
        });
        if (doc) {
          const creatorType = await resolveActorType(doc.createdByUuid);
          if (creatorType) {
            recipients.push({ type: creatorType, uuid: doc.createdByUuid });
          }
        }
      }

      // Exclude comment author from recipients
      return recipients.filter((r) => r.uuid !== actorUuid);
    }

    case "document_workflow_survey_requested":
    case "document_workflow_elaboration_answered":
    case "document_workflow_survey_approved":
    case "document_workflow_changes_requested":
    case "document_workflow_proposal_rejected":
    case "document_workflow_proposal_revoked":
    case "document_workflow_proposal_closed":
    case "document_workflow_implementation_started": {
      // Agent-actionable wake: recipient is only the run assignee (owning agent
      // for agent_instance; never the raw instance uuid).
      const run = await prisma.documentWorkflowRun.findUnique({
        where: { uuid: targetUuid },
        select: { assigneeType: true, assigneeUuid: true },
      });
      if (!run) return [];
      const recipient = await resolveAssigneeRecipient(companyUuid, run.assigneeType, run.assigneeUuid);
      return recipient && recipient.type === "agent" ? [recipient] : [];
    }

    case "document_workflow_elaboration_requested":
    case "document_workflow_survey_submitted":
    case "document_workflow_proposal_submitted": {
      // Human notification-only: run creator if user, fallback project creator/editors.
      const run = await prisma.documentWorkflowRun.findUnique({
        where: { uuid: targetUuid },
        select: { createdByType: true, createdByUuid: true, projectUuid: true },
      });
      if (!run) return [];
      const humans: Recipient[] = [];
      if (run.createdByType === "user" && run.createdByUuid) {
        humans.push({ type: "user", uuid: run.createdByUuid });
      }
      if (humans.length === 0) {
        const project = await prisma.project.findUnique({
          where: { uuid: run.projectUuid },
          select: { createdByUuid: true },
        });
        if (project?.createdByUuid) humans.push({ type: "user", uuid: project.createdByUuid });
        const members = await prisma.projectMember.findMany({
          where: { projectUuid: run.projectUuid, companyUuid, role: { in: ["editor", "admin"] } },
          select: { userUuid: true },
        });
        for (const m of members) humans.push({ type: "user", uuid: m.userUuid });
      }
      return humans;
    }

    case "document_workflow_cancelled":
    case "document_workflow_done": {
      // Audit/notify creator + assignee; never wakes implementation resume.
      const run = await prisma.documentWorkflowRun.findUnique({
        where: { uuid: targetUuid },
        select: { createdByType: true, createdByUuid: true, assigneeType: true, assigneeUuid: true },
      });
      if (!run) return [];
      const recipients: Recipient[] = [];
      if (run.createdByType === "user" && run.createdByUuid) {
        recipients.push({ type: "user", uuid: run.createdByUuid });
      } else if (run.createdByUuid) {
        const creatorType = await resolveActorType(run.createdByUuid);
        if (creatorType) recipients.push({ type: creatorType, uuid: run.createdByUuid });
      }
      const assignee = await resolveAssigneeRecipient(companyUuid, run.assigneeType, run.assigneeUuid);
      if (assignee) recipients.push(assignee);
      return recipients;
    }

    default:
      return [];
  }
}

// Helper to determine if a UUID belongs to a user or agent
async function resolveActorType(uuid: string): Promise<string | null> {
  const user = await prisma.user.findUnique({
    where: { uuid },
    select: { uuid: true },
  });
  if (user) return "user";

  const agent = await prisma.agent.findUnique({
    where: { uuid },
    select: { uuid: true },
  });
  if (agent) return "agent";

  return null;
}

// Build a human-readable message for the notification
function buildMessage(
  notificationType: string,
  actorName: string,
  entityTitle: string,
  value?: unknown
): string {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  switch (notificationType) {
    case "task_assigned":
      return `${actorName} assigned you to task "${entityTitle}"`;
    case "task_status_changed":
      return `${actorName} changed the status of task "${entityTitle}"`;
    case "task_submitted_for_verify":
      return `${actorName} submitted task "${entityTitle}" for verification`;
    case "task_verified":
      return `Task "${entityTitle}" has been verified`;
    case "task_reopened":
      return `Task "${entityTitle}" has been reopened`;
    case "proposal_submitted":
      return `${actorName} submitted proposal "${entityTitle}" for review`;
    case "proposal_approved": {
      const approveNote = typeof v.reviewNote === "string" ? v.reviewNote.trim() : "";
      return approveNote
        ? `Proposal "${entityTitle}" has been approved. Note: ${approveNote}`
        : `Proposal "${entityTitle}" has been approved`;
    }
    case "proposal_rejected": {
      const note = typeof v.reviewNote === "string" ? v.reviewNote.trim() : "";
      return note
        ? `Proposal "${entityTitle}" has been rejected. Reason: ${note}`
        : `Proposal "${entityTitle}" has been rejected`;
    }
    case "idea_claimed":
      return `${actorName} claimed idea "${entityTitle}"`;
    case "comment_added":
      return `${actorName} commented on "${entityTitle}"`;
    case "elaboration_requested":
      return `${actorName} requested elaboration on idea "${entityTitle}"`;
    case "elaboration_answered":
      return `${actorName} answered elaboration questions for idea "${entityTitle}"`;
    case "elaboration_verified":
      return `${actorName} verified elaboration for idea "${entityTitle}" — write the proposal`;
    case "start_development":
      return `${actorName} started development for idea "${entityTitle}" — claim and execute the remaining tasks`;
    case "yolo_requested":
      return `${actorName} requested a Yolo run for idea "${entityTitle}" — drive it to done via the yolo skill`;
    case "report_created":
      return `${actorName} generated a new report on idea "${entityTitle}"`;
    case "document_workflow_survey_requested":
      return `${actorName} started document workflow survey on "${entityTitle}"`;
    case "document_workflow_elaboration_requested":
      return `${actorName} opened a conflict elaboration round for document workflow "${entityTitle}"`;
    case "document_workflow_elaboration_answered":
      return `${actorName} answered conflict elaboration for document workflow "${entityTitle}" — resume survey`;
    case "document_workflow_survey_submitted":
      return `${actorName} submitted the survey for document workflow "${entityTitle}" — review it`;
    case "document_workflow_survey_approved":
      return `${actorName} approved the survey for document workflow "${entityTitle}" — write the implementation proposal`;
    case "document_workflow_changes_requested":
      return `${actorName} requested survey changes for document workflow "${entityTitle}"${typeof v.note === "string" && v.note.trim() ? `. Note: ${v.note.trim()}` : ""}`;
    case "document_workflow_proposal_submitted":
      return `${actorName} submitted a proposal for document workflow "${entityTitle}"`;
    case "document_workflow_proposal_rejected":
      return `${actorName} rejected the linked proposal for document workflow "${entityTitle}" — revise the plan`;
    case "document_workflow_proposal_revoked":
      return `${actorName} revoked the approved proposal for document workflow "${entityTitle}" — revise the plan`;
    case "document_workflow_proposal_closed":
      return `${actorName} closed the linked proposal for document workflow "${entityTitle}" — create a replacement plan`;
    case "document_workflow_implementation_started":
      return `${actorName} approved the proposal for document workflow "${entityTitle}" — orchestrate implementation`;
    case "document_workflow_cancelled":
      return `${actorName} cancelled document workflow "${entityTitle}"`;
    case "document_workflow_done":
      return `Document workflow "${entityTitle}" is done`;
    case "workflow_status_entered":
      return buildWorkflowStatusEnteredMessage(entityTitle, v, "primary");
    default:
      return `${actorName} performed an action on "${entityTitle}"`;
  }
}

interface WorkflowBindingPayload {
  uuid?: string | null;
  enabled?: boolean;
  primaryAgentUuid?: string | null;
  primaryAgentInstanceUuid?: string | null;
  backupAgentUuid?: string | null;
  backupAgentInstanceUuid?: string | null;
  instructions?: string | null;
}

interface ResolvedWorkflowTarget {
  role: "primary" | "backup";
  agentUuid: string;
  pinned: boolean;
  pinnedHost: string | null;
  pinnedCwd: string | null;
}

function buildWorkflowStatusEnteredMessage(
  entityTitle: string,
  v: Record<string, unknown>,
  role: "primary" | "backup",
): string {
  const toLabel =
    typeof v.toWorkflowStatusLabel === "string" && v.toWorkflowStatusLabel
      ? v.toWorkflowStatusLabel
      : typeof v.toWorkflowStatusKey === "string" && v.toWorkflowStatusKey
        ? v.toWorkflowStatusKey
        : "workflow status";
  const toKey = typeof v.toWorkflowStatusKey === "string" ? v.toWorkflowStatusKey : "";
  const toUuid = typeof v.toWorkflowStatusUuid === "string" ? v.toWorkflowStatusUuid : "";
  const fromLabel =
    typeof v.fromWorkflowStatusLabel === "string" && v.fromWorkflowStatusLabel
      ? v.fromWorkflowStatusLabel
      : typeof v.fromWorkflowStatusKey === "string" && v.fromWorkflowStatusKey
        ? v.fromWorkflowStatusKey
        : "previous status";
  const fromKey = typeof v.fromWorkflowStatusKey === "string" ? v.fromWorkflowStatusKey : "";
  const transitionLabel =
    typeof v.transitionLabel === "string" && v.transitionLabel
      ? v.transitionLabel
      : typeof v.transitionKey === "string" && v.transitionKey
        ? v.transitionKey
        : "transition";
  const transitionKey = typeof v.transitionKey === "string" ? v.transitionKey : "";
  const instructions =
    typeof v.instructions === "string" && v.instructions.trim()
      ? v.instructions.trim()
      : "(none)";
  const budgetCount = typeof v.automationBudgetCount === "number" ? v.automationBudgetCount : 0;
  const budgetMax = typeof v.automationMaxConsecutive === "number" ? v.automationMaxConsecutive : 8;
  const paused = v.automationPaused === true;
  const outgoing = Array.isArray(v.outgoingTransitions)
    ? (v.outgoingTransitions as Array<Record<string, unknown>>)
        .map((t) => {
          const tKey = typeof t.key === "string" ? t.key : "";
          const destLabel =
            typeof t.toStatusLabel === "string" && t.toStatusLabel
              ? t.toStatusLabel
              : typeof t.toStatusKey === "string"
                ? t.toStatusKey
                : String(t.toStatusUuid ?? "");
          const destUuid = typeof t.toStatusUuid === "string" ? t.toStatusUuid : "";
          const policy = typeof t.automationPolicy === "string" ? t.automationPolicy : "inherit";
          return `${tKey || destLabel} -> ${destLabel} (targetStatusUuid: ${destUuid}, policy: ${policy})`;
        })
        .join("; ")
    : "";

  return [
    `Task "${entityTitle}" entered workflow status "${toLabel}"${toKey ? ` (${toKey}` : ""}${toUuid ? `, statusUuid: ${toUuid}` : ""}${toKey ? ")" : ""} from "${fromLabel}"${fromKey ? ` (${fromKey})` : ""} via "${transitionLabel}"${transitionKey ? ` (${transitionKey})` : ""}.`,
    `Recipient role: ${role}.`,
    `Automation budget: ${budgetCount}/${budgetMax}${paused ? " (PAUSED)" : ""}.`,
    `Column instructions: ${instructions}`,
    `Allowed outgoing transitions: ${outgoing || "(none)"}`,
  ].join("\n");
}

async function resolveBindingTarget(
  companyUuid: string,
  role: "primary" | "backup",
  agentUuid: string | null | undefined,
  instanceUuid: string | null | undefined,
): Promise<ResolvedWorkflowTarget | null> {
  if (instanceUuid) {
    const instance = await prisma.agentInstance?.findFirst?.({
      where: { companyUuid, uuid: instanceUuid },
      select: { agentUuid: true, host: true, cwd: true },
    });
    if (!instance?.agentUuid) return null;
    return {
      role,
      agentUuid: instance.agentUuid,
      pinned: true,
      pinnedHost: instance.host ?? "",
      pinnedCwd: instance.cwd ?? null,
    };
  }
  if (agentUuid) {
    return {
      role,
      agentUuid,
      pinned: false,
      pinnedHost: null,
      pinnedCwd: null,
    };
  }
  return null;
}

async function isWorkflowTargetOnline(
  companyUuid: string,
  target: ResolvedWorkflowTarget,
): Promise<boolean> {
  const connections = await listConnectionsForAgent(companyUuid, target.agentUuid);
  if (target.pinned) {
    return connections.some(
      (c) =>
        c.host === (target.pinnedHost ?? "") &&
        c.cwd === (target.pinnedCwd ?? null) &&
        c.effectiveStatus === "online",
    );
  }
  return connections.some((c) => c.effectiveStatus === "online");
}

async function handleWorkflowStatusEnteredActivity(event: ActivityEvent): Promise<void> {
  if (!event.value || typeof event.value !== "object") {
    nlLogger.warn({ eventUuid: event.uuid }, "Ignoring workflow_status_entered with invalid payload");
    return;
  }
  const value = event.value as Record<string, unknown>;
  const toStatusUuid = typeof value.toWorkflowStatusUuid === "string" ? value.toWorkflowStatusUuid : "";
  const entryEventKey = typeof value.entryEventKey === "string" ? value.entryEventKey : "";
  if (!toStatusUuid || !entryEventKey) {
    nlLogger.warn({ eventUuid: event.uuid }, "Ignoring workflow_status_entered missing status/entryEventKey");
    return;
  }

  if (value.automationPaused === true || value.stalledOutcome === "automation_paused") {
    return;
  }

  if (!markWorkflowEntrySeen(entryEventKey)) {
    return;
  }

  try {
    let binding: WorkflowBindingPayload | null =
      value.binding && typeof value.binding === "object"
        ? (value.binding as WorkflowBindingPayload)
        : null;
    if (!binding) {
      binding =
        (await prisma.workflowStatusAgentBinding?.findFirst?.({
          where: {
            companyUuid: event.companyUuid,
            projectUuid: event.projectUuid,
            statusUuid: toStatusUuid,
          },
        })) ?? null;
    }
    if (!binding || binding.enabled === false) return;

    const [primary, backup] = await Promise.all([
      resolveBindingTarget(
        event.companyUuid,
        "primary",
        binding.primaryAgentUuid,
        binding.primaryAgentInstanceUuid,
      ),
      resolveBindingTarget(
        event.companyUuid,
        "backup",
        binding.backupAgentUuid,
        binding.backupAgentInstanceUuid,
      ),
    ]);

    const rawTargets = [primary, backup].filter((t): t is ResolvedWorkflowTarget => t !== null);
    if (rawTargets.length === 0) return;

    const accessible = await filterRecipientsByProjectAccess(
      event.companyUuid,
      event.projectUuid,
      rawTargets.map((t) => ({ type: "agent", uuid: t.agentUuid })),
    );
    const allowedAgentUuids = new Set(accessible.map((r) => r.uuid));
    // FR-7: entering an agent-bound status intentionally re-triggers the
    // bound agent — including the very agent that performed the transition.
    // Self-exclusion here would silently drop wakes (e.g. an agent moving its
    // own task into a bound column and never being notified). Loop risk is
    // bounded by the FR-13 automation circuit, which BOTH lanes now share:
    // transition-lane entries with actorKind 'workflow_agent' and agent-driven
    // legacy projection entries (actorType 'agent') entering an agent-bound
    // column consume the same per-task budget (moves into unbound columns
    // never trigger automation and never count), so once the budget is
    // reached the projection lane records automationPaused and this
    // handler's early return above
    // suppresses further wakes until an explicit human/editor recovery.
    const eligible = rawTargets.filter((t) => allowedAgentUuids.has(t.agentUuid));

    const eligiblePrimary = eligible.find((t) => t.role === "primary") ?? null;
    const eligibleBackup = eligible.find((t) => t.role === "backup") ?? null;
    const selectedTargets: ResolvedWorkflowTarget[] = [];

    if (eligiblePrimary) {
      selectedTargets.push(eligiblePrimary);
      const primaryOnline = await isWorkflowTargetOnline(event.companyUuid, eligiblePrimary);
      if (!primaryOnline && eligibleBackup) {
        const sameExactTarget =
          eligibleBackup.agentUuid === eligiblePrimary.agentUuid &&
          eligibleBackup.pinned === eligiblePrimary.pinned &&
          eligibleBackup.pinnedHost === eligiblePrimary.pinnedHost &&
          eligibleBackup.pinnedCwd === eligiblePrimary.pinnedCwd;
        if (!sameExactTarget) {
          selectedTargets.push(eligibleBackup);
        }
      }
    } else if (eligibleBackup) {
      selectedTargets.push(eligibleBackup);
    }

    if (selectedTargets.length === 0) return;

    const [entityTitle, actorName, projectName] = await Promise.all([
      resolveEntityTitle(event.targetType, event.targetUuid),
      resolveActorName(event.actorType, event.actorUuid),
      resolveProjectName(event.companyUuid, event.projectUuid),
    ]);

    const valueWithInstructions =
      typeof value.instructions === "string"
        ? value
        : { ...value, instructions: binding.instructions ?? null };

    const notifications: NotificationCreateParams[] = selectedTargets.map((target) => ({
      companyUuid: event.companyUuid,
      projectUuid: event.projectUuid,
      recipientType: "agent",
      recipientUuid: target.agentUuid,
      entityType: event.targetType,
      entityUuid: event.targetUuid,
      entityTitle,
      projectName,
      action: "workflow_status_entered",
      message: buildWorkflowStatusEnteredMessage(entityTitle, valueWithInstructions, target.role),
      actorType: event.actorType,
      actorUuid: event.actorUuid,
      actorName,
      workflowPinned: target.pinned,
      pinnedHost: target.pinnedHost,
      pinnedCwd: target.pinnedCwd,
    }));

    await notificationService.createBatch(notifications);
  } catch (error) {
    nlLogger.error({ err: error, eventUuid: event.uuid }, "Failed to process workflow_status_entered activity");
  }
}

// ===== Feature Team lifecycle handoff =====

const TEAM_HANDOFF_LABELS: Record<string, string> = {
  "proposal:submitted": "a proposal was submitted for review",
  "proposal:approved": "a proposal was approved; assign development",
  "task:submitted": "a task was submitted for verification",
  "last_task_submitted": "also start the whole-Feature code review via chorus_recommend_team_agent({ideaUuid, role:'review'}) without a taskUuid or proposalUuid target",
};

async function ideaSourceProposalUuids(companyUuid: string, ideaUuid: string): Promise<string[]> {
  const proposals = await prisma.proposal.findMany({
    where: { companyUuid, inputType: "idea", inputUuids: { array_contains: [ideaUuid] } },
    select: { uuid: true },
  });
  const uuids = new Set(proposals.map((proposal) => proposal.uuid));
  let pending = [...uuids];
  // Document-input proposals inherit their source Features, including review fix tasks.
  while (pending.length) {
    const documents = await prisma.document.findMany({
      where: { companyUuid, proposalUuid: { in: pending } }, select: { uuid: true },
    });
    if (!documents.length) break;
    const descendants = await prisma.proposal.findMany({
      where: { companyUuid, inputType: "document", OR: documents.map((document) => ({ inputUuids: { array_contains: [document.uuid] } })) },
      select: { uuid: true },
    });
    pending = descendants.filter((proposal) => !uuids.has(proposal.uuid)).map((proposal) => proposal.uuid);
    for (const uuid of pending) uuids.add(uuid);
  }
  return [...uuids];
}

/**
 * Wake the orchestrator (current assignee) of every Team-managed Feature behind this
 * event. Delivered as a `mentioned` notification so every daemon client (CLI,
 * OpenClaw, Hermes) wakes with its existing mention handling — no new client action.
 * Stale recipients are harmless: every gated action re-checks the current assignee.
 */
export async function notifyIdeaTeamHandoff(event: ActivityEvent): Promise<void> {
  const key = `${event.targetType}:${event.action}`;
  const value = (typeof event.value === "object" && event.value !== null ? event.value : {}) as Record<string, unknown>;
  const label = TEAM_HANDOFF_LABELS[key]
    ?? (key === "task:status_changed" && (value.status === "to_verify" || value.to === "to_verify") ? TEAM_HANDOFF_LABELS["task:submitted"] : null);
  if (!label) return;
  try {
    // Linked document-first proposals have their own run-scoped wake
    // (document_workflow_implementation_started / _proposal_submitted); skip
    // the Team handoff so approval never emits a second competing wake.
    if (
      event.targetType === "proposal" &&
      (event.action === "approved" || event.action === "submitted")
    ) {
      const proposal = await prisma.proposal.findUnique({
        where: { uuid: event.targetUuid },
        select: { workflowType: true, documentWorkflowRunUuid: true },
      });
      if (proposal?.workflowType === "document_first" && proposal.documentWorkflowRunUuid) {
        return;
      }
    }
    const orchestrators = (await getIdeaTeamOrchestrators(event.companyUuid, event.targetType, event.targetUuid))
      .filter((entry) => !(event.actorType === "agent" && entry.agentUuid === event.actorUuid));
    const agentUuids = [...new Set(orchestrators.map((entry) => entry.agentUuid))];
    if (!agentUuids.length) return;
    const [entityTitle, actorName, projectName] = await Promise.all([
      resolveEntityTitle(event.targetType, event.targetUuid),
      resolveActorName(event.actorType, event.actorUuid),
      resolveProjectName(event.companyUuid, event.projectUuid),
    ]);
    const recipients = await filterRecipientsByProjectAccess(event.companyUuid, event.projectUuid, agentUuids.map((uuid) => ({ type: "agent", uuid })));
    if (!recipients.length) return;
    let reviewGuidance = "";
    if (key === "proposal:submitted") {
      reviewGuidance = ` Route the proposal review via chorus_recommend_team_agent({ideaUuid, role:'review', proposalUuid:'${event.targetUuid}'}). ` +
        `A human approves; only under human-requested YOLO for this Feature may you approve after a current-round PASS or PASS WITH NOTES VERDICT.`;
    } else if (event.targetType === "task") {
      reviewGuidance = ` Route the task review via chorus_recommend_team_agent({ideaUuid, role:'review', taskUuid:'${event.targetUuid}'}); ` +
        `verify only after a current-round PASS or PASS WITH NOTES VERDICT.`;
    }
    const lastTaskIdeas = event.targetType === "task" ? (await Promise.all(orchestrators.map(async (entry) => {
      const proposalUuids = await ideaSourceProposalUuids(event.companyUuid, entry.ideaUuid);
      const remaining = await prisma.task.count({
        // Proposal tasks ∪ Quick Tasks linked directly to the Feature (task.ideaUuid).
        where: {
          companyUuid: event.companyUuid, uuid: { not: event.targetUuid }, status: { notIn: ["to_verify", "done", "closed"] },
          OR: [{ proposalUuid: { in: proposalUuids } }, { ideaUuid: entry.ideaUuid }],
        },
      });
      return remaining === 0 ? entry.ideaUuid : null;
    }))).filter((uuid) => uuid !== null) : [];
    await notificationService.createBatch(recipients.map((recipient) => {
      const ideas = orchestrators.filter((entry) => entry.agentUuid === recipient.uuid).map((entry) => entry.ideaUuid);
      const lastIdeas = lastTaskIdeas.filter((ideaUuid) => ideas.includes(ideaUuid));
      return {
        companyUuid: event.companyUuid, projectUuid: event.projectUuid,
        recipientType: recipient.type, recipientUuid: recipient.uuid,
        entityType: event.targetType, entityUuid: event.targetUuid, entityTitle, projectName,
        action: "mentioned",
        sessionAnchorHint: "idea",
        message: `Feature Team handoff — ${label} by ${actorName}. You are the assignee of Team-managed Feature(s) ${ideas.join(", ")}: ` +
          `call chorus_get_idea_team_context and route the next step to the Team (product delegation, or development via chorus_recommend_team_agent + task assignment). Approval follows the normal workflow (a human, unless a human requested YOLO).` +
          reviewGuidance + (lastIdeas.length ? ` For Feature(s) ${lastIdeas.join(", ")}, ${TEAM_HANDOFF_LABELS.last_task_submitted}; run it in parallel with task reviews. Its PASS gates the completion report and PR, not individual task verification.` : ""),
        actorType: event.actorType, actorUuid: event.actorUuid, actorName,
      };
    }));
  } catch (error) {
    nlLogger.error({ err: error }, "Failed to process Feature Team handoff");
  }
}

// ===== Main listener =====

export async function handleActivity(event: ActivityEvent): Promise<void> {
  await notifyIdeaTeamHandoff(event);
  const notificationType = resolveNotificationType(event.action, event.targetType);
  if (!notificationType) return; // Not a notifiable action
  if (notificationType === "workflow_status_entered") {
    await handleWorkflowStatusEnteredActivity(event);
    return;
  }

  try {
    // Resolve context in parallel
    const [entityTitle, actorName, projectName] = await Promise.all([
      resolveEntityTitle(event.targetType, event.targetUuid),
      resolveActorName(event.actorType, event.actorUuid),
      resolveProjectName(event.companyUuid, event.projectUuid),
    ]);

    // Resolve recipients (pass notificationType so switch cases match)
    const resolvedRecipients = await resolveRecipients(
      notificationType,
      event.targetType,
      event.targetUuid,
      event.companyUuid,
      event.actorType,
      event.actorUuid
    );

    // Private project access (Tech Design D4): drop recipients who cannot see the
    // event's project — users by membership, agents via their owner. Covers every
    // notification type including the comment fan-out, and therefore every daemon
    // wake born from these notifications. Order is preserved.
    const recipients = await filterRecipientsByProjectAccess(
      event.companyUuid,
      event.projectUuid,
      resolvedRecipients
    );

    if (recipients.length === 0) return;

    // Deduplicate recipients (same type+uuid)
    const seen = new Set<string>();
    const uniqueRecipients = recipients.filter((r) => {
      const key = `${r.type}:${r.uuid}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    // Don't notify the actor about their own action
    const filteredRecipients = uniqueRecipients.filter(
      (r) => !(r.type === event.actorType && r.uuid === event.actorUuid)
    );

    if (filteredRecipients.length === 0) return;

    // Filter by NotificationPreference
    const prefField = PREF_FIELD_MAP[notificationType];
    const eligibleRecipients: Recipient[] = [];

    for (const recipient of filteredRecipients) {
      if (prefField) {
        const prefs = await notificationService.getPreferences(
          event.companyUuid,
          recipient.type,
          recipient.uuid
        );
        if (!prefs[prefField]) continue; // Preference is disabled
      }
      eligibleRecipients.push(recipient);
    }

    if (eligibleRecipients.length === 0) return;

    // Build notification params
    const message = buildMessage(notificationType, actorName, entityTitle, event.value);

    const notifications: NotificationCreateParams[] = eligibleRecipients.map(
      (recipient) => {
        const value =
          event.value && typeof event.value === "object"
            ? (event.value as Record<string, unknown>)
            : {};
        return {
        companyUuid: event.companyUuid,
        projectUuid: event.projectUuid,
        recipientType: recipient.type,
        recipientUuid: recipient.uuid,
        entityType: event.targetType,
        entityUuid: event.targetUuid,
        entityTitle,
        projectName,
        action: notificationType,
        message,
        actorType: event.actorType,
        actorUuid: event.actorUuid,
        actorName,
        temporaryHost:
          typeof value.temporaryHost === "string" ? value.temporaryHost : undefined,
        temporaryRuntimeCwd:
          typeof value.temporaryRuntimeCwd === "string"
            ? value.temporaryRuntimeCwd
            : undefined,
        resolvedCwdSource:
          typeof value.resolvedCwdSource === "string"
            ? value.resolvedCwdSource
            : undefined,
        resolvedCwdHost:
          typeof value.resolvedCwdHost === "string"
            ? value.resolvedCwdHost
            : undefined,
        resolvedRuntimeCwd:
          typeof value.resolvedRuntimeCwd === "string"
            ? value.resolvedRuntimeCwd
            : undefined,
      };
      }
    );

    await notificationService.createBatch(notifications);
  } catch (error) {
    nlLogger.error({ err: error }, "Failed to process activity");
  }
}

const pendingActivityHandlers = new Set<Promise<void>>();

/**
 * Wait until every locally queued activity notification handler has settled,
 * including handlers enqueued recursively while earlier ones settle. / Chờ
 * toàn bộ handler notification của activity đang xếp hàng local settle xong,
 * kể cả handler được enqueue đệ quy trong lúc handler trước đang settle.
 *
 * Exported for real-database integration tests, which must not close their
 * database pool while the intentionally fire-and-forget listener is still
 * using it. Production request paths do not await the listener. / Export cho
 * integration test dùng database thật vì test không được đóng pool khi listener
 * fire-and-forget vẫn đang dùng pool; request path production không await listener.
 *
 * @returns Resolves after the listener is locally idle; handler failures are
 *   already logged and swallowed by `handleActivity`. / Resolve sau khi listener
 *   idle local; lỗi handler đã được `handleActivity` log và nuốt.
 */
export async function waitForNotificationListenerIdleForTests(): Promise<void> {
  while (pendingActivityHandlers.size > 0) {
    await Promise.allSettled([...pendingActivityHandlers]);
  }
}

// Subscribe to activity events
eventBus.on("activity", (event: ActivityEvent & { _remote?: boolean }) => {
  // Skip events relayed from other instances via Redis — the originating
  // instance already created notifications, so processing again would duplicate.
  if (event._remote) return;
  // Fire-and-forget — don't block the activity creation flow. Keep a test-only
  // settlement handle so integration tests can quiesce the listener before
  // tearing down their database instead of racing asynchronous notification work.
  const pending = handleActivity(event);
  pendingActivityHandlers.add(pending);
  const forget = () => {
    pendingActivityHandlers.delete(pending);
  };
  // Handle fulfillment and rejection in place: unlike `.finally()`, this never
  // creates a second rejected promise just because the handler itself failed.
  void pending.then(forget, forget);
});

nlLogger.info("Subscribed to activity events");
