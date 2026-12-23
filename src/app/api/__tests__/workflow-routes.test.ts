import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api-handler";
import type { AgentAuthContext, AuthContext } from "@/types/auth";

const state = vi.hoisted(() => ({
  auth: null as AuthContext | null,
  levels: new Map<string, string>(),
  accessCalls: [] as Array<{ projectUuid: string; min: string }>,
  entityCalls: [] as Array<{ entityType: string; entityUuid: string; min: string }>,
}));

const workflowService = vi.hoisted(() => ({
  getEffectiveWorkflow: vi.fn(),
  serializeEffectiveWorkflow: vi.fn(),
  materializeProjectWorkflowOverride: vi.fn(),
  resetProjectWorkflowToTemplate: vi.fn(),
  getProjectWorkflowResetPlan: vi.fn(async () => ({ columns: [], templateError: null, canReset: true })),
  createProjectWorkflowStatus: vi.fn(),
  updateProjectWorkflowStatus: vi.fn(),
  deleteProjectWorkflowStatus: vi.fn(),
  replaceProjectWorkflowTransitions: vi.fn(),
  upsertProjectWorkflowStatusBinding: vi.fn(),
  deleteProjectWorkflowStatusBinding: vi.fn(),
}));
const transitionService = vi.hoisted(() => ({
  transitionTaskWorkflow: vi.fn(),
  resumeWorkflowAutomation: vi.fn(),
}));
const taskService = vi.hoisted(() => ({ getTaskByUuid: vi.fn() }));

vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuthContext: vi.fn(async () => state.auth),
}));

vi.mock("@/services/project-access.service", () => ({
  requireProjectAccess: vi.fn(async (auth: AuthContext, projectUuid: string, min: string) => {
    state.accessCalls.push({ projectUuid, min });
    const level = state.levels.get(`${auth.companyUuid}:${projectUuid}:${auth.actorUuid}`) ?? "none";
    if (level === "none") throw new ApiError("NOT_FOUND", "Project not found", 404);
    const rank: Record<string, number> = { none: 0, viewer: 1, editor: 2, admin: 3 };
    if (rank[level] < rank[min]) throw new ApiError("FORBIDDEN", "Insufficient project access", 403);
    return { uuid: projectUuid, accessLevel: level };
  }),
  requireEntityAccess: vi.fn(async (auth: AuthContext, entityType: string, entityUuid: string, min: string) => {
    state.entityCalls.push({ entityType, entityUuid, min });
    const projectUuid = entityUuid === "task-1" ? "pr-1" : "missing";
    const level = state.levels.get(`${auth.companyUuid}:${projectUuid}:${auth.actorUuid}`) ?? "none";
    if (level === "none") throw new ApiError("NOT_FOUND", "Task not found", 404);
    const rank: Record<string, number> = { none: 0, viewer: 1, editor: 2, admin: 3 };
    if (rank[level] < rank[min]) throw new ApiError("FORBIDDEN", "Insufficient project access", 403);
    return { projectUuid, accessLevel: level };
  }),
  canActorAccessProject: vi.fn(async () => true),
}));

vi.mock("@/services/workflow.service", () => workflowService);
vi.mock("@/services/task.service", () => taskService);
vi.mock("@/services/workflow-transition.service", () => ({
  WORKFLOW_ACTOR_KINDS: ["human", "assignee_agent", "workflow_agent", "system"],
  WORKFLOW_TRANSITION_SOURCES: ["board", "task_api", "mcp", "automation", "migration"],
  transitionTaskWorkflow: transitionService.transitionTaskWorkflow,
  resumeWorkflowAutomation: transitionService.resumeWorkflowAutomation,
  WorkflowTransitionError: class WorkflowTransitionError extends ApiError {
    constructor(code: string, message: string, status = 409, details?: unknown) {
      super(code, message, status, details);
    }
  },
}));

import * as workflowRoute from "@/app/api/projects/[uuid]/workflow/route";
import * as overrideRoute from "@/app/api/projects/[uuid]/workflow/override/route";
import * as resetRoute from "@/app/api/projects/[uuid]/workflow/reset/route";
import * as statusesRoute from "@/app/api/projects/[uuid]/workflow/statuses/route";
import * as statusRoute from "@/app/api/projects/[uuid]/workflow/statuses/[statusUuid]/route";
import * as transitionsRoute from "@/app/api/projects/[uuid]/workflow/transitions/route";
import * as bindingRoute from "@/app/api/projects/[uuid]/workflow/statuses/[statusUuid]/agent-binding/route";
import * as taskTransitionRoute from "@/app/api/tasks/[uuid]/workflow-transitions/route";
import * as resumeRoute from "@/app/api/tasks/[uuid]/workflow-automation/resume/route";

