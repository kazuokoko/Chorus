// Listener coverage for document-first workflow actions: recipient mapping,
// human notification-only parity, and single-wake suppression for linked proposals.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const eventBus = { on: vi.fn(), emitChange: vi.fn() };
  const prisma = {
    task: { findUnique: vi.fn(), findFirst: vi.fn(async () => null) },
    idea: { findUnique: vi.fn(), findFirst: vi.fn(async () => null) },
    proposal: { findUnique: vi.fn(), findFirst: vi.fn(async () => null) },
    document: { findUnique: vi.fn() },
    documentWorkflowRun: { findUnique: vi.fn() },
    user: { findUnique: vi.fn(), findFirst: vi.fn() },
    agent: { findUnique: vi.fn(), findMany: vi.fn() },
    project: { findFirst: vi.fn() },
    projectMember: { findFirst: vi.fn(), findMany: vi.fn() },
    agentInstance: { findFirst: vi.fn() },
  };
  const notificationService = {
    createBatch: vi.fn(),
    getPreferences: vi.fn(),
  };
  return { eventBus, prisma, notificationService };
});

vi.mock("@/lib/event-bus", () => ({ eventBus: mocks.eventBus }));
vi.mock("@/lib/prisma", () => ({ prisma: mocks.prisma }));
vi.mock("@/services/notification.service", () => mocks.notificationService);
vi.mock("@/services/project-access.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/project-access.service")>();
  return { ...actual, filterRecipientsByProjectAccess: vi.fn(async (_c, _p, recipients) => recipients) };
});

import { handleActivity } from "@/services/notification-listener";

const companyUuid = "company-1";
const projectUuid = "project-1";
const runUuid = "run-1";
const docUuid = "doc-1";
const agentUuid = "agent-1";

const AGENT_ACTIONS = [
  "document_workflow_survey_requested",
  "document_workflow_elaboration_answered",
  "document_workflow_survey_approved",
  "document_workflow_changes_requested",
  "document_workflow_proposal_rejected",
  "document_workflow_proposal_revoked",
  "document_workflow_proposal_closed",
  "document_workflow_implementation_started",
];

function event(overrides: Record<string, unknown> = {}) {
  return {
    uuid: "activity-1",
    companyUuid,
    projectUuid,
    targetType: "document_workflow_run",
    targetUuid: runUuid,
    actorType: "user",
    actorUuid: "actor-1",
    action: "document_workflow_survey_requested",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prisma.documentWorkflowRun.findUnique.mockResolvedValue({
    uuid: runUuid,
    documentUuid: docUuid,
    assigneeType: "agent_instance",
    assigneeUuid: "inst-1",
    createdByType: "user",
    createdByUuid: "user-1",
    projectUuid,
  });
  mocks.prisma.document.findUnique.mockResolvedValue({ uuid: docUuid, title: "Design Spec", createdByUuid: "user-1" });
  mocks.prisma.agentInstance.findFirst.mockResolvedValue({ agentUuid });
  mocks.prisma.user.findUnique.mockResolvedValue({ uuid: "user-1", name: "Alice", email: "a@example.com" });
  mocks.prisma.agent.findUnique.mockResolvedValue({ uuid: agentUuid, name: "Bot", ownerUuid: "user-1" });
  mocks.prisma.project.findFirst.mockResolvedValue({ uuid: projectUuid, name: "Project", createdByUuid: "project-owner" });
  mocks.prisma.projectMember.findMany.mockResolvedValue([]);
  mocks.notificationService.getPreferences.mockResolvedValue({
    taskAssigned: true,
    taskStatusChanged: true,
    taskVerified: true,
    taskReopened: true,
    proposalSubmitted: true,
    proposalApproved: true,
    proposalRejected: true,
    ideaClaimed: true,
    commentAdded: true,
    elaborationRequested: true,
    elaborationAnswered: true,
    mentioned: true,
  });
});

