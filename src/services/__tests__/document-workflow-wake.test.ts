// Document-first wake routing coverage: canonical trigger mapping, session anchors,
// run pins, document session-origin reuse, residual narrowing, and no directIdeaUuid misuse.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  documentWorkflowRunFindFirst: vi.fn(),
  proposalFindFirst: vi.fn(),
  taskFindFirst: vi.fn(),
  documentFindFirst: vi.fn(),
  ideaFindFirst: vi.fn(),
  agentInstanceFindFirst: vi.fn(),
  daemonSessionFindFirst: vi.fn(),
  daemonSessionUpdate: vi.fn(),
  agentFindFirst: vi.fn(),
  preferenceFindFirst: vi.fn(),
  listConnections: vi.fn(),
  canReceive: vi.fn(),
  deliverTurnPing: vi.fn(),
  resolveDirectIdeaUuid: vi.fn(),
  resolveRootIdea: vi.fn(),
  resolveOrCreateSession: vi.fn(),
  createPendingTurn: vi.fn(),
  findReusablePendingInstructionTurn: vi.fn(),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    documentWorkflowRun: { findFirst: mocks.documentWorkflowRunFindFirst },
    proposal: { findFirst: mocks.proposalFindFirst },
    task: { findFirst: mocks.taskFindFirst },
    document: { findFirst: mocks.documentFindFirst },
    idea: { findFirst: mocks.ideaFindFirst },
    agentInstance: { findFirst: mocks.agentInstanceFindFirst },
    daemonSession: {
      findFirst: mocks.daemonSessionFindFirst,
      update: mocks.daemonSessionUpdate,
    },
    agent: { findFirst: mocks.agentFindFirst },
    projectAgentCwdPreference: { findFirst: mocks.preferenceFindFirst },
  },
}));
vi.mock("@/lib/logger", () => ({
  default: { ...mocks.logger, child: () => mocks.logger },
}));
vi.mock("@/services/project-access.service", () => ({
  canActorAccessProject: mocks.canReceive,
}));
vi.mock("@/services/daemon-connection.service", () => ({
  listConnectionsForAgent: mocks.listConnections,
}));
vi.mock("@/services/daemon-instruction.service", () => ({
  deliverTurnPing: mocks.deliverTurnPing,
}));
vi.mock("@/services/daemon-session.service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/daemon-session.service")>();
  return {
    ...actual,
    resolveOrCreateSession: mocks.resolveOrCreateSession,
    createPendingTurn: mocks.createPendingTurn,
    findReusablePendingInstructionTurn: mocks.findReusablePendingInstructionTurn,
    resolveDirectIdeaUuid: mocks.resolveDirectIdeaUuid,
  };
});
vi.mock("@/services/lineage.service", () => ({
  resolveRootIdea: mocks.resolveRootIdea,
}));

import {
  NOTIFICATION_ACTION_TO_TURN_TRIGGER,
  createTurnAndResolveTarget,
  resolveWakeSessionAnchor,
  triggerForAction,
  type WakeNotificationContext,
} from "@/services/notification-turn";
import { TURN_TRIGGERS } from "@/services/daemon-session.service";

const companyUuid = "company-1";
const agentUuid = "agent-orch";
const developerUuid = "agent-dev";
const projectUuid = "project-1";
const docUuid = "doc-1";
const runUuid = "run-1";
const proposalUuid = "proposal-1";
const taskUuid = "task-1";
const instanceUuid = "inst-1";
const sessionUuid = "session-1";

export const DOCUMENT_WORKFLOW_AGENT_ACTIONS = [
  "document_workflow_survey_requested",
  "document_workflow_elaboration_answered",
  "document_workflow_survey_approved",
  "document_workflow_changes_requested",
  "document_workflow_proposal_rejected",
  "document_workflow_proposal_revoked",
  "document_workflow_proposal_closed",
  "document_workflow_implementation_started",
] as const;

const HUMAN_ONLY_ACTIONS = [
  "document_workflow_elaboration_requested",
  "document_workflow_survey_submitted",
  "document_workflow_proposal_submitted",
  "document_workflow_cancelled",
  "document_workflow_done",
] as const;

