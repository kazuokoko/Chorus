import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockPrisma,
  mockCreateBatch,
  mockFilterRecipientsByProjectAccess,
  mockListConnectionsForAgent,
  mockResolveDirectIdeaUuid,
  mockResolveOrCreateSession,
  mockCreatePendingTurn,
  mockDeliverTurnPing,
  mockCanActorAccessProject,
} = vi.hoisted(() => ({
  mockPrisma: {
    task: { findUnique: vi.fn(), findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    agent: { findUnique: vi.fn(), findFirst: vi.fn() },
    agentInstance: { findFirst: vi.fn() },
    project: { findFirst: vi.fn() },
    workflowStatusAgentBinding: { findFirst: vi.fn() },
    daemonSession: { findFirst: vi.fn(), update: vi.fn() },
    daemonSessionTurn: { findUnique: vi.fn() },
    projectAgentCwdPreference: { findFirst: vi.fn() },
  },
  mockCreateBatch: vi.fn(),
  mockFilterRecipientsByProjectAccess: vi.fn(),
  mockListConnectionsForAgent: vi.fn(),
  mockResolveDirectIdeaUuid: vi.fn(),
  mockResolveOrCreateSession: vi.fn(),
  mockCreatePendingTurn: vi.fn(),
  mockDeliverTurnPing: vi.fn(),
  mockCanActorAccessProject: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({
  default: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    child: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
  },
}));

vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));
vi.mock("@/services/notification.service", () => ({
  createBatch: mockCreateBatch,
  getPreferences: vi.fn(),
}));
vi.mock("@/services/project-access.service", () => ({
  filterRecipientsByProjectAccess: mockFilterRecipientsByProjectAccess,
  canActorAccessProject: mockCanActorAccessProject,
}));
vi.mock("@/services/daemon-connection.service", () => ({
  listConnectionsForAgent: mockListConnectionsForAgent,
  STALE_THRESHOLD_MS: 90_000,
}));
vi.mock("@/services/daemon-session.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/daemon-session.service")>();
  return {
    ...actual,
    resolveDirectIdeaUuid: mockResolveDirectIdeaUuid,
    resolveOrCreateSession: mockResolveOrCreateSession,
    createPendingTurn: mockCreatePendingTurn,
  };
});
vi.mock("@/services/daemon-instruction.service", () => ({
  deliverTurnPing: mockDeliverTurnPing,
}));
vi.mock("@/services/lineage.service", () => ({
  resolveRootIdea: vi.fn().mockResolvedValue({ rootIdeaUuid: null }),
}));
vi.mock("@/services/idea-team.service", () => ({
  getIdeaTeamOrchestrators: vi.fn().mockResolvedValue([]),
}));

import { TURN_TRIGGERS } from "@/services/daemon-session.service";
import {
  handleActivity,
  resetWorkflowStatusEntryDedupForTests,
} from "@/services/notification-listener";
import {
  createTurnAndResolveTarget,
  NOTIFICATION_ACTION_TO_TURN_TRIGGER,
  triggerForAction,
} from "@/services/notification-turn";
import { ACTION_TO_TURN_TRIGGER } from "../../../cli/event-router.mjs";
import { buildPrompt, WAKE_ACTIONS } from "../../../cli/prompts.mjs";

