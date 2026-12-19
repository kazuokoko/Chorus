// MCP permission / registration map + handler contract coverage for document-first tools.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { AgentAuthContext } from "@/types/auth";
import type { Permission } from "@/lib/authz/types";

const mocks = vi.hoisted(() => {
  const db = {
    projects: [] as { uuid: string; companyUuid: string; name: string; visibility: string }[],
    members: [] as { projectUuid: string; userUuid: string; companyUuid: string; role: string }[],
    entities: {} as Record<string, { uuid: string; companyUuid: string; projectUuid: string }[]>,
  };
  return {
    db,
    projectExists: vi.fn(async () => true),
    createProposal: vi.fn(async () => ({
      uuid: "proposal-new",
      title: "Linked Proposal",
      status: "draft",
    })),
    createReferences: vi.fn(async () => ({ errors: [] })),
    startDocumentWorkflow: vi.fn(async (_params: Record<string, unknown>) => ({ uuid: "run-new", status: "surveying" })),
    recordDocumentSurvey: vi.fn(async () => ({ uuid: "run-1", status: "surveying" })),
    submitDocumentSurvey: vi.fn(async () => ({ uuid: "run-1", status: "survey_review" })),
    startDocumentWorkflowElaboration: vi.fn(async () => ({ uuid: "round-1", status: "pending_answers" })),
    getDocumentWorkflowRun: vi.fn(async (): Promise<unknown> => ({ uuid: "run-1", status: "surveying" })),
    getCurrentDocumentWorkflowRun: vi.fn(async () => ({ uuid: "run-1", status: "surveying" })),
    getDocumentWorkflowElaboration: vi.fn(async () => ({ runUuid: "run-1", rounds: [] })),
  };
});

const mockPrisma = vi.hoisted(() => ({}) as Record<string, unknown>);
vi.mock("@/lib/prisma", () => ({ prisma: mockPrisma }));

const entityFinder = (type: string) => ({
  findFirst: vi.fn(async ({ where }: { where: { uuid: string; companyUuid: string } }) => {
    const e = (mocks.db.entities[type] ?? []).find(
      (x) => x.uuid === where.uuid && x.companyUuid === where.companyUuid,
    );
    return e ? { projectUuid: e.projectUuid } : null;
  }),
});

Object.assign(mockPrisma, {
  project: {
    findFirst: vi.fn(async ({ where }: { where: { uuid: string; companyUuid: string } }) => {
      const p = mocks.db.projects.find((x) => x.uuid === where.uuid && x.companyUuid === where.companyUuid);
      return p ? { ...p } : null;
    }),
  },
  projectMember: {
    findUnique: vi.fn(
      async ({
        where,
      }: {
        where: { companyUuid: string; projectUuid_userUuid: { projectUuid: string; userUuid: string } };
      }) => {
        const k = where.projectUuid_userUuid;
        const m = mocks.db.members.find(
          (x) =>
            x.companyUuid === where.companyUuid &&
            x.projectUuid === k.projectUuid &&
            x.userUuid === k.userUuid,
        );
        return m ? { role: m.role } : null;
      },
    ),
    findFirst: vi.fn(async () => null),
  },
  user: {
    findFirst: vi.fn(async ({ where }: { where: { companyUuid: string } }) =>
      where.companyUuid === "company-1" ? { uuid: "u-first" } : null,
    ),
  },
  documentWorkflowRun: entityFinder("document_workflow_run"),
  document: entityFinder("document"),
  idea: entityFinder("idea"),
  task: entityFinder("task"),
  proposal: entityFinder("proposal"),
  comment: { findFirst: vi.fn(async () => null) },
});