const user = (uuid: string, companyUuid = "co-1"): AuthContext => ({ type: "user", actorUuid: uuid, companyUuid });
const agent = (uuid: string, permissions: string[], companyUuid = "co-1"): AgentAuthContext => ({
  type: "agent", actorUuid: uuid, companyUuid, roles: ["developer_agent"], permissions: permissions as AgentAuthContext["permissions"], agentName: "Test Agent",
});
function request(method: string, url: string, body?: unknown) {
  return new NextRequest(`http://localhost${url}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
}
function params<T extends Record<string, string>>(values: T) {
  return { params: Promise.resolve(values) };
}
async function json(response: Response) {
  return response.json() as Promise<Record<string, unknown>>;
}

beforeEach(() => {
  vi.clearAllMocks();
  state.auth = user("u-editor");
  state.levels = new Map([
    ["co-1:pr-1:u-editor", "editor"],
    ["co-1:pr-1:u-viewer", "viewer"],
    ["co-1:pr-1:agent-1", "editor"],
  ]);
  state.accessCalls = [];
  state.entityCalls = [];
  workflowService.serializeEffectiveWorkflow.mockImplementation((value) => value);
  workflowService.getEffectiveWorkflow.mockResolvedValue({ mode: "inherit", statuses: [], adjacency: {} });
  workflowService.materializeProjectWorkflowOverride.mockResolvedValue({ remapped: true });
  workflowService.resetProjectWorkflowToTemplate.mockResolvedValue({ reset: true });
  workflowService.createProjectWorkflowStatus.mockResolvedValue({ status: { uuid: "st-new" } });
  workflowService.updateProjectWorkflowStatus.mockResolvedValue({ status: { uuid: "st-1" } });
  workflowService.deleteProjectWorkflowStatus.mockResolvedValue({ deletedUuid: "st-1" });
  workflowService.replaceProjectWorkflowTransitions.mockResolvedValue({ transitionCount: 1 });
  workflowService.upsertProjectWorkflowStatusBinding.mockResolvedValue({ binding: { uuid: "binding-1" } });
  workflowService.deleteProjectWorkflowStatusBinding.mockResolvedValue({ deleted: 1 });
  taskService.getTaskByUuid.mockResolvedValue({ uuid: "task-1", projectUuid: "pr-1", status: "in_progress" });
  transitionService.transitionTaskWorkflow.mockResolvedValue({ ok: true, taskUuid: "task-1" });
  transitionService.resumeWorkflowAutomation.mockResolvedValue({ consecutiveAutomatedCount: 0, pausedAt: null });
});

describe("effective workflow REST read access", () => {
  it("returns the effective workflow to a project viewer", async () => {
    state.auth = user("u-viewer");
    const response = await workflowRoute.GET(request("GET", "/api/projects/pr-1/workflow"), params({ uuid: "pr-1" }));

    expect(response.status).toBe(200);
    expect((await json(response)).data).toMatchObject({ workflow: { mode: "inherit" } });
    expect(state.accessCalls).toEqual([{ projectUuid: "pr-1", min: "viewer" }]);
  });

  it("preserves private-project isolation as 404 for non-members", async () => {
    state.auth = user("u-outsider");
    const response = await workflowRoute.GET(request("GET", "/api/projects/pr-1/workflow"), params({ uuid: "pr-1" }));
    expect(response.status).toBe(404);
  });

  it("rejects unauthenticated reads", async () => {
    state.auth = null;
    const response = await workflowRoute.GET(request("GET", "/api/projects/pr-1/workflow"), params({ uuid: "pr-1" }));
    expect(response.status).toBe(401);
  });
});

describe("project workflow mutation access", () => {
  const mutations: Array<[string, (body?: unknown) => Promise<Response>]> = [
    ["PUT override", (body) => overrideRoute.PUT(request("PUT", "/api/projects/pr-1/workflow/override", body ?? { automationMode: "agent_handoff" }), params({ uuid: "pr-1" }))],
    ["GET reset preview", () => resetRoute.GET(request("GET", "/api/projects/pr-1/workflow/reset"), params({ uuid: "pr-1" }))],
    ["POST reset", (body) => resetRoute.POST(request("POST", "/api/projects/pr-1/workflow/reset", body ?? { confirm: true, migrationMap: {} }), params({ uuid: "pr-1" }))],
    ["POST status", (body) => statusesRoute.POST(request("POST", "/api/projects/pr-1/workflow/statuses", body ?? { key: "review", label: "Review", lifecycleCategory: "verification" }), params({ uuid: "pr-1" }))],
    ["PATCH status", (body) => statusRoute.PATCH(request("PATCH", "/api/projects/pr-1/workflow/statuses/st-1", body ?? { label: "Renamed" }), params({ uuid: "pr-1", statusUuid: "st-1" }))],
    ["DELETE status", () => statusRoute.DELETE(request("DELETE", "/api/projects/pr-1/workflow/statuses/st-1", {}), params({ uuid: "pr-1", statusUuid: "st-1" }))],
    ["PUT transitions", (body) => transitionsRoute.PUT(request("PUT", "/api/projects/pr-1/workflow/transitions", body ?? { transitions: [{ fromStatusKey: "todo", toStatusKey: "in_progress" }] }), params({ uuid: "pr-1" }))],
    ["PUT binding", (body) => bindingRoute.PUT(request("PUT", "/api/projects/pr-1/workflow/statuses/st-1/agent-binding", body ?? { primaryAgentUuid: "agent-1" }), params({ uuid: "pr-1", statusUuid: "st-1" }))],
    ["DELETE binding", () => bindingRoute.DELETE(request("DELETE", "/api/projects/pr-1/workflow/statuses/st-1/agent-binding"), params({ uuid: "pr-1", statusUuid: "st-1" }))],
  ];

  it.each(mutations)("denies %s to a viewer with 403", async (_name, invoke) => {
    state.auth = user("u-viewer");
    const response = await invoke();
    expect(response.status).toBe(403);
  });

  it.each(mutations)("preserves private isolation for %s as 404", async (_name, invoke) => {
    state.auth = user("u-outsider");
    const response = await invoke();
    expect(response.status).toBe(404);
  });

  it("allows an editor to materialize/update override settings", async () => {
    const response = await overrideRoute.PUT(
      request("PUT", "/api/projects/pr-1/workflow/override", { automationMode: "agent_handoff", automationMaxConsecutive: 5 }),
      params({ uuid: "pr-1" }),
    );
    expect(response.status).toBe(200);
    expect(workflowService.materializeProjectWorkflowOverride).toHaveBeenCalledWith(
      "co-1", "pr-1", { automationMode: "agent_handoff", automationMaxConsecutive: 5 },
      { actorType: "user", actorUuid: "u-editor" },
    );
  });

  it("rejects reset without explicit confirmation", async () => {
    const response = await resetRoute.POST(
      request("POST", "/api/projects/pr-1/workflow/reset", { migrationMap: {} }),
      params({ uuid: "pr-1" }),
    );
    expect(response.status).toBe(400);
    expect(workflowService.resetProjectWorkflowToTemplate).not.toHaveBeenCalled();
  });

  it("rejects even write-permitted agents on configuration mutations because configuration is human-only", async () => {
    state.auth = agent("agent-1", ["project:write"]);
    const response = await overrideRoute.PUT(
      request("PUT", "/api/projects/pr-1/workflow/override", {}),
      params({ uuid: "pr-1" }),
    );
    expect(response.status).toBe(403);
    expect(workflowService.materializeProjectWorkflowOverride).not.toHaveBeenCalled();
  });
});

describe("task workflow transition REST endpoint", () => {
  it("executes through the service with stale-source and force inputs", async () => {
    const response = await taskTransitionRoute.POST(
      request("POST", "/api/tasks/task-1/workflow-transitions", {
        targetStatusUuid: "st-verify",
        transitionUuid: "tr-submit",
        expectedWorkflowStatusUuid: "st-progress",
        force: true,
        source: "board",
      }),
      params({ uuid: "task-1" }),
    );

    expect(response.status).toBe(200);
    expect(transitionService.transitionTaskWorkflow).toHaveBeenCalledWith(expect.objectContaining({
      companyUuid: "co-1",
      projectUuid: "pr-1",
      taskUuid: "task-1",
      targetStatusUuid: "st-verify",
      transitionUuid: "tr-submit",
      expectedWorkflowStatusUuid: "st-progress",
      actorType: "user",
      actorUuid: "u-editor",
      actorKind: "human",
      force: true,
      source: "board",
    }));
    expect(state.entityCalls).toEqual([{ entityType: "task", entityUuid: "task-1", min: "editor" }]);
  });

  it("maps workflow domain errors through their exact code/status", async () => {
    transitionService.transitionTaskWorkflow.mockRejectedValue(
      new (class extends ApiError {})( "stale_source", "stale", 409),
    );
    const response = await taskTransitionRoute.POST(
      request("POST", "/api/tasks/task-1/workflow-transitions", { targetStatusUuid: "st-verify" }),
      params({ uuid: "task-1" }),
    );
    expect(response.status).toBe(409);
    expect(await json(response)).toMatchObject({ error: { code: "stale_source" } });
  });

  it("rejects workflow transition agents without task:write", async () => {
    state.auth = agent("agent-1", ["task:read"]);
    const response = await taskTransitionRoute.POST(
      request("POST", "/api/tasks/task-1/workflow-transitions", { targetStatusUuid: "st-verify" }),
      params({ uuid: "task-1" }),
    );
    expect(response.status).toBe(403);
    expect(transitionService.transitionTaskWorkflow).not.toHaveBeenCalled();
  });

  it("lets a task-write agent reach workflow authorization with only project viewer access", async () => {
    state.auth = agent("agent-1", ["task:write"]);
    state.levels.set("co-1:pr-1:agent-1", "viewer");
    const response = await taskTransitionRoute.POST(
      request("POST", "/api/tasks/task-1/workflow-transitions", { targetStatusUuid: "st-verify", actorKind: "workflow_agent" }),
      params({ uuid: "task-1" }),
    );
    expect(response.status).toBe(200);
    expect(state.entityCalls).toEqual([{ entityType: "task", entityUuid: "task-1", min: "viewer" }]);
    expect(transitionService.transitionTaskWorkflow).toHaveBeenCalledWith(expect.objectContaining({
      actorType: "agent", actorUuid: "agent-1", actorKind: "workflow_agent",
    }));
  });

  it("rejects an external agent attempting to use system workflow authority", async () => {
    state.auth = agent("agent-1", ["task:write"]);
    state.levels.set("co-1:pr-1:agent-1", "viewer");
    const response = await taskTransitionRoute.POST(
      request("POST", "/api/tasks/task-1/workflow-transitions", { targetStatusUuid: "st-verify", actorKind: "system" }),
      params({ uuid: "task-1" }),
    );

    expect(response.status).toBe(403);
    expect(transitionService.transitionTaskWorkflow).not.toHaveBeenCalled();
  });

  it("rejects external migration provenance because migration execution is internal", async () => {
    const response = await taskTransitionRoute.POST(
      request("POST", "/api/tasks/task-1/workflow-transitions", { targetStatusUuid: "st-verify", source: "migration" }),
      params({ uuid: "task-1" }),
    );

    expect(response.status).toBe(403);
    expect(transitionService.transitionTaskWorkflow).not.toHaveBeenCalled();
  });

  it("denies transition execution to viewers even though the endpoint is project-scoped", async () => {
    state.auth = user("u-viewer");
    const response = await taskTransitionRoute.POST(
      request("POST", "/api/tasks/task-1/workflow-transitions", { targetStatusUuid: "st-verify" }),
      params({ uuid: "task-1" }),
    );
    expect(response.status).toBe(403);
  });
});

describe("workflow automation resume endpoint", () => {
  it("allows a human project editor to resume and resets circuit state", async () => {
    const response = await resumeRoute.POST(
      request("POST", "/api/tasks/task-1/workflow-automation/resume", {}),
      params({ uuid: "task-1" }),
    );
    expect(response.status).toBe(200);
    expect(transitionService.resumeWorkflowAutomation).toHaveBeenCalledWith({
      companyUuid: "co-1", projectUuid: "pr-1", taskUuid: "task-1", actorType: "user", actorUuid: "u-editor",
    });
  });

  it("rejects agents even when they have project access", async () => {
    state.auth = agent("agent-1", ["task:write", "project:write"]);
    const response = await resumeRoute.POST(
      request("POST", "/api/tasks/task-1/workflow-automation/resume", {}),
      params({ uuid: "task-1" }),
    );
    expect(response.status).toBe(403);
    expect(transitionService.resumeWorkflowAutomation).not.toHaveBeenCalled();
  });
});
