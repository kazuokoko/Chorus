// @vitest-environment jsdom
//
// ActivityPagination — page navigation contract: Next/Previous update the `page`
// query param, going back to page 1 drops it, and unrelated filters survive.

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
}));

vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn() }),
}));

import {
  ActivityPagination,
  type ActivityPaginationLabels,
} from "../activity-pagination";

const labels: ActivityPaginationLabels = {
  previous: "Previous",
  next: "Next",
  pageOf: "Page 1 of 3",
  totalActivities: "120 activities",
};

const basePath = "/projects/project-1/activity";

function renderPagination(
  overrides: Partial<React.ComponentProps<typeof ActivityPagination>> = {},
) {
  return render(
    <ActivityPagination
      basePath={basePath}
      searchParamsString=""
      page={1}
      totalPages={3}
      labels={labels}
      {...overrides}
    />,
  );
}

afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
});

describe("ActivityPagination navigation", () => {
  it("renders totals and the preformatted page label", () => {
    renderPagination({ labels: { ...labels, pageOf: "Page 2 of 5" } });

    expect(screen.getByText("120 activities")).toBeTruthy();
    expect(screen.getByText("Page 2 of 5")).toBeTruthy();
  });

  it("disables Previous on page 1 and Next on the last page", () => {
    const { rerender } = renderPagination({ page: 1, totalPages: 1 });

    expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();

    rerender(
      <ActivityPagination
        basePath={basePath}
        searchParamsString="page=2"
        page={2}
        totalPages={2}
        labels={labels}
      />,
    );
    expect(screen.getByRole("button", { name: "Previous" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
  });

  it("navigates to the next page while preserving active filters", async () => {
    const user = userEvent.setup();
    renderPagination({
      searchParamsString: "actorType=user&actorUuid=u-1&action=created",
      page: 1,
      totalPages: 4,
    });

    await user.click(screen.getByRole("button", { name: "Next" }));

    expect(mocks.push).toHaveBeenCalledWith(
      `${basePath}?actorType=user&actorUuid=u-1&action=created&page=2`,
      { scroll: false },
    );
  });

  it("navigates back a page and keeps the page param on intermediate pages", async () => {
    const user = userEvent.setup();
    renderPagination({ searchParamsString: "page=3&action=created", page: 3 });

    await user.click(screen.getByRole("button", { name: "Previous" }));

    expect(mocks.push).toHaveBeenCalledWith(
      `${basePath}?page=2&action=created`,
      { scroll: false },
    );
  });

  it("drops the page param when returning to page 1", async () => {
    const user = userEvent.setup();
    renderPagination({ searchParamsString: "page=2&action=created", page: 2 });

    await user.click(screen.getByRole("button", { name: "Previous" }));

    expect(mocks.push).toHaveBeenCalledWith(
      `${basePath}?action=created`,
      { scroll: false },
    );
  });

  it("navigates to a bare path when page 1 has no other params", async () => {
    const user = userEvent.setup();
    renderPagination({ searchParamsString: "page=2", page: 2 });

    await user.click(screen.getByRole("button", { name: "Previous" }));

    expect(mocks.push).toHaveBeenCalledWith(basePath, { scroll: false });
  });
});