function runRow(overrides: Record<string, unknown> = {}) {
  return {
    uuid: runUuid,
    documentUuid: docUuid,
    assigneeType: "agent",
    assigneeUuid: agentUuid,
    cwdSource: null,
    cwdHost: null,
    runtimeCwd: null,
    ...overrides,
  };
}

function conn(uuid: string, host: string, cwd: string) {
  return {
    uuid,
    agentUuid,
    agentName: "Daemon",
    clientType: "claude_code",
    clientVersion: null,
    host,
    cwd,
    startedAt: null,
    status: "online",
    effectiveStatus: "online" as const,
    connectedAt: "2026-12-16T00:00:00.000Z",
    lastSeenAt: "2026-12-16T00:00:00.000Z",
    disconnectedAt: null,
  };
}

function ctx(overrides: Partial<WakeNotificationContext> = {}): WakeNotificationContext {
  return {
    companyUuid,
    recipientType: "agent",
    recipientUuid: agentUuid,
    entityType: "document_workflow_run",
    entityUuid: runUuid,
    action: "document_workflow_survey_requested",
    projectUuid,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.canReceive.mockResolvedValue(true);
  mocks.listConnections.mockResolvedValue([conn("conn-1", "host-a", "/work/a")]);
  mocks.documentWorkflowRunFindFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    if (where.uuid === runUuid) return runRow();
    if (where.documentUuid === docUuid) return runRow();
    return null;
  });
  mocks.proposalFindFirst.mockResolvedValue(null);
  mocks.taskFindFirst.mockResolvedValue(null);
  mocks.documentFindFirst.mockResolvedValue({ title: "Design Spec" });
  mocks.ideaFindFirst.mockResolvedValue(null);
  mocks.agentInstanceFindFirst.mockResolvedValue(null);
  mocks.daemonSessionFindFirst.mockResolvedValue(null);
  mocks.daemonSessionUpdate.mockResolvedValue({});
  mocks.agentFindFirst.mockResolvedValue({ ownerUuid: "owner-1" });
  mocks.preferenceFindFirst.mockResolvedValue(null);
  mocks.resolveDirectIdeaUuid.mockResolvedValue(null);
  mocks.resolveRootIdea.mockResolvedValue({ rootIdeaUuid: null });
  mocks.findReusablePendingInstructionTurn.mockResolvedValue(null);
  mocks.resolveOrCreateSession.mockImplementation(async (params: Record<string, unknown>) => ({
    uuid: sessionUuid,
    sessionId: params.sessionId,
    directIdeaUuid: params.directIdeaUuid ?? null,
    title: params.title ?? null,
    runtimeCwd: params.runtimeCwd ?? null,
  }));
  mocks.createPendingTurn.mockImplementation(async (params: Record<string, unknown>) => ({
    uuid: "turn-1",
    sessionUuid,
    trigger: params.trigger,
    status: "pending",
  }));
});

describe("document-first trigger contract", () => {
  it("maps the 8 agent-actionable actions to canonical document_workflow across server maps", () => {
    expect(TURN_TRIGGERS).toContain("document_workflow");
    for (const action of DOCUMENT_WORKFLOW_AGENT_ACTIONS) {
      expect(NOTIFICATION_ACTION_TO_TURN_TRIGGER[action]).toBe("document_workflow");
      expect(triggerForAction(action)).toBe("document_workflow");
    }
  });

  it("keeps human notification-only actions out of turn creation", async () => {
    for (const action of HUMAN_ONLY_ACTIONS) {
      expect(NOTIFICATION_ACTION_TO_TURN_TRIGGER).not.toHaveProperty(action);
      expect(triggerForAction(action)).toBeNull();
      const result = await createTurnAndResolveTarget(ctx({ action }));
      expect(result.turn).toBeNull();
    }
    expect(mocks.createPendingTurn).not.toHaveBeenCalled();
  });
});