describe("document-workflow notification listener", () => {
  it.each(AGENT_ACTIONS)("maps agent-actionable %s to the owning agent without preference gating", async (action) => {
    await handleActivity(event({ action }));
    expect(mocks.notificationService.createBatch).toHaveBeenCalledTimes(1);
    const [notifications] = mocks.notificationService.createBatch.mock.calls[0];
    expect(notifications).toEqual([
      expect.objectContaining({
        action,
        entityType: "document_workflow_run",
        entityUuid: runUuid,
        recipientType: "agent",
        recipientUuid: agentUuid,
      }),
    ]);
    expect(mocks.notificationService.getPreferences).not.toHaveBeenCalled();
  });

  it.each([
    "document_workflow_elaboration_requested",
    "document_workflow_survey_submitted",
    "document_workflow_proposal_submitted",
  ])("routes human-only %s to the human creator and never the agent wake", async (action) => {
    await handleActivity(event({ action }));
    const [notifications] = mocks.notificationService.createBatch.mock.calls[0];
    expect(notifications).toEqual([
      expect.objectContaining({ action, recipientType: "user", recipientUuid: "user-1" }),
    ]);
  });

  it.each(["document_workflow_cancelled", "document_workflow_done"])(
    "audits %s to creator and assignee without preference gating",
    async (action) => {
      await handleActivity(event({ action }));
      const [notifications] = mocks.notificationService.createBatch.mock.calls[0];
      expect(notifications.map((n: { recipientType: string; recipientUuid: string }) => `${n.recipientType}:${n.recipientUuid}`))
        .toEqual(["user:user-1", `agent:${agentUuid}`]);
      expect(mocks.notificationService.getPreferences).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["approved", "proposal_approved"],
    ["rejected_to_draft", "proposal_rejected"],
  ])("suppresses generic %s agent wake for a linked document-first proposal", async (activityAction) => {
    mocks.prisma.proposal.findUnique.mockResolvedValue({
      uuid: "proposal-1",
      workflowType: "document_first",
      documentWorkflowRunUuid: runUuid,
      createdByType: "agent",
      createdByUuid: agentUuid,
    });
    await handleActivity(event({ targetType: "proposal", targetUuid: "proposal-1", action: activityAction }));
    expect(mocks.notificationService.createBatch).not.toHaveBeenCalled();
  });

  it("still wakes idea-first proposal approved/rejected generically", async () => {
    mocks.prisma.proposal.findUnique.mockResolvedValue({
      uuid: "proposal-2",
      workflowType: "idea_first",
      documentWorkflowRunUuid: null,
      createdByType: "agent",
      createdByUuid: agentUuid,
    });
    await handleActivity(event({ targetType: "proposal", targetUuid: "proposal-2", action: "approved" }));
    expect(mocks.notificationService.createBatch).toHaveBeenCalledTimes(1);
    expect(mocks.notificationService.createBatch.mock.calls[0][0][0].action).toBe("proposal_approved");
  });

  it.each([
    ["approved", "document_workflow_proposal_rejected", "rejected_to_draft"],
    ["approved", "document_workflow_proposal_revoked", null],
    ["approved", "document_workflow_proposal_closed", null],
    ["approved", "document_workflow_implementation_started", "approved"],
  ])(
    "emits exactly one document-workflow wake for %s chain (%s)",
    async (_label, runAction, proposalAction) => {
      mocks.prisma.proposal.findUnique.mockResolvedValue({
        uuid: "proposal-1",
        workflowType: "document_first",
        documentWorkflowRunUuid: runUuid,
        createdByType: "agent",
        createdByUuid: agentUuid,
      });
      if (proposalAction) {
        await handleActivity(event({ targetType: "proposal", targetUuid: "proposal-1", action: proposalAction }));
      }
      await handleActivity(event({ action: runAction }));
      expect(mocks.notificationService.createBatch).toHaveBeenCalledTimes(1);
      const [notifications] = mocks.notificationService.createBatch.mock.calls[0];
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({
        action: runAction,
        entityType: "document_workflow_run",
        entityUuid: runUuid,
        recipientType: "agent",
        recipientUuid: agentUuid,
      });
    },
  );
});
