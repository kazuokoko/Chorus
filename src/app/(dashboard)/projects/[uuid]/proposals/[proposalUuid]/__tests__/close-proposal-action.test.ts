import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerAuthContext: vi.fn(),
  denyUnlessEntityAccess: vi.fn(),
  getProposalByUuid: vi.fn(),
  closeProposal: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: mocks.getServerAuthContext }));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessEntityAccess: mocks.denyUnlessEntityAccess,
  denyUnlessProjectAccess: vi.fn(async () => null),
  denyUnlessProjectOperation: vi.fn(async () => null),
}));
vi.mock("@/services/proposal.service", () => ({
  getProposalByUuid: mocks.getProposalByUuid,
  closeProposal: mocks.closeProposal,
}));
vi.mock("@/services/activity.service", () => ({ createActivity: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return { default: logger };
});

import { closeProposalAction } from "../actions";

const auth = { type: "user", companyUuid: "company-1", actorUuid: "user-1" };

describe("closeProposalAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getServerAuthContext.mockResolvedValue(auth);
    mocks.denyUnlessEntityAccess.mockResolvedValue(null);
    mocks.closeProposal.mockResolvedValue({ uuid: "proposal-1", status: "closed" });
  });

  it.each(["draft", "pending"])("accepts %s proposals and passes the trimmed note", async (status) => {
    mocks.getProposalByUuid.mockResolvedValue({
      uuid: "proposal-1",
      status,
      projectUuid: "project-1",
    });

    await expect(closeProposalAction("proposal-1", "  superseded  ")).resolves.toEqual({
      success: true,
    });

    expect(mocks.closeProposal).toHaveBeenCalledWith("proposal-1", auth.actorUuid, "superseded", "user");
    expect(mocks.revalidatePath).toHaveBeenCalled();
  });

  it.each(["approved", "closed"])("rejects %s proposals without calling the service", async (status) => {
    mocks.getProposalByUuid.mockResolvedValue({
      uuid: "proposal-1",
      status,
      projectUuid: "project-1",
    });

    const result = await closeProposalAction("proposal-1", "nope");

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/draft or pending/i);
    expect(mocks.closeProposal).not.toHaveBeenCalled();
  });

  it("still requires a non-empty reviewNote", async () => {
    mocks.getProposalByUuid.mockResolvedValue({
      uuid: "proposal-1",
      status: "draft",
      projectUuid: "project-1",
    });

    const result = await closeProposalAction("proposal-1", "   ");

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/review note is required/i);
    expect(mocks.closeProposal).not.toHaveBeenCalled();
  });
});