describe("document-first wake session anchors", () => {
  it("anchors run/document/proposal orchestration wakes on document:<documentUuid>", async () => {
    expect(await resolveWakeSessionAnchor(ctx(), null)).toBe(`document:${docUuid}`);
    expect(
      await resolveWakeSessionAnchor(
        ctx({ entityType: "document", entityUuid: docUuid, action: "document_workflow_survey_requested" }),
        null,
      ),
    ).toBe(`document:${docUuid}`);

    mocks.proposalFindFirst.mockResolvedValue({
      workflowType: "document_first",
      documentWorkflowRunUuid: runUuid,
    });
    expect(
      await resolveWakeSessionAnchor(
        ctx({ entityType: "proposal", entityUuid: proposalUuid, action: "mentioned" }),
        null,
      ),
    ).toBe(`document:${docUuid}`);
  });

  it("uses task:<taskUuid> for task implementation wakes to the logical assignee", async () => {
    mocks.taskFindFirst.mockResolvedValue({
      assigneeType: "agent",
      assigneeUuid: developerUuid,
      proposalUuid,
    });
    mocks.proposalFindFirst.mockResolvedValue({
      workflowType: "document_first",
      documentWorkflowRunUuid: runUuid,
    });
    expect(
      await resolveWakeSessionAnchor(
        ctx({
          entityType: "task",
          entityUuid: taskUuid,
          recipientUuid: developerUuid,
          action: "task_assigned",
        }),
        null,
      ),
    ).toBe(`task:${taskUuid}`);
    // Orchestrator wake on the same task stays in the document orchestration session.
    expect(
      await resolveWakeSessionAnchor(
        ctx({ entityType: "task", entityUuid: taskUuid, action: "mentioned" }),
        null,
      ),
    ).toBe(`document:${docUuid}`);
  });

  it("uses task anchor for assign/reopen when the same agent is both orchestrator and developer", async () => {
    mocks.taskFindFirst.mockResolvedValue({
      assigneeType: "agent",
      assigneeUuid: agentUuid,
      proposalUuid,
    });
    mocks.proposalFindFirst.mockResolvedValue({
      workflowType: "document_first",
      documentWorkflowRunUuid: runUuid,
    });
    expect(
      await resolveWakeSessionAnchor(
        ctx({ entityType: "task", entityUuid: taskUuid, action: "task_assigned" }),
        null,
      ),
    ).toBe(`task:${taskUuid}`);
    expect(
      await resolveWakeSessionAnchor(
        ctx({ entityType: "task", entityUuid: taskUuid, action: "task_reopened" }),
        null,
      ),
    ).toBe(`task:${taskUuid}`);
    expect(
      await resolveWakeSessionAnchor(
        ctx({ entityType: "task", entityUuid: taskUuid, action: "mentioned" }),
        null,
      ),
    ).toBe(`document:${docUuid}`);
  });

  it("never populates directIdeaUuid with a document uuid and names the session from the Document", async () => {
    const result = await createTurnAndResolveTarget(
      ctx({ action: "document_workflow_survey_requested" }),
    );
    expect(result.turn?.trigger).toBe("document_workflow");
    expect(result.sessionId).toBe(`document:${docUuid}`);
    expect(mocks.resolveOrCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: `document:${docUuid}`,
        directIdeaUuid: null,
        title: "Document: Design Spec",
      }),
    );
  });

  it("keeps directIdeaUuid null for an idea-originated Document with an active document-first run", async () => {
    const sourceIdeaUuid = "source-idea-1";
    mocks.resolveDirectIdeaUuid.mockResolvedValue(sourceIdeaUuid);
    mocks.listConnections.mockResolvedValue([
      conn("conn-1", "host-a", "/work/a"),
      conn("conn-origin", "host-b", "/work/doc"),
    ]);
    mocks.daemonSessionFindFirst.mockImplementation(async ({ select }: { select?: Record<string, boolean> }) => {
      if (select?.originConnectionUuid && select?.runtimeCwd) {
        return { originConnectionUuid: "conn-origin", runtimeCwd: "/work/doc" };
      }
      if (select?.originConnectionUuid) return { originConnectionUuid: "conn-origin" };
      return null;
    });
    const documentCtx = ctx({
      entityType: "document",
      entityUuid: docUuid,
      action: "mentioned",
      sessionAnchorHint: "idea",
    });

    // Even an idea hint cannot pull an active document-first Document into the Idea chat.
    expect(await resolveWakeSessionAnchor(documentCtx, sourceIdeaUuid)).toBe(`document:${docUuid}`);

    const result = await createTurnAndResolveTarget(documentCtx);
    expect(result.sessionId).toBe(`document:${docUuid}`);
    expect(result.targetConnectionUuid).toBe("conn-origin");
    expect(result.runtimeCwd).toBe("/work/doc");
    expect(
      mocks.daemonSessionFindFirst.mock.calls.some(
        ([args]) =>
          args?.where?.sessionId === `document:${docUuid}` &&
          args?.where?.directIdeaUuid === null,
      ),
    ).toBe(true);
    expect(mocks.resolveOrCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: `document:${docUuid}`,
        directIdeaUuid: null,
        originConnectionUuid: "conn-origin",
      }),
    );
  });
});

