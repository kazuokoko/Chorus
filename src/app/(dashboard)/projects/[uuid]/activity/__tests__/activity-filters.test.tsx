// @vitest-environment jsdom

import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  getOptions: vi.fn(),
}));

vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("../actions", () => ({
  getActivityFilterOptionsAction: mocks.getOptions,
}));

import { ActivityFilters, type ActivityFilterLabels } from "../activity-filters";

const labels: ActivityFilterLabels = {
  title: "Filters",
  actor: "Actor",
  allActors: "All actors",
  entityType: "Entity type",
  allEntityTypes: "All entity types",
  entity: "Specific entity",
  allEntities: "All entities",
  entityDisabled: "Select an entity type first",
  searchEntities: "Search entities...",
  action: "Action",
  allActions: "All actions",
  fromDate: "From date",
  toDate: "To date",
  reset: "Reset filters",
  noOptions: "No options",
  entitySearchError: "Could not load entity options",
  invalidDateRange: "Invalid date range: from date must be before to date.",
};

const baseOptions = {
  actors: [{ actorType: "user", actorUuid: "u-1", name: "Alice" }],
  actions: ["created"],
  entities: [{ uuid: "task-1", title: "First task" }],
};

function renderFilters(
  overrides: Partial<React.ComponentProps<typeof ActivityFilters>> = {},
) {
  return render(
    <ActivityFilters
      projectUuid="project-1"
      basePath="/projects/project-1/activity"
      searchParamsString="page=3&action=created&tag=keep"
      filters={{ action: "created" }}
      initialOptions={baseOptions}
      labels={labels}
      entityTypeLabels={{ task: "Task" }}
      actionLabels={{ created: "created" }}
      {...overrides}
    />,
  );
}

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  mocks.getOptions.mockResolvedValue({
    success: true,
    data: { actors: [], actions: [], entities: [] },
  });
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});

describe("ActivityFilters client behavior", () => {
  it("resets to page 1 when changing a date filter and preserves unrelated params", () => {
    renderFilters();

    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-12-01" },
    });

    expect(mocks.push).toHaveBeenCalledTimes(1);
    const href = mocks.push.mock.calls[0][0] as string;
    expect(href).toBe(
      "/projects/project-1/activity?action=created&tag=keep&from=2026-12-01",
    );
  });

  it("clears all filter and page params on reset while keeping unrelated params", async () => {
    const user = userEvent.setup();
    renderFilters();

    await user.click(screen.getByRole("button", { name: "Reset filters" }));

    expect(mocks.push).toHaveBeenCalledWith(
      "/projects/project-1/activity?tag=keep",
      { scroll: false },
    );
  });

  it("searches entities through the options action without overwriting actor/action lists", async () => {
    const user = userEvent.setup();
    mocks.getOptions.mockResolvedValue({
      success: true,
      data: {
        actors: [],
        actions: [],
        entities: [{ uuid: "task-2", title: "Second task" }],
      },
    });

    renderFilters({
      searchParamsString: "",
      filters: { targetType: "task" },
      initialOptions: baseOptions,
    });

    fireEvent.change(screen.getByLabelText("Search entities..."), {
      target: { value: "second" },
    });

    await waitFor(
      () =>
        expect(mocks.getOptions).toHaveBeenCalledWith("project-1", {
          targetType: "task",
          search: "second",
          entityLimit: 100,
        }),
      { timeout: 1500 },
    );

    // Actor options loaded from the initial response must survive the entity search.
    await user.click(screen.getByRole("combobox", { name: "Actor" }));
    expect(await screen.findByText("Alice")).toBeTruthy();
  });

  it("shows a localized error when entity search returns failure", async () => {
    mocks.getOptions.mockResolvedValue({
      success: false,
      error: "Failed to get activity filter options",
    });

    renderFilters({
      searchParamsString: "",
      filters: { targetType: "task" },
      initialOptions: baseOptions,
    });

    fireEvent.change(screen.getByLabelText("Search entities..."), {
      target: { value: "second" },
    });

    expect(await screen.findByText("Could not load entity options", {}, { timeout: 1500 })).toBeTruthy();
  });

  it("shows a localized error when entity search throws", async () => {
    mocks.getOptions.mockRejectedValue(new Error("network"));

    renderFilters({
      searchParamsString: "",
      filters: { targetType: "task" },
      initialOptions: baseOptions,
    });

    fireEvent.change(screen.getByLabelText("Search entities..."), {
      target: { value: "second" },
    });

    expect(await screen.findByText("Could not load entity options", {}, { timeout: 1500 })).toBeTruthy();
  });

  it("shows validation feedback for an invalid or reversed date range", () => {
    renderFilters({
      searchParamsString: "",
      filters: { from: "2026-12-18", to: "2026-12-17" },
      dateInvalidRange: true,
    });

    expect(
      screen.getAllByText("Invalid date range: from date must be before to date.").length,
    ).toBeGreaterThan(0);
  });

  it("sets actorType + actorUuid together and resets page", async () => {
    const user = userEvent.setup();
    renderFilters({ searchParamsString: "page=2", filters: {} });

    await user.click(screen.getByRole("combobox", { name: "Actor" }));
    await user.click(await screen.findByText("Alice"));

    expect(mocks.push).toHaveBeenCalledWith(
      "/projects/project-1/activity?actorType=user&actorUuid=u-1",
      { scroll: false },
    );
  });

  it("disambiguates action options that share a verb label", async () => {
    const user = userEvent.setup();
    renderFilters({
      searchParamsString: "",
      filters: {},
      initialOptions: {
        ...baseOptions,
        actions: ["created", "task_created"],
      },
      actionLabels: { created: "created", task_created: "created" },
      entityTypeLabels: { task: "Task" },
    });

    await user.click(screen.getByRole("combobox", { name: "Action" }));

    expect(await screen.findByText("created · Task")).toBeTruthy();
  });
});
