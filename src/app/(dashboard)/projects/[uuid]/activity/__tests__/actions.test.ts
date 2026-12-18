import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  deny: vi.fn(),
  getOptions: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("@/lib/auth-server", () => ({ getServerAuthContext: mocks.auth }));
vi.mock("@/lib/project-access-action", () => ({
  denyUnlessProjectAccess: mocks.deny,
}));
vi.mock("@/services/activity.service", () => ({
  getActivityFilterOptions: mocks.getOptions,
}));
vi.mock("@/lib/logger", () => ({
  default: { error: mocks.logError },
}));

import { getActivityFilterOptionsAction } from "../actions";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({
    type: "user",
    companyUuid: "company",
    actorUuid: "user-1",
  });
  mocks.deny.mockResolvedValue(null);
  mocks.getOptions.mockResolvedValue({
    actors: [],
    actions: [],
    entities: [],
  });
});

describe("getActivityFilterOptionsAction", () => {
  it("passes trusted company scope + project UUID into the service", async () => {
    const result = await getActivityFilterOptionsAction("project-1", {
      targetType: "task",
      search: "api",
      actorLimit: 10,
      actionLimit: 20,
      entityLimit: 30,
    });

    expect(result).toEqual({
      success: true,
      data: { actors: [], actions: [], entities: [] },
    });
    expect(mocks.deny).toHaveBeenCalledWith(
      { type: "user", companyUuid: "company", actorUuid: "user-1" },
      "project-1",
      "viewer",
    );
    expect(mocks.getOptions).toHaveBeenCalledWith({
      companyUuid: "company",
      projectUuid: "project-1",
      targetType: "task",
      search: "api",
      actorLimit: 10,
      actionLimit: 20,
      entityLimit: 30,
    });
  });

  it("rejects unauthenticated callers", async () => {
    mocks.auth.mockResolvedValue(null);

    await expect(getActivityFilterOptionsAction("project-1")).resolves.toEqual({
      success: false,
      error: "Unauthorized",
    });
    expect(mocks.deny).not.toHaveBeenCalled();
    expect(mocks.getOptions).not.toHaveBeenCalled();
  });

  it("returns the project-access denial without querying", async () => {
    mocks.deny.mockResolvedValue({ success: false, error: "Project not found" });

    await expect(getActivityFilterOptionsAction("project-1")).resolves.toEqual({
      success: false,
      error: "Project not found",
    });
    expect(mocks.getOptions).not.toHaveBeenCalled();
  });

  it("rejects invalid targetType without querying", async () => {
    await expect(
      getActivityFilterOptionsAction("project-1", { targetType: "comment" }),
    ).resolves.toEqual({ success: false, error: "Invalid targetType" });
    expect(mocks.getOptions).not.toHaveBeenCalled();
  });

  it("logs and returns a safe error when the service throws", async () => {
    const error = new Error("db down");
    mocks.getOptions.mockRejectedValue(error);

    await expect(getActivityFilterOptionsAction("project-1")).resolves.toEqual({
      success: false,
      error: "Failed to get activity filter options",
    });
    expect(mocks.logError).toHaveBeenCalledWith(
      { err: error },
      "Failed to get activity filter options",
    );
  });
});