describe("document-first pins in notification-turn", () => {
  it("routes a run agent_instance pin to the matching online connection", async () => {
    mocks.documentWorkflowRunFindFirst.mockResolvedValue(
      runRow({ assigneeType: "agent_instance", assigneeUuid: instanceUuid }),
    );
    mocks.agentInstanceFindFirst.mockResolvedValue({
      host: "pinned-host",
      cwd: "/work/pinned",
      agentUuid,
    });
    mocks.listConnections.mockResolvedValue([
      conn("conn-other", "host-a", "/work/a"),
      conn("conn-pinned", "pinned-host", "/work/pinned"),
    ]);

    const result = await createTurnAndResolveTarget(ctx());
    expect(result.turn?.status).toBe("pending");
    expect(result.targetConnectionUuid).toBe("conn-pinned");
    expect(mocks.deliverTurnPing).toHaveBeenCalledWith(
      expect.objectContaining({ originConnectionUuid: "conn-pinned", turnUuid: result.turn?.uuid }),
    );
    expect(mocks.resolveOrCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ originConnectionUuid: "conn-pinned", directIdeaUuid: null }),
    );
  });

  it("keeps an offline run agent_instance pin notify-only with no re-route", async () => {
    mocks.documentWorkflowRunFindFirst.mockResolvedValue(
      runRow({ assigneeType: "agent_instance", assigneeUuid: instanceUuid }),
    );
    mocks.agentInstanceFindFirst.mockResolvedValue({
      host: "pinned-host",
      cwd: "/work/pinned",
      agentUuid,
    });
    mocks.listConnections.mockResolvedValue([
      conn("conn-other", "host-a", "/work/a"),
      { ...conn("conn-pinned", "pinned-host", "/work/pinned"), status: "offline", effectiveStatus: "offline" },
    ]);

    const result = await createTurnAndResolveTarget(ctx());
    expect(result.turn).toBeNull();
    expect(result.targetConnectionUuid).toBeNull();
    expect(result.suppressWake).toBe(true);
    expect(mocks.createPendingTurn).not.toHaveBeenCalled();
    expect(mocks.deliverTurnPing).not.toHaveBeenCalled();
  });

  it("honors bare-agent run and reverse-resolved entity hard cwd metadata", async () => {
    const bareRun = runRow({
      cwdSource: "project_fixed",
      cwdHost: "fixed-host",
      runtimeCwd: "/work/fixed",
    });
    mocks.documentWorkflowRunFindFirst.mockResolvedValue(bareRun);
    mocks.listConnections.mockResolvedValue([
      conn("conn-1", "host-a", "/work/a"),
      conn("conn-fixed", "fixed-host", "/startup"),
    ]);

    const runResult = await createTurnAndResolveTarget(ctx());
    expect(runResult.targetConnectionUuid).toBe("conn-fixed");
    expect(runResult.runtimeCwd).toBe("/work/fixed");

    // Document entity reverse-resolves to the latest non-terminal run's pin.
    mocks.listConnections.mockResolvedValue([
      conn("conn-1", "host-a", "/work/a"),
      conn("conn-fixed", "fixed-host", "/startup"),
    ]);
    const docResult = await createTurnAndResolveTarget(
      ctx({ entityType: "document", entityUuid: docUuid }),
    );
    expect(docResult.targetConnectionUuid).toBe("conn-fixed");

    // Proposal and Task reverse-resolve through documentWorkflowRunUuid / proposalUuid.
    mocks.proposalFindFirst.mockResolvedValue({
      workflowType: "document_first",
      documentWorkflowRunUuid: runUuid,
    });
    mocks.listConnections.mockResolvedValue([
      conn("conn-1", "host-a", "/work/a"),
      conn("conn-fixed", "fixed-host", "/startup"),
    ]);
    const proposalResult = await createTurnAndResolveTarget(
      ctx({ entityType: "proposal", entityUuid: proposalUuid }),
    );
    expect(proposalResult.targetConnectionUuid).toBe("conn-fixed");

    mocks.taskFindFirst.mockResolvedValue({
      assigneeType: "agent",
      assigneeUuid: developerUuid,
      proposalUuid,
    });
    mocks.listConnections.mockResolvedValue([
      conn("conn-1", "host-a", "/work/a"),
      conn("conn-fixed", "fixed-host", "/startup"),
    ]);
    const taskResult = await createTurnAndResolveTarget(
      ctx({ entityType: "task", entityUuid: taskUuid, action: "document_workflow_changes_requested" }),
    );
    expect(taskResult.targetConnectionUuid).toBe("conn-fixed");
  });
});

