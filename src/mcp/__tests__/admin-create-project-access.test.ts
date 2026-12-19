// chorus_admin_create_project: the agent's owner becomes the creator/admin,
// and private creation is refused for ownerless agents.
import { vi, describe, it, expect, beforeEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const mockProjectService = vi.hoisted(() => ({ createProject: vi.fn() }));
vi.mock("@/services/project.service", () => mockProjectService);
vi.mock("@/services/proposal.service", () => ({}));
vi.mock("@/services/task.service", () => ({}));
vi.mock("@/services/idea.service", () => ({}));
vi.mock("@/services/document.service", () => ({}));
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn() }));
vi.mock("@/services/project-group.service", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

type ToolHandler = (params: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;
const toolHandlers: Record<string, ToolHandler> = {};
type InputSchema = {
  shape?: Record<string, unknown>;
  safeParse: (v: unknown) => { success: boolean; data?: Record<string, unknown> };
};
const toolConfigs: Record<string, { inputSchema?: InputSchema }> = {};
const fakeMcpServer = {
  registerTool: (name: string, meta: { inputSchema?: InputSchema }, handler: ToolHandler) => {
    toolHandlers[name] = handler;
    toolConfigs[name] = meta;
  },
};

import type { AgentAuthContext } from "@/types/auth";
import { registerAdminTools } from "@/mcp/tools/admin";

function register(ownerUuid?: string) {
  for (const k of Object.keys(toolHandlers)) delete toolHandlers[k];
  const auth: AgentAuthContext = {
    type: "agent",
    companyUuid: "company-1",
    actorUuid: "agent-1",
    ownerUuid,
    roles: ["admin_agent"],
    permissions: ["project:write"] as AgentAuthContext["permissions"],
    agentName: "admin",
  };
  registerAdminTools(fakeMcpServer as unknown as Parameters<typeof registerAdminTools>[0], auth);
}

describe("chorus_admin_create_project — access control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockProjectService.createProject.mockResolvedValue({ uuid: "p-1", name: "N", groupUuid: null });
  });

  it("records the agent's owner and lets the service choose default visibility", async () => {
    register("owner-1");
    const res = await toolHandlers.chorus_admin_create_project({ name: "N" });
    expect(res.isError).toBeUndefined();
    expect(mockProjectService.createProject).toHaveBeenCalledWith(expect.objectContaining({
      visibility: undefined,
      createdByUuid: "owner-1",
      actor: { type: "agent", uuid: "agent-1" },
    }));
  });

  it("keeps omitted visibility undefined for a private-group child", async () => {
    register("owner-1");
    await toolHandlers.chorus_admin_create_project({ name: "N", groupUuid: "private-group" });
    expect(mockProjectService.createProject).toHaveBeenCalledWith(expect.objectContaining({
      groupUuid: "private-group", visibility: undefined,
      auth: expect.objectContaining({ ownerUuid: "owner-1" }),
    }));
  });

  it("passes private visibility through", async () => {
    register("owner-1");
    await toolHandlers.chorus_admin_create_project({ name: "N", visibility: "private" });
    expect(mockProjectService.createProject).toHaveBeenCalledWith(expect.objectContaining({ visibility: "private" }));
  });

  it("refuses private creation for an ownerless agent", async () => {
    register(undefined);
    const res = await toolHandlers.chorus_admin_create_project({ name: "N", visibility: "private" });
    expect(res.isError).toBe(true);
    expect(mockProjectService.createProject).not.toHaveBeenCalled();
  });

  it("removes legacy workflow fields from the schema and strips unknown keys from old payloads", async () => {
    register("owner-1");
    const schema = toolConfigs.chorus_admin_create_project.inputSchema!;
    expect(Object.keys(schema.shape ?? {})).not.toContain("documentFirstEnabled");
    expect(Object.keys(schema.shape ?? {})).not.toContain("defaultWorkflowType");

    // Measured unknown-key behavior: Zod's default object parsing strips the
    // removed keys (success=true; parsed data has only the known fields).
    const parsed = schema.safeParse({
      name: "N",
      documentFirstEnabled: "any-legacy-value",
      defaultWorkflowType: { legacy: true },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).toEqual({ name: "N" });
    expect(parsed.data).not.toHaveProperty("documentFirstEnabled");
    expect(parsed.data).not.toHaveProperty("defaultWorkflowType");

    const res = await toolHandlers.chorus_admin_create_project(parsed.data!);
    expect(res.isError).toBeUndefined();
    const createArgs = mockProjectService.createProject.mock.calls.at(-1)?.[0];
    expect(createArgs).toEqual(expect.objectContaining({ name: "N" }));
    expect(createArgs).not.toHaveProperty("documentFirstEnabled");
    expect(createArgs).not.toHaveProperty("defaultWorkflowType");
  });

  it("exposes no legacy workflow fields in MCP tools/list and strips them on tools/call", async () => {
    const auth: AgentAuthContext = {
      type: "agent",
      companyUuid: "company-1",
      actorUuid: "agent-1",
      ownerUuid: "owner-1",
      roles: ["admin_agent"],
      permissions: ["project:write"] as AgentAuthContext["permissions"],
      agentName: "admin",
    };
    const server = new McpServer({ name: "legacy-contract-test", version: "0.0.1" });
    registerAdminTools(server, auth);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "legacy-contract-client", version: "0.0.1" }, { capabilities: {} });
    await client.connect(clientTransport);
    try {
      const list = await client.listTools();
      const listed = list.tools.find((t) => t.name === "chorus_admin_create_project");
      expect(listed).toBeDefined();
      const properties = (listed!.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      expect(properties).not.toHaveProperty("documentFirstEnabled");
      expect(properties).not.toHaveProperty("defaultWorkflowType");

      const result = await client.callTool({
        name: "chorus_admin_create_project",
        arguments: {
          name: "N",
          documentFirstEnabled: false,
          defaultWorkflowType: "document_first",
        },
      });
      expect(result.isError).toBeFalsy();
      const createArgs = mockProjectService.createProject.mock.calls.at(-1)?.[0];
      expect(createArgs).toEqual(expect.objectContaining({ name: "N" }));
      expect(createArgs).not.toHaveProperty("documentFirstEnabled");
      expect(createArgs).not.toHaveProperty("defaultWorkflowType");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