describe("workflow_status_entered lockstep parity & trigger pipeline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkflowStatusEntryDedupForTests();

    mockPrisma.task.findUnique.mockResolvedValue({ title: "Implement OAuth" });
    mockPrisma.task.findFirst.mockResolvedValue({
      assigneeType: "agent_instance",
      assigneeUuid: "unrelated-assignee-instance",
      cwdHost: "other-host",
      runtimeCwd: "/other/cwd",
      proposalUuid: null,
    });
    mockPrisma.user.findUnique.mockResolvedValue({ name: "Alice", email: "alice@example.com" });
    mockPrisma.project.findFirst.mockResolvedValue({ name: "Chorus" });
    mockPrisma.daemonSession.findFirst.mockResolvedValue(null);
    mockFilterRecipientsByProjectAccess.mockImplementation(
      async (_c: string, _p: string, recipients: Array<{ type: string; uuid: string }>) => recipients,
    );
    mockCanActorAccessProject.mockResolvedValue(true);
    mockResolveDirectIdeaUuid.mockResolvedValue("idea-1");
    mockResolveOrCreateSession.mockResolvedValue({
      uuid: "session-row-1",
      runtimeCwd: "/repo/main",
    });
    mockCreatePendingTurn.mockResolvedValue({
      uuid: "turn-1",
      trigger: "workflow_status",
      status: "pending",
    });
  });

  it("registers workflow_status_entered -> workflow_status in lockstep across all surfaces", () => {
    expect(TURN_TRIGGERS).toContain("workflow_status");
    expect(NOTIFICATION_ACTION_TO_TURN_TRIGGER.workflow_status_entered).toBe("workflow_status");
    expect(triggerForAction("workflow_status_entered")).toBe("workflow_status");
    expect(ACTION_TO_TURN_TRIGGER.workflow_status_entered).toBe("workflow_status");
    expect(WAKE_ACTIONS.has("workflow_status_entered")).toBe(true);

    const prompt = buildPrompt({
      uuid: "notif-1",
      projectUuid: "proj-1",
      entityType: "task",
      entityUuid: "task-1",
      entityTitle: "Implement OAuth",
      action: "workflow_status_entered",
      message: [
        'Task "Implement OAuth" entered workflow status "Review" (review, statusUuid: status-review) from "In Progress" (in_progress) via "Submit Review" (submit_review).',
        "Recipient role: primary.",
        "Automation budget: 2/8.",
        "Column instructions: Verify edge cases and security.",
        "Allowed outgoing transitions: approve -> Done (targetStatusUuid: status-done, policy: agent_allowed)",
      ].join("\n"),
      actorType: "user",
      actorUuid: "user-1",
      actorName: "Alice",
    });

    expect(prompt).not.toBeNull();
    expect(prompt!).toContain("task-1");
    expect(prompt!).toContain("proj-1");
    expect(prompt!).toContain("TRIGGER-ONLY");
    expect(prompt!).toContain("MUST NOT change Task.assigneeType or Task.assigneeUuid");
    expect(prompt!).toContain("chorus_get_task");
    expect(prompt!).toContain("chorus_get_task_workflow");
    expect(prompt!).toContain("chorus_workflow_transition_task");
    expect(prompt!).toContain("chorus_add_comment");
    expect(prompt!).toContain("Verify edge cases and security.");
    expect(prompt!).toContain("Recipient role: primary.");
    expect(prompt!).toContain("Automation budget: 2/8.");
  });

  it("wakes online primary bare agent and produces a task-scoped workflow_status turn without inheriting task assignee pin", async () => {
    mockListConnectionsForAgent.mockResolvedValue([
      {
        uuid: "conn-primary",
        host: "devbox",
        cwd: "/repo/main",
        effectiveStatus: "online",
      },
    ]);

    await handleActivity({
      uuid: "act-1",
      companyUuid: "comp-1",
      projectUuid: "proj-1",
      targetType: "task",
      targetUuid: "task-1",
      actorType: "user",
      actorUuid: "user-1",
      action: "workflow_status_entered",
      value: {
        entryEventKey: "entry-1",
        fromWorkflowStatusUuid: "status-in-progress",
        fromWorkflowStatusKey: "in_progress",
        fromWorkflowStatusLabel: "In Progress",
        toWorkflowStatusUuid: "status-review",
        toWorkflowStatusKey: "review",
        toWorkflowStatusLabel: "Review",
        transitionUuid: "trans-1",
        transitionKey: "submit_review",
        transitionLabel: "Submit Review",
        instructions: "Run security checks.",
        automationBudgetCount: 1,
        automationMaxConsecutive: 8,
        automationPaused: false,
        outgoingTransitions: [
          {
            uuid: "trans-2",
            key: "approve",
            toStatusUuid: "status-done",
            toStatusKey: "done",
            toStatusLabel: "Done",
            automationPolicy: "agent_allowed",
          },
        ],
        binding: {
          uuid: "bind-1",
          enabled: true,
          primaryAgentUuid: "agent-primary",
          primaryAgentInstanceUuid: null,
          backupAgentUuid: "agent-backup",
          backupAgentInstanceUuid: null,
          instructions: "Run security checks.",
        },
      },
    });

    expect(mockCreateBatch).toHaveBeenCalledTimes(1);
    const [notifs] = mockCreateBatch.mock.calls[0];
    expect(notifs).toHaveLength(1);
    expect(notifs[0]).toMatchObject({
      recipientType: "agent",
      recipientUuid: "agent-primary",
      action: "workflow_status_entered",
      workflowPinned: false,
    });
    expect(notifs[0].message).toContain("Recipient role: primary.");
    expect(notifs[0].message).toContain("Run security checks.");

    // Now drive notification-turn on that notification
    const turnResult = await createTurnAndResolveTarget(notifs[0]);
    expect(turnResult.turn).not.toBeNull();
    expect(turnResult.suppressWake).toBe(false);
    expect(turnResult.targetConnectionUuid).toBe("conn-primary");
    expect(mockResolveOrCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "task:task-1",
        originConnectionUuid: "conn-primary",
      }),
    );
    expect(mockCreatePendingTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: "workflow_status",
        promptText: null,
      }),
    );
  });

  it("enforces 1+4 offline/backup routing: hard-pinned offline primary is notify-only (never rerouted) and backup receives its own wake", async () => {
    mockPrisma.agentInstance.findFirst
      .mockResolvedValueOnce({
        agentUuid: "agent-primary",
        host: "host-a",
        cwd: "/pinned/a",
      })
      .mockResolvedValueOnce({
        agentUuid: "agent-backup",
        host: "host-b",
        cwd: "/pinned/b",
      });

    // Primary has an online connection at /other/cwd (NOT /pinned/a!) -> primary's hard pin is OFFLINE.
    // Backup has an online connection at /pinned/b -> backup's hard pin is ONLINE.
    mockListConnectionsForAgent.mockImplementation(async (_c: string, agentUuid: string) => {
      if (agentUuid === "agent-primary") {
        return [
          { uuid: "conn-primary-other", host: "host-a", cwd: "/other/cwd", effectiveStatus: "online" },
        ];
      }
      if (agentUuid === "agent-backup") {
        return [
          { uuid: "conn-backup-b", host: "host-b", cwd: "/pinned/b", effectiveStatus: "online" },
        ];
      }
      return [];
    });

    await handleActivity({
      uuid: "act-2",
      companyUuid: "comp-1",
      projectUuid: "proj-1",
      targetType: "task",
      targetUuid: "task-1",
      actorType: "user",
      actorUuid: "user-1",
      action: "workflow_status_entered",
      value: {
        entryEventKey: "entry-2",
        toWorkflowStatusUuid: "status-review",
        toWorkflowStatusKey: "review",
        toWorkflowStatusLabel: "Review",
        automationBudgetCount: 1,
        automationMaxConsecutive: 8,
        automationPaused: false,
        binding: {
          uuid: "bind-1",
          enabled: true,
          primaryAgentUuid: null,
          primaryAgentInstanceUuid: "inst-primary",
          backupAgentUuid: null,
          backupAgentInstanceUuid: "inst-backup",
          instructions: "Review carefully.",
        },
      },
    });

    expect(mockCreateBatch).toHaveBeenCalledTimes(1);
    const [notifs] = mockCreateBatch.mock.calls[0];
    expect(notifs).toHaveLength(2);

    const primaryNotif = notifs[0];
    const backupNotif = notifs[1];
    expect(primaryNotif.recipientUuid).toBe("agent-primary");
    expect(primaryNotif.workflowPinned).toBe(true);
    expect(primaryNotif.message).toContain("Recipient role: primary.");

    expect(backupNotif.recipientUuid).toBe("agent-backup");
    expect(backupNotif.workflowPinned).toBe(true);
    expect(backupNotif.message).toContain("Recipient role: backup.");

    // Primary must be notify-only + suppressWake: true (no turn, never rerouted to /other/cwd)
    const primaryTurn = await createTurnAndResolveTarget(primaryNotif);
    expect(primaryTurn).toEqual({
      turn: null,
      targetConnectionUuid: null,
      runtimeCwd: null,
      suppressWake: true,
    });

    // Backup wakes at its own pinned instance /pinned/b
    const backupTurn = await createTurnAndResolveTarget(backupNotif);
    expect(backupTurn.turn).not.toBeNull();
    expect(backupTurn.suppressWake).toBe(false);
    expect(backupTurn.targetConnectionUuid).toBe("conn-backup-b");
  });

  it("is idempotent on duplicate entryEventKey, ignores invalid payloads, and retriggers on re-entry", async () => {
    mockListConnectionsForAgent.mockResolvedValue([
      { uuid: "conn-1", host: "devbox", cwd: "/repo", effectiveStatus: "online" },
    ]);

    // Invalid payload (missing entryEventKey)
    await handleActivity({
      uuid: "act-bad",
      companyUuid: "comp-1",
      projectUuid: "proj-1",
      targetType: "task",
      targetUuid: "task-1",
      actorType: "user",
      actorUuid: "user-1",
      action: "workflow_status_entered",
      value: { toWorkflowStatusUuid: "status-review" },
    });
    expect(mockCreateBatch).not.toHaveBeenCalled();

    const baseEvent = {
      uuid: "act-dup",
      companyUuid: "comp-1",
      projectUuid: "proj-1",
      targetType: "task",
      targetUuid: "task-1",
      actorType: "user",
      actorUuid: "user-1",
      action: "workflow_status_entered",
      value: {
        entryEventKey: "entry-key-1",
        toWorkflowStatusUuid: "status-review",
        automationPaused: false,
        binding: {
          uuid: "bind-1",
          enabled: true,
          primaryAgentUuid: "agent-primary",
        },
      },
    };

    await handleActivity(baseEvent);
    await handleActivity(baseEvent);
    expect(mockCreateBatch).toHaveBeenCalledTimes(1);

    // Re-entry with a new entryEventKey retriggers
    await handleActivity({
      ...baseEvent,
      uuid: "act-reentry",
      value: { ...baseEvent.value, entryEventKey: "entry-key-2" },
    });
    expect(mockCreateBatch).toHaveBeenCalledTimes(2);
  });

  it("suppresses automated wake notifications when automationPaused is true", async () => {
    await handleActivity({
      uuid: "act-paused",
      companyUuid: "comp-1",
      projectUuid: "proj-1",
      targetType: "task",
      targetUuid: "task-1",
      actorType: "agent",
      actorUuid: "agent-other",
      action: "workflow_status_entered",
      value: {
        entryEventKey: "entry-paused",
        toWorkflowStatusUuid: "status-review",
        automationPaused: true,
        stalledOutcome: "automation_paused",
        binding: {
          uuid: "bind-1",
          enabled: true,
          primaryAgentUuid: "agent-primary",
        },
      },
    });

    expect(mockCreateBatch).not.toHaveBeenCalled();
  });
});