vi.mock("@/services/project.service", () => ({
  projectExists: mocks.projectExists,
}));
vi.mock("@/services/proposal.service", () => ({
  createProposal: mocks.createProposal,
  checkIdeasAssignee: vi.fn(async () => ({ valid: true })),
  checkIdeasAvailability: vi.fn(async () => ({ available: true, usedIdeas: [] })),
  validateProposal: vi.fn(),
}));
vi.mock("@/services/reference-artifact.service", () => ({
  REFERENCE_TYPES: ["docs", "repo", "issue_pr", "paper_blog"],
  REFERENCE_TARGET_TYPES: ["proposal", "task", "idea"],
  createReferences: mocks.createReferences,
}));
vi.mock("@/services/document-workflow.service", () => ({
  startDocumentWorkflow: mocks.startDocumentWorkflow,
  recordDocumentSurvey: mocks.recordDocumentSurvey,
  submitDocumentSurvey: mocks.submitDocumentSurvey,
  startDocumentWorkflowElaboration: mocks.startDocumentWorkflowElaboration,
  getDocumentWorkflowRun: mocks.getDocumentWorkflowRun,
  getCurrentDocumentWorkflowRun: mocks.getCurrentDocumentWorkflowRun,
  getDocumentWorkflowElaboration: mocks.getDocumentWorkflowElaboration,
}));
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn() }));
vi.mock("@/services/document.service", () => ({}));
vi.mock("@/services/idea.service", () => ({}));
vi.mock("@/services/task.service", () => ({}));
vi.mock("@/services/elaboration.service", () => ({}));
vi.mock("@/services/comment.service", () => ({}));
vi.mock("@/services/session.service", () => ({}));
vi.mock("@/services/checkin.service", () => ({}));
vi.mock("@/services/assignment.service", () => ({}));
vi.mock("@/services/notification.service", () => ({}));
vi.mock("@/services/project-group.service", () => ({}));
vi.mock("@/services/project-group-member.service", () => ({ listGroupMembers: vi.fn(async () => ({})) }));
vi.mock("@/services/mention.service", () => ({}));
vi.mock("@/services/search.service", () => ({}));
vi.mock("@/services/agent.service", () => ({ getAgentByUuid: vi.fn(async () => null) }));
vi.mock("@/services/user.service", () => ({ getUserByUuid: vi.fn(async () => null) }));

import { registerPmTools } from "@/mcp/tools/pm";
import { registerPublicTools } from "@/mcp/tools/public";
import { registerDeveloperTools } from "@/mcp/tools/developer";
import { registerAdminTools } from "@/mcp/tools/admin";
import {
  TOOL_PERMISSIONS,
  TOOL_PROJECT_ACCESS_OVERRIDES,
  TOOL_READ_PERMISSIONS,
  getToolProjectAccessPolicy,
} from "@/mcp/tools/permission-map";
import { McpResourceNotFoundError, authorizeToolProjectAccess } from "@/mcp/tools/project-access";

const NEW_WRITE_TOOLS = [
  "chorus_pm_start_document_workflow",
  "chorus_pm_update_document_workflow_survey",
  "chorus_pm_submit_document_survey",
  "chorus_pm_start_document_workflow_elaboration",
] as const;
const NEW_READ_TOOLS = [
  "chorus_get_document_workflow",
  "chorus_get_document_workflow_elaboration",
] as const;

function makeAuth(permissions: Permission[], ownerUuid = "u-editor"): AgentAuthContext {
  return {
    type: "agent",
    companyUuid: "company-1",
    actorUuid: "agent-1",
    ownerUuid,
    agentName: "Test Agent",
    roles: [],
    permissions,
  };
}

type CapturedTool = {
  config: {
    inputSchema?: {
      shape?: Record<string, unknown>;
      safeParse: (v: unknown) => { success: boolean; data?: Record<string, unknown> };
    };
  };
  handler: (args: Record<string, unknown>) => Promise<{
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  }>;
};

