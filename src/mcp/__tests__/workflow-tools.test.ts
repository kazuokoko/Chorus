import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentAuthContext } from "@/types/auth";
import type { Permission } from "@/lib/authz/types";

const mocks = vi.hoisted(() => ({
  getTaskWorkflowForActor: vi.fn(),
  transitionTaskWorkflowAsAgent: vi.fn(),
  getSession: vi.fn(),
  heartbeatSession: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/services/workflow-agent.service", () => ({
  getTaskWorkflowForActor: mocks.getTaskWorkflowForActor,
  transitionTaskWorkflowAsAgent: mocks.transitionTaskWorkflowAsAgent,
}));
vi.mock("@/services/session.service", () => ({
  getSession: mocks.getSession,
  heartbeatSession: mocks.heartbeatSession,
}));
vi.mock("@/services/project.service", () => ({}));
vi.mock("@/services/task.service", () => ({}));
vi.mock("@/services/proposal.service", () => ({}));
vi.mock("@/services/activity.service", () => ({}));
vi.mock("@/services/checkin.service", () => ({}));
vi.mock("@/services/idea.service", () => ({}));
vi.mock("@/services/document.service", () => ({}));
vi.mock("@/services/comment.service", () => ({}));
vi.mock("@/services/assignment.service", () => ({}));
vi.mock("@/services/notification.service", () => ({}));
vi.mock("@/services/elaboration.service", () => ({}));
vi.mock("@/services/project-group.service", () => ({}));
vi.mock("@/services/mention.service", () => ({}));
vi.mock("@/services/search.service", () => ({}));
vi.mock("@/services/agent.service", () => ({ getAgentByUuid: vi.fn() }));

import { registerPublicTools } from "@/mcp/tools/public";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { WorkflowTransitionError } from "@/services/workflow-transition.service";

function makeAuth(permissions: Permission[]): AgentAuthContext {
  return {
    type: "agent",
    companyUuid: "company-1",
    actorUuid: "agent-1",
    ownerUuid: "owner-1",
    agentName: "Workflow Agent",
    roles: [],
    permissions,
  };
}

type Handler = (args: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;
type Captured = {
  config: { inputSchema?: { safeParse: (value: unknown) => { success: boolean } } };
  handler: Handler;
};

function capture(registrar: (server: never, auth: AgentAuthContext) => void, auth: AgentAuthContext) {
  const tools = new Map<string, Captured>();
  const server = {
    registerTool: (name: string, config: Captured["config"], handler: Handler) => {
      tools.set(name, { config, handler });
    },
  };
  registrar(server as never, auth);
  return tools;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("chorus_get_task_workflow MCP surface", () => {
  it("is publicly registered but enforces task:read at call time", async () => {
    const tools = capture(registerPublicTools, makeAuth([]));
    const tool = tools.get("chorus_get_task_workflow");
    expect(tool).toBeDefined();

    const result = await tool!.handler({ taskUuid: "task-1" });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Missing agent capability: task:read");
    expect(mocks.getTaskWorkflowForActor).not.toHaveBeenCalled();
  });

  it("passes the company-scoped task and logical agent identity to the read service", async () => {
    mocks.getTaskWorkflowForActor.mockResolvedValue({ taskUuid: "task-1", allowedTransitions: [] });
    const tools = capture(registerPublicTools, makeAuth(["task:read"]));

    const result = await tools.get("chorus_get_task_workflow")!.handler({ taskUuid: "task-1" });

    expect(mocks.getTaskWorkflowForActor).toHaveBeenCalledWith({
      companyUuid: "company-1",
      taskUuid: "task-1",
      actor: { type: "agent", uuid: "agent-1" },
    });
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({ taskUuid: "task-1", allowedTransitions: [] });
  });
});

describe("chorus_workflow_transition_task MCP surface", () => {
  it("is visible only when task:write is present", () => {
    expect(capture(registerDeveloperTools, makeAuth(["task:read"])).has("chorus_workflow_transition_task")).toBe(false);
    expect(capture(registerDeveloperTools, makeAuth(["task:write"])).has("chorus_workflow_transition_task")).toBe(true);
  });

  it("accepts an omitted target for single-edge inference and exposes explicit fan-out/stale-source inputs", () => {
    const tool = capture(registerDeveloperTools, makeAuth(["task:write"])).get("chorus_workflow_transition_task")!;
    expect(tool.config.inputSchema?.safeParse({ taskUuid: "task-1" }).success).toBe(true);
    expect(tool.config.inputSchema?.safeParse({
      taskUuid: "task-1",
      targetStatusUuid: "status-2",
      transitionUuid: "transition-1",
      expectedWorkflowStatusUuid: "status-1",
    }).success).toBe(true);
  });

  it("delegates exact transition inputs and session attribution to the scoped service", async () => {
    mocks.getSession.mockResolvedValue({ uuid: "session-1", agentUuid: "agent-1", name: "worker" });
    mocks.transitionTaskWorkflowAsAgent.mockResolvedValue({ ok: true, transitionUuid: "tr-1" });
    const tool = capture(registerDeveloperTools, makeAuth(["task:write"])).get("chorus_workflow_transition_task")!;

    const result = await tool.handler({
      taskUuid: "task-1",
      targetStatusUuid: "status-2",
      transitionUuid: "tr-1",
      expectedWorkflowStatusUuid: "status-1",
      sessionUuid: "session-1",
    });

    expect(mocks.heartbeatSession).toHaveBeenCalledWith("company-1", "session-1");
    expect(mocks.transitionTaskWorkflowAsAgent).toHaveBeenCalledWith({
      companyUuid: "company-1",
      taskUuid: "task-1",
      actorUuid: "agent-1",
      targetStatusUuid: "status-2",
      transitionUuid: "tr-1",
      expectedWorkflowStatusUuid: "status-1",
      sessionUuid: "session-1",
      sessionName: "worker",
    });
    expect(JSON.parse(result.content[0].text)).toEqual({ ok: true, transitionUuid: "tr-1" });
  });

  it("returns distinguishable workflow rejection codes as tool errors", async () => {
    mocks.transitionTaskWorkflowAsAgent.mockRejectedValue(
      new WorkflowTransitionError("stale_source", "Task workflow status changed", 409),
    );
    const tool = capture(registerDeveloperTools, makeAuth(["task:write"])).get("chorus_workflow_transition_task")!;

    const result = await tool.handler({ taskUuid: "task-1" });

    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0].text)).toMatchObject({ code: "stale_source" });
  });
});
