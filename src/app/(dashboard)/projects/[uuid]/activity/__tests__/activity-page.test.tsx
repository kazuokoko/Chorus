// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  users: vi.fn(),
  agents: vi.fn(),
  activities: vi.fn(),
  options: vi.fn(),
  access: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findMany: mocks.users }, agent: { findMany: mocks.agents } } }));
vi.mock("@/services/activity.service", () => ({
  listActivities: mocks.activities,
  getActivityFilterOptions: mocks.options,
}));
vi.mock("../../access-guard", () => ({ requireProjectPageAccess: mocks.access }));
vi.mock("@/components/formatted-date-time", () => ({ FormattedDateTime: () => null }));
vi.mock("@/components/user-identity-avatar", () => ({
  UserIdentityAvatar: () => null,
}));
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("../actions", () => ({
  getActivityFilterOptionsAction: vi.fn().mockResolvedValue({
    success: true,
    data: { actors: [], actions: [], entities: [] },
  }),
}));

import ActivityPage from "../page";

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ auth: { companyUuid: "company", actorUuid: "viewer" } });
  mocks.users.mockResolvedValue([]);
  mocks.agents.mockResolvedValue([]);
  mocks.options.mockResolvedValue({ actors: [], actions: [], entities: [] });
});

function renderPage(searchParams: Record<string, string | string[] | undefined> = {}) {
  return ActivityPage({
    params: Promise.resolve({ uuid: "project-1" }),
    searchParams: Promise.resolve(searchParams),
  });
}

describe("ActivityPage filters and pagination", () => {
  it("trims filters, ignores whitespace-only dates, and calls the filtered service query", async () => {
    mocks.activities.mockResolvedValue({ activities: [], total: 120 });

    render(await renderPage({
      page: " 2 ",
      actorType: " agent ",
      actorUuid: " agent-1 ",
      targetType: " task ",
      targetUuid: " task-1 ",
      action: " task_status_changed ",
      from: "   ",
      to: "   ",
    }));

    expect(mocks.activities).toHaveBeenCalledTimes(1);
    const query = mocks.activities.mock.calls[0][0];
    expect(query).toMatchObject({
      companyUuid: "company",
      projectUuid: "project-1",
      actorType: "agent",
      actorUuid: "agent-1",
      targetType: "task",
      targetUuid: "task-1",
      action: "task_status_changed",
      skip: 50,
      take: 50,
    });
    expect(query.fromDate).toBeUndefined();
    expect(query.toDateExclusive).toBeUndefined();
    expect(mocks.options).toHaveBeenCalledWith(expect.objectContaining({
      companyUuid: "company",
      projectUuid: "project-1",
      targetType: "task",
    }));
  });

  it("normalizes date-only from/to bounds before querying the service", async () => {
    mocks.activities.mockResolvedValue({ activities: [], total: 0 });

    render(await renderPage({ from: " 2026-12-01 ", to: " 2026-12-17 " }));

    const query = mocks.activities.mock.calls[0][0];
    expect(query.fromDate).toEqual(new Date("2026-12-01T00:00:00.000Z"));
    expect(query.toDateExclusive).toEqual(new Date("2026-12-18T00:00:00.000Z"));
  });

  it("clamps an out-of-range page to the last valid page for the filtered total", async () => {
    const activity = {
      uuid: "a-1",
      actorUuid: "user-1",
      actorType: "user",
      targetType: "task",
      targetUuid: "task-1",
      action: "created",
      value: null,
      createdAt: new Date(),
    };
    mocks.activities
      .mockResolvedValueOnce({ activities: [], total: 120 })
      .mockResolvedValueOnce({ activities: [activity], total: 120 });

    render(await renderPage({ page: "9" }));

    expect(mocks.activities).toHaveBeenCalledTimes(2);
    expect(mocks.activities.mock.calls[0][0].skip).toBe(400);
    expect(mocks.activities.mock.calls[1][0]).toMatchObject({ skip: 100, take: 50 });
  });

  it("renders distinct labels for dynamic known actions and neutral fallback for unknown actions", async () => {
    mocks.activities.mockResolvedValue({
      activities: [
        {
          uuid: "a-1",
          actorUuid: "user-1",
          actorType: "user",
          targetType: "task",
          targetUuid: "task-1",
          action: "task_status_changed",
          value: null,
          createdAt: new Date(),
        },
        {
          uuid: "a-2",
          actorUuid: "user-1",
          actorType: "user",
          targetType: "task",
          targetUuid: "task-1",
          action: "brand_new_action",
          value: null,
          createdAt: new Date(),
        },
      ],
      total: 2,
    });

    render(await renderPage());

    expect(screen.getByText("activity.actionStatusChanged")).toBeTruthy();
    expect(screen.getByText("activity.actionOther")).toBeTruthy();
    expect(screen.queryByText("activity.actionUpdated")).toBeNull();
  });

  it("surfaces an invalid date range instead of silently showing unfiltered results", async () => {
    mocks.activities.mockResolvedValue({ activities: [], total: 0 });

    render(await renderPage({ from: "2026-12-18", to: "2026-12-17" }));

    expect(screen.getByRole("alert").textContent).toBe(
      "activity.filters.invalidDateRange",
    );
  });

  it("renders fallback empty filter options when the options loader fails", async () => {
    mocks.options.mockRejectedValueOnce(new Error("db down"));
    mocks.activities.mockResolvedValue({ activities: [], total: 0 });

    render(await renderPage());

    expect(screen.getByRole("combobox", { name: "activity.filters.actor" })).toBeTruthy();
  });

  it("renders pagination controls based on the total", async () => {
    mocks.activities.mockResolvedValue({
      activities: [
        {
          uuid: "a-1",
          actorUuid: "user-1",
          actorType: "user",
          targetType: "task",
          targetUuid: "task-1",
          action: "created",
          value: null,
          createdAt: new Date(),
        },
      ],
      total: 120,
    });

    render(await renderPage());

    expect(screen.getByRole("button", { name: "activity.pagination.previous" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "activity.pagination.next" })).toBeTruthy();
    expect(screen.getByText("activity.pagination.pageOf")).toBeTruthy();
    expect(screen.getByText("activity.pagination.totalActivities")).toBeTruthy();
  });
});
