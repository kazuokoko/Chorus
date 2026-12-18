import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  access: vi.fn(),
  permission: vi.fn(),
  getOptions: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  getAuthContext: mocks.auth,
  checkAgentPermission: mocks.permission,
}));
vi.mock("@/services/project-access.service", () => ({
  requireProjectAccess: mocks.access,
}));
vi.mock("@/services/activity.service", () => ({
  getActivityFilterOptions: mocks.getOptions,
}));

import { GET } from "../route";
import { ApiError } from "@/lib/api-handler";

function request(query = "") {
  return GET(
    new NextRequest(`http://localhost/api/projects/project/activity/options${query}`),
    { params: Promise.resolve({ uuid: "project" }) },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ type: "user", actorUuid: "viewer", companyUuid: "company" });
  mocks.permission.mockReturnValue(null);
  mocks.access.mockResolvedValue({ uuid: "project" });
  mocks.getOptions.mockResolvedValue({
    actors: [{ actorType: "user", actorUuid: "u1", name: "Alice" }],
    actions: ["task_created"],
    entities: [{ uuid: "task-1", title: "Task" }],
  });
});

describe("GET /api/projects/[uuid]/activity/options", () => {
  it("returns scoped options and forwards project/company + filters", async () => {
    const response = await request(
      "?targetType=task&search=alpha&actorLimit=5&actionLimit=6&entityLimit=7",
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.data.entities).toEqual([{ uuid: "task-1", title: "Task" }]);
    expect(mocks.access).toHaveBeenCalledWith(
      { type: "user", actorUuid: "viewer", companyUuid: "company" },
      "project",
      "viewer",
    );
    expect(mocks.getOptions).toHaveBeenCalledWith({
      companyUuid: "company",
      projectUuid: "project",
      targetType: "task",
      search: "alpha",
      actorLimit: 5,
      actionLimit: 6,
      entityLimit: 7,
    });
  });

  it("supports q as an alias for search", async () => {
    await request("?q=hello");

    expect(mocks.getOptions).toHaveBeenCalledWith(
      expect.objectContaining({ search: "hello" }),
    );
  });

  it("requires authentication before any access check or query", async () => {
    mocks.auth.mockResolvedValue(null);

    const response = await request();

    expect(response.status).toBe(401);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.getOptions).not.toHaveBeenCalled();
  });

  it("does not query options when project access is denied", async () => {
    mocks.access.mockRejectedValue(new ApiError("NOT_FOUND", "Project not found", 404));

    const response = await request();

    expect(response.status).toBe(404);
    expect(mocks.getOptions).not.toHaveBeenCalled();
  });

  it("rejects an invalid targetType", async () => {
    const response = await request("?targetType=comment");

    expect(response.status).toBe(400);
    expect(mocks.getOptions).not.toHaveBeenCalled();
  });
});
