import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProposalByUuid: vi.fn(),
  closeProposal: vi.fn(),
  createActivity: vi.fn(),
}));

vi.mock("@/services/proposal.service", () => ({
  getProposalByUuid: mocks.getProposalByUuid,
  closeProposal: mocks.closeProposal,
}));
vi.mock("@/services/activity.service", () => ({ createActivity: mocks.createActivity }));
vi.mock("@/services/project.service", () => ({}));
vi.mock("@/services/task.service", () => ({}));
vi.mock("@/services/idea.service", () => ({}));
vi.mock("@/services/document.service", () => ({}));
vi.mock("@/services/project-group.service", () => ({}));
vi.mock("@/services/project-group-member.service", () => ({}));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import type { AgentAuthContext } from "@/types/auth";
import { registerAdminTools } from "@/mcp/tools/admin";

type ToolHandler = (params: Record<string, unknown>) => Promise<{
  content: Array<{ type: string; text: string }>;
  isError?: boolean;
}>;
const toolHandlers: Record<string, ToolHandler> = {};
const fakeMcpServer = {
  registerTool: (name: string, _meta: unknown, handler: ToolHandler) => {
    toolHandlers[name] = handler;
  },
};

const auth: AgentAuthContext = {
  type: "agent",
  companyUuid: "company-1",
  actorUuid: "admin-1",
  ownerUuid: "owner-1",
  roles: ["admin_agent"],
  permissions: ["proposal:admin"] as AgentAuthContext["permissions"],
  agentName: "admin",
};

function register() {
  for (const key of Object.keys(toolHandlers)) delete toolHandlers[key];
  registerAdminTools(fakeMcpServer as unknown as Parameters<typeof registerAdminTools>[0], auth);
}

describe("chorus_admin_close_proposal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    register();
    mocks.closeProposal.mockImplementation(async (uuid: string) => ({ uuid, status: "closed" }));
  });

  it.each(["draft", "pending"])("accepts %s proposals and passes the trimmed note", async (status) => {
    mocks.getProposalByUuid.mockResolvedValue({
      uuid: "proposal-1",
      projectUuid: "project-1",
      status,
    });

    const result = await toolHandlers.chorus_admin_close_proposal({
      proposalUuid: "proposal-1",
      reviewNote: "  superseded  ",
    });

    expect(result.isError).toBeFalsy();
    expect(mocks.closeProposal).toHaveBeenCalledWith(
      "proposal-1",
      auth.actorUuid,
      "superseded",
      "agent",
    );
    expect(mocks.createActivity).toHaveBeenCalled();
  });

  it.each(["approved", "closed"])("rejects %s proposals without calling the service", async (status) => {
    mocks.getProposalByUuid.mockResolvedValue({
      uuid: "proposal-1",
      projectUuid: "project-1",
      status,
    });

    const result = await toolHandlers.chorus_admin_close_proposal({
      proposalUuid: "proposal-1",
      reviewNote: "nope",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/draft or pending/i);
    expect(mocks.closeProposal).not.toHaveBeenCalled();
  });

  it("still requires a non-empty reviewNote", async () => {
    mocks.getProposalByUuid.mockResolvedValue({
      uuid: "proposal-1",
      projectUuid: "project-1",
      status: "draft",
    });

    const result = await toolHandlers.chorus_admin_close_proposal({
      proposalUuid: "proposal-1",
      reviewNote: "   ",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/review note is required/i);
    expect(mocks.closeProposal).not.toHaveBeenCalled();
  });
});
