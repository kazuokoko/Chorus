import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getAuthContext: vi.fn(),
  getProposalByUuid: vi.fn(),
  closeProposal: vi.fn(),
  requireEntityAccess: vi.fn(),
}));

vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuthContext: mocks.getAuthContext,
}));
vi.mock("@/services/proposal.service", () => ({
  getProposalByUuid: mocks.getProposalByUuid,
  closeProposal: mocks.closeProposal,
}));
vi.mock("@/services/project-access.service", () => ({
  requireEntityAccess: mocks.requireEntityAccess,
}));
vi.mock("@/lib/logger", () => {
  const logger = { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn(), child: vi.fn() };
  logger.child.mockReturnValue(logger);
  return { default: logger, createRequestLogger: () => logger };
});

import { POST } from "../route";

const proposalUuid = "proposal-1";
const auth = { type: "user", companyUuid: "company-1", actorUuid: "user-1" };

function request(body: unknown) {
  return new NextRequest(`http://localhost/api/proposals/${proposalUuid}/close`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function context() {
  return { params: Promise.resolve({ uuid: proposalUuid }) };
}

describe("POST /api/proposals/[uuid]/close", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getAuthContext.mockResolvedValue(auth);
    mocks.requireEntityAccess.mockResolvedValue({});
    mocks.closeProposal.mockImplementation(async (uuid: string) => ({ uuid, status: "closed" }));
  });

  it.each(["draft", "pending"])("accepts %s proposals and passes the trimmed note", async (status) => {
    mocks.getProposalByUuid.mockResolvedValue({ uuid: proposalUuid, status, projectUuid: "project-1" });

    const response = await POST(request({ reviewNote: "  superseded  " }), context());

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ uuid: proposalUuid, status: "closed" });
    expect(mocks.closeProposal).toHaveBeenCalledWith(proposalUuid, auth.actorUuid, "superseded", "user");
  });

  it.each(["approved", "closed"])("rejects %s proposals without calling the service", async (status) => {
    mocks.getProposalByUuid.mockResolvedValue({ uuid: proposalUuid, status, projectUuid: "project-1" });

    const response = await POST(request({ reviewNote: "nope" }), context());

    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toMatch(/draft or pending/i);
    expect(mocks.closeProposal).not.toHaveBeenCalled();
  });

  it("still requires a non-empty reviewNote", async () => {
    mocks.getProposalByUuid.mockResolvedValue({ uuid: proposalUuid, status: "draft", projectUuid: "project-1" });

    const response = await POST(request({ reviewNote: "   " }), context());

    expect(response.status).toBe(422);
    expect((await response.json()).error.code).toBe("VALIDATION_ERROR");
    expect(mocks.closeProposal).not.toHaveBeenCalled();
  });
});
