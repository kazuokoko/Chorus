import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  listActive: vi.fn(),
}));

vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: mocks.auth }));
vi.mock("@/services/pixel-workspace.service", () => ({
  listActivePixelWorkspaces: mocks.listActive,
}));
vi.mock("@/lib/logger", () => ({
  default: { error: vi.fn() },
}));

import { getActivePixelWorkspacesAction } from "../actions";

describe("getActivePixelWorkspacesAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({
      type: "user",
      companyUuid: "company-1",
      actorUuid: "user-1",
    });
  });

  it("returns Unauthorized when there is no auth context (fail closed)", async () => {
    mocks.auth.mockResolvedValue(null);
    const result = await getActivePixelWorkspacesAction();
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(mocks.listActive).not.toHaveBeenCalled();
  });

  it("returns { success: true, data } with service summaries on success", async () => {
    const summaries = [
      {
        projectUuid: "proj-1",
        projectName: "Alpha",
        workers: [
          {
            sessionUuid: "sess-1",
            sessionName: "worker",
            agentUuid: "agent-1",
            agentName: "Agent One",
            checkinAt: "2026-03-13T00:00:00.000Z",
          },
        ],
        workerCount: 1,
      },
    ];
    mocks.listActive.mockResolvedValue(summaries);

    const result = await getActivePixelWorkspacesAction();

    expect(result).toEqual({ success: true, data: summaries });
  });

  it("never leaks raw Prisma rows: data is exactly the service's mapped summaries", async () => {
    // The service returns contract-shaped summaries; the action must pass
    // them through untouched and never add extra fields.
    const summary = {
      projectUuid: "proj-1",
      projectName: "Alpha",
      workers: [],
      workerCount: 0,
    };
    mocks.listActive.mockResolvedValue([summary]);

    const result = await getActivePixelWorkspacesAction();

    expect(result.success).toBe(true);
    expect(Object.keys(result.data![0]).sort()).toEqual([
      "projectName",
      "projectUuid",
      "workerCount",
      "workers",
    ]);
    expect(JSON.stringify(result)).not.toContain("companyUuid");
  });

  it("does not expose cross-company data: auth context is passed to the service, which scopes by auth.companyUuid", async () => {
    mocks.listActive.mockResolvedValue([]);
    const auth = { type: "user", companyUuid: "company-1", actorUuid: "user-1" };
    mocks.auth.mockResolvedValue(auth);

    await getActivePixelWorkspacesAction();

    expect(mocks.listActive).toHaveBeenCalledWith(auth);
  });

  it("returns a generic error (no internal details) when the service throws", async () => {
    mocks.listActive.mockRejectedValue(
      new Error("db connection string leak attempt"),
    );

    const result = await getActivePixelWorkspacesAction();

    expect(result).toEqual({
      success: false,
      error: "Failed to fetch active pixel workspaces",
    });
    expect(JSON.stringify(result)).not.toContain("leak");
  });
});