function captureTools(auth: AgentAuthContext): Map<string, CapturedTool> {
  const tools = new Map<string, CapturedTool>();
  const server = {
    registerTool: (name: string, config: CapturedTool["config"], handler: CapturedTool["handler"]) => {
      tools.set(name, { config, handler });
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerPublicTools(server as any, auth);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerPmTools(server as any, auth);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerDeveloperTools(server as any, auth);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerAdminTools(server as any, auth);
  return tools;
}

function registeredGatedNames(permissions: Permission[]): Set<string> {
  const tools = captureTools(makeAuth(permissions));
  const gated = new Set(Object.keys(TOOL_PERMISSIONS));
  return new Set([...tools.keys()].filter((name) => gated.has(name)));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.projectExists.mockResolvedValue(true);
  mocks.createProposal.mockResolvedValue({ uuid: "proposal-new", title: "Linked Proposal", status: "draft" });
  mocks.createReferences.mockResolvedValue({ errors: [] });
  mocks.startDocumentWorkflow.mockResolvedValue({ uuid: "run-new", status: "surveying" });
  mocks.recordDocumentSurvey.mockResolvedValue({ uuid: "run-1", status: "surveying" });
  mocks.submitDocumentSurvey.mockResolvedValue({ uuid: "run-1", status: "survey_review" });
  mocks.startDocumentWorkflowElaboration.mockResolvedValue({ uuid: "round-1", status: "pending_answers" });
  mocks.getDocumentWorkflowRun.mockResolvedValue({ uuid: "run-1", status: "surveying" });
  mocks.getCurrentDocumentWorkflowRun.mockResolvedValue({ uuid: "run-1", status: "surveying" });
  mocks.getDocumentWorkflowElaboration.mockResolvedValue({ runUuid: "run-1", rounds: [] });

  mocks.db.projects = [
    { uuid: "proj-pub", companyUuid: "company-1", name: "Public", visibility: "public" },
    { uuid: "proj-priv", companyUuid: "company-1", name: "Private", visibility: "private" },
  ];
  mocks.db.members = [
    { projectUuid: "proj-priv", userUuid: "u-editor", companyUuid: "company-1", role: "editor" },
  ];
  mocks.db.entities = {
    document: [
      { uuid: "doc-pub", companyUuid: "company-1", projectUuid: "proj-pub" },
      { uuid: "doc-priv", companyUuid: "company-1", projectUuid: "proj-priv" },
    ],
    document_workflow_run: [
      { uuid: "run-pub", companyUuid: "company-1", projectUuid: "proj-pub" },
      { uuid: "run-priv", companyUuid: "company-1", projectUuid: "proj-priv" },
    ],
  };
});

describe("document-first MCP permission map", () => {
  it("maps each new write tool to exactly document:write and read tools to document:read", () => {
    for (const tool of NEW_WRITE_TOOLS) {
      expect(TOOL_PERMISSIONS[tool as keyof typeof TOOL_PERMISSIONS]).toBe("document:write");
    }
    for (const tool of NEW_READ_TOOLS) {
      expect(TOOL_READ_PERMISSIONS[tool]).toBe("document:read");
      expect(TOOL_PROJECT_ACCESS_OVERRIDES[tool as keyof typeof TOOL_PROJECT_ACCESS_OVERRIDES]).toEqual({
        scope: "resource",
        required: "viewer",
      });
      expect(getToolProjectAccessPolicy(tool)).toEqual({ scope: "resource", required: "viewer" });
    }
    // Human-only gates are never exposed as MCP tools.
    const allToolNames = [...captureTools(makeAuth([...Object.values(TOOL_PERMISSIONS)] as Permission[])).keys()];
    for (const forbidden of [
      "chorus_approve_document_survey",
      "chorus_pm_approve_document_survey",
      "chorus_pm_request_document_survey_changes",
      "chorus_pm_cancel_document_workflow",
    ]) {
      expect(allToolNames).not.toContain(forbidden);
    }
  });

  it("registers the four write tools only when document:write is held", () => {
    const withWrite = registeredGatedNames(["document:write"]);
    for (const tool of NEW_WRITE_TOOLS) expect(withWrite.has(tool)).toBe(true);
    const workflowToolsWithWrite = [...withWrite].filter((t) => t.includes("document_workflow") || t === "chorus_pm_submit_document_survey").sort();
    expect(workflowToolsWithWrite).toEqual([...NEW_WRITE_TOOLS].sort());

    const readOnly = registeredGatedNames(["document:read"]);
    for (const tool of NEW_WRITE_TOOLS) expect(readOnly.has(tool)).toBe(false);

    const proposalOnly = registeredGatedNames(["proposal:write"]);
    for (const tool of NEW_WRITE_TOOLS) expect(proposalOnly.has(tool)).toBe(false);
  });

  it("includes the two public read tools on every permission set", () => {
    const tools = captureTools(makeAuth(["document:read"]));
    for (const tool of NEW_READ_TOOLS) expect(tools.has(tool)).toBe(true);
  });
});

describe("document-first MCP runtime capability + project access", () => {
  it("enforces document:write at runtime when linking a proposal to a workflow run", async () => {
    const auth = makeAuth(["proposal:write"]);
    const tools = captureTools(auth);
    const tool = tools.get("chorus_pm_create_proposal")!;
    expect(tool).toBeDefined();

    const denied = await tool.handler({
      projectUuid: "proj-pub",
      title: "Linked",
      inputType: "document",
      inputUuids: ["doc-pub"],
      documentWorkflowRunUuid: "run-pub",
    });
    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toMatch(/Missing agent capability: document:write/i);
    expect(mocks.createProposal).not.toHaveBeenCalled();

    const agentWithBoth = makeAuth(["proposal:write", "document:write"]);
    const toolsWithBoth = captureTools(agentWithBoth);
    const allowed = await toolsWithBoth.get("chorus_pm_create_proposal")!.handler({
      projectUuid: "proj-pub",
      title: "Linked",
      inputType: "document",
      inputUuids: ["doc-pub"],
      documentWorkflowRunUuid: "run-pub",
    });
    expect(allowed.isError).toBeUndefined();
    expect(mocks.createProposal).toHaveBeenCalledWith(
      expect.objectContaining({
        documentWorkflowRunUuid: "run-pub",
        workflowType: "document_first",
        inputType: "document",
        inputUuids: ["doc-pub"],
      }),
    );

    // Linking requires inputType=document even with document:write.
    mocks.createProposal.mockClear();
    const wrongInput = await toolsWithBoth.get("chorus_pm_create_proposal")!.handler({
      projectUuid: "proj-pub",
      title: "Linked",
      inputType: "idea",
      inputUuids: ["idea-1"],
      documentWorkflowRunUuid: "run-pub",
    });
    expect(wrongInput.isError).toBe(true);
    expect(wrongInput.content[0].text).toMatch(/requires inputType=document/i);
    expect(mocks.createProposal).not.toHaveBeenCalled();
  });

  it("rejects private-project runs as not found for non-members (MCP non-enumeration)", async () => {
    const outsider = makeAuth(["document:read", "proposal:write", "document:write"], "u-out");
    const policy = getToolProjectAccessPolicy("chorus_get_document_workflow")!;
    await expect(
      authorizeToolProjectAccess("chorus_get_document_workflow", { runUuid: "run-priv" }, outsider, policy),
    ).rejects.toBeInstanceOf(McpResourceNotFoundError);

    const createdPolicy = getToolProjectAccessPolicy("chorus_pm_create_proposal")!;
    await expect(
      authorizeToolProjectAccess(
        "chorus_pm_create_proposal",
        {
          projectUuid: "proj-pub",
          inputType: "document",
          inputUuids: ["doc-pub"],
          documentWorkflowRunUuid: "run-priv",
        },
        outsider,
        createdPolicy,
      ),
    ).rejects.toBeInstanceOf(McpResourceNotFoundError);
  });

  it("authorizes runUuid/documentWorkflowRunUuid via document_workflow_run entity resolution", async () => {
    const editor = makeAuth(["document:read"]);
    const policy = getToolProjectAccessPolicy("chorus_get_document_workflow_elaboration")!;
    const authorized = await authorizeToolProjectAccess(
      "chorus_get_document_workflow_elaboration",
      { runUuid: "run-pub" },
      editor,
      policy,
    );
    expect(authorized).toEqual([
      { entityType: "document_workflow_run", entityUuid: "run-pub", projectUuid: "proj-pub" },
    ]);

    const noCapability = makeAuth(["task:read"]);
    await expect(
      authorizeToolProjectAccess("chorus_get_document_workflow", { runUuid: "run-pub" }, noCapability, policy),
    ).rejects.toThrow(/Missing agent capability: document:read/i);
  });
});

describe("document-first MCP tool handlers", () => {
  it("start tool defaults to the calling agent and rejects assigneeType=user at the schema", async () => {
    const auth = makeAuth(["document:write"]);
    const tools = captureTools(auth);
    const tool = tools.get("chorus_pm_start_document_workflow")!;
    expect(
      tool.config.inputSchema!.safeParse({
        projectUuid: "proj-pub",
        documentUuid: "doc-pub",
        surveyScope: "document_only",
        assigneeType: "user",
      }).success,
    ).toBe(false);

    const schema = tool.config.inputSchema!;
    expect(Object.keys(schema.shape ?? {})).not.toContain("documentFirstEnabled");
    expect(Object.keys(schema.shape ?? {})).not.toContain("defaultWorkflowType");

    // Measured unknown-key behavior: the old payload still parses, but Zod
    // strips the removed legacy keys before the handler runs.
    const parsedLegacy = schema.safeParse({
      projectUuid: "proj-pub",
      documentUuid: "doc-pub",
      surveyScope: "document_only",
      documentFirstEnabled: false,
      defaultWorkflowType: "idea_first",
    });
    expect(parsedLegacy.success).toBe(true);
    expect(parsedLegacy.data).toEqual({
      projectUuid: "proj-pub",
      documentUuid: "doc-pub",
      surveyScope: "document_only",
    });

    const result = await tool.handler(parsedLegacy.data!);
    expect(result.isError).toBeUndefined();
    const startArgs = mocks.startDocumentWorkflow.mock.calls.at(-1)?.[0];
    expect(startArgs).toEqual(
      expect.objectContaining({
        companyUuid: "company-1",
        projectUuid: "proj-pub",
        documentUuid: "doc-pub",
        surveyScope: "document_only",
        assigneeType: "agent",
        assigneeUuid: "agent-1",
        createdByType: "agent",
        createdByUuid: "agent-1",
      }),
    );
    expect(startArgs).not.toHaveProperty("documentFirstEnabled");
    expect(startArgs).not.toHaveProperty("defaultWorkflowType");

    const missingInstance = await tool.handler({
      projectUuid: "proj-pub",
      documentUuid: "doc-pub",
      surveyScope: "document_only",
      assigneeType: "agent_instance",
    });
    expect(missingInstance.isError).toBe(true);
  });

  it("exposes no legacy workflow fields in MCP tools/list and strips them on tools/call", async () => {
    const server = new McpServer({ name: "legacy-contract-test", version: "0.0.1" });
    registerPmTools(server, makeAuth(["document:write"]));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "legacy-contract-client", version: "0.0.1" }, { capabilities: {} });
    await client.connect(clientTransport);
    try {
      const list = await client.listTools();
      const listed = list.tools.find((t) => t.name === "chorus_pm_start_document_workflow");
      expect(listed).toBeDefined();
      const properties = (listed!.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      expect(properties).not.toHaveProperty("documentFirstEnabled");
      expect(properties).not.toHaveProperty("defaultWorkflowType");

      const result = await client.callTool({
        name: "chorus_pm_start_document_workflow",
        arguments: {
          projectUuid: "proj-pub",
          documentUuid: "doc-pub",
          surveyScope: "document_only",
          documentFirstEnabled: false,
          defaultWorkflowType: "idea_first",
        },
      });
      expect(result.isError).toBeFalsy();
      const startArgs = mocks.startDocumentWorkflow.mock.calls.at(-1)?.[0];
      expect(startArgs).toEqual(expect.objectContaining({
        projectUuid: "proj-pub",
        documentUuid: "doc-pub",
        surveyScope: "document_only",
      }));
      expect(startArgs).not.toHaveProperty("documentFirstEnabled");
      expect(startArgs).not.toHaveProperty("defaultWorkflowType");
    } finally {
      await client.close();
      await server.close();
    }
  });

  it("survey/elaboration write tools call their services and surface service errors", async () => {
    const auth = makeAuth(["document:write"]);
    const tools = captureTools(auth);

    const updated = await tools.get("chorus_pm_update_document_workflow_survey")!.handler({
      runUuid: "run-1",
      surveyReport: "report",
    });
    expect(updated.isError).toBeUndefined();
    expect(mocks.recordDocumentSurvey).toHaveBeenCalledWith(
      expect.objectContaining({ runUuid: "run-1", actorUuid: "agent-1", surveyReport: "report" }),
    );

    const submitted = await tools.get("chorus_pm_submit_document_survey")!.handler({ runUuid: "run-1" });
    expect(submitted.isError).toBeUndefined();
    expect(mocks.submitDocumentSurvey).toHaveBeenCalledWith(
      expect.objectContaining({ runUuid: "run-1", actorUuid: "agent-1", actorType: "agent" }),
    );

    const elabor = await tools.get("chorus_pm_start_document_workflow_elaboration")!.handler({
      runUuid: "run-1",
      depth: "minimal",
      questions: [
        {
          id: "q1",
          text: "Conflict?",
          category: "scope",
          options: [
            { id: "a", label: "A" },
            { id: "b", label: "B" },
          ],
        },
      ],
    });
    expect(elabor.isError).toBeUndefined();
    expect(mocks.startDocumentWorkflowElaboration).toHaveBeenCalledWith(
      expect.objectContaining({ runUuid: "run-1", depth: "minimal", actorType: "agent" }),
    );

    mocks.submitDocumentSurvey.mockRejectedValueOnce(new Error("boom"));
    const failed = await tools.get("chorus_pm_submit_document_survey")!.handler({ runUuid: "run-1" });
    expect(failed.isError).toBe(true);
    expect(failed.content[0].text).toMatch(/Failed to submit document survey: boom/);
  });

  it("read tools route runUuid/documentUuid and report missing arguments/not-found", async () => {
    const tools = captureTools(makeAuth(["document:read"]));
    const getTool = tools.get("chorus_get_document_workflow")!;

    const byRun = await getTool.handler({ runUuid: "run-1" });
    expect(byRun.isError).toBeUndefined();
    expect(mocks.getDocumentWorkflowRun).toHaveBeenCalledWith({
      companyUuid: "company-1",
      runUuid: "run-1",
    });

    const byDoc = await getTool.handler({ documentUuid: "doc-1" });
    expect(byDoc.isError).toBeUndefined();
    expect(mocks.getCurrentDocumentWorkflowRun).toHaveBeenCalledWith({
      companyUuid: "company-1",
      documentUuid: "doc-1",
    });

    const missingArg = await getTool.handler({});
    expect(missingArg.isError).toBe(true);

    mocks.getDocumentWorkflowRun.mockResolvedValueOnce(null);
    const notFound = await getTool.handler({ runUuid: "missing" });
    expect(notFound.isError).toBe(true);
    expect(notFound.content[0].text).toMatch(/not found/i);

    const elaboration = await tools
      .get("chorus_get_document_workflow_elaboration")!
      .handler({ runUuid: "run-1" });
    expect(elaboration.isError).toBeUndefined();
    expect(mocks.getDocumentWorkflowElaboration).toHaveBeenCalledWith({
      companyUuid: "company-1",
      runUuid: "run-1",
    });
  });
});