describe("document-first session origin and narrowing", () => {
  it("reuses the online document session origin when directIdeaUuid is null", async () => {
    mocks.listConnections.mockResolvedValue([
      conn("conn-1", "host-a", "/work/a"),
      conn("conn-origin", "host-b", "/work/doc"),
    ]);
    mocks.daemonSessionFindFirst.mockImplementation(async ({ select }: { select?: Record<string, boolean> }) => {
      if (select?.originConnectionUuid && select?.runtimeCwd) {
        return { originConnectionUuid: "conn-origin", runtimeCwd: "/work/doc" };
      }
      if (select?.originConnectionUuid) return { originConnectionUuid: "conn-origin" };
      return null;
    });

    const result = await createTurnAndResolveTarget(
      ctx({ action: "document_workflow_implementation_started" }),
    );

    expect(
      mocks.daemonSessionFindFirst.mock.calls.some(
        ([args]) =>
          args?.where?.sessionId === `document:${docUuid}` &&
          args?.where?.directIdeaUuid === null &&
          args?.where?.companyUuid === companyUuid &&
          args?.where?.agentUuid === agentUuid,
      ),
    ).toBe(true);
    expect(result.targetConnectionUuid).toBe("conn-origin");
    expect(result.runtimeCwd).toBe("/work/doc");
    expect(mocks.resolveOrCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: `document:${docUuid}`,
        directIdeaUuid: null,
        originConnectionUuid: "conn-origin",
      }),
    );
  });

  it.each([
    "document_workflow_implementation_started",
    "document_workflow_proposal_rejected",
  ])("narrows a multi-connection %s wake instead of dropping it as proposal review", async (action) => {
    mocks.listConnections.mockResolvedValue([
      conn("conn-1", "host-a", "/work/a"),
      conn("conn-2", "host-b", "/work/b"),
    ]);
    const result = await createTurnAndResolveTarget(ctx({ action }));
    expect(result.turn?.status).toBe("pending");
    expect(result.suppressWake).toBe(false);
    expect(result.targetConnectionUuid).toBe("conn-1");
    expect(mocks.createPendingTurn).toHaveBeenCalledTimes(1);
  });

  it("explicitly stays notify-only when the assigned agent has no online connection", async () => {
    mocks.listConnections.mockResolvedValue([]);
    const result = await createTurnAndResolveTarget(ctx());
    expect(result.turn).toBeNull();
    expect(result.targetConnectionUuid).toBeNull();
    expect(result.suppressWake).toBe(false);
    expect(mocks.createPendingTurn).not.toHaveBeenCalled();
  });
});
