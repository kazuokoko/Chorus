// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PixelWorkspaceSummary } from "@/services/pixel-workspace.service";
import type { UseActiveWorkspacesResult } from "@/hooks/use-active-workspaces";

// Captured props of every rendered PixelCanvas so tests can assert each tile
// receives the right miniature data.
const { canvasProps, t } = vi.hoisted(() => ({
  canvasProps: vi.fn(),
  t: (key: string, values?: Record<string, unknown>) =>
    values?.count !== undefined ? `${key}:${values.count}` : key,
}));

vi.mock("next-intl", () => ({ useTranslations: () => t }));

vi.mock("@/components/pixel-canvas", () => ({
  PixelCanvas: (props: Record<string, unknown>) => {
    canvasProps(props);
    return <div data-testid="pixel-canvas-mock" />;
  },
}));

const hookState = vi.hoisted(() => ({
  current: null as unknown as UseActiveWorkspacesResult,
}));
const refreshMock = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-active-workspaces", () => ({
  useActiveWorkspaces: () => hookState.current,
}));

import { GlobalWorkspaceView } from "../../app/(dashboard)/workspace/global-workspace-view";

function summary(i: number, workerCount = 1): PixelWorkspaceSummary {
  return {
    projectUuid: `project-${i}`,
    projectName: `Project ${i}`,
    workers: Array.from({ length: workerCount }, (_, w) => ({
      sessionUuid: `session-${i}-${w}`,
      sessionName: `Agent${i}-${w}`,
      agentUuid: `agent-${i}-${w}`,
      agentName: `Agent ${i}-${w}`,
      checkinAt: new Date().toISOString(),
    })),
    workerCount,
  };
}

function state(
  partial: Partial<UseActiveWorkspacesResult>
): UseActiveWorkspacesResult {
  return {
    workspaces: [],
    isLoading: false,
    hasData: true,
    refreshError: null,
    refresh: refreshMock,
    ...partial,
  };
}

beforeEach(() => {
  canvasProps.mockReset();
  refreshMock.mockReset();
});
afterEach(cleanup);

describe("GlobalWorkspaceView", () => {
  it("shows the semantic page heading plus a loading skeleton while the first fetch is in flight", () => {
    hookState.current = state({ isLoading: true, hasData: false });
    const { container } = render(<GlobalWorkspaceView />);
    expect(container.querySelector(".animate-pulse")).toBeTruthy();
    // Deliberate change from the previous negative assertion: the heading is
    // present in EVERY state (loading / initial error / data), so the page
    // always carries its semantic <h1>. See review note ff605f34 round 2.
    expect(screen.getByRole("heading", { level: 1, name: "globalTitle" })).toBeInTheDocument();
  });

  it("shows the localized global empty state when no project has active workers", () => {
    hookState.current = state({ workspaces: [] });
    render(<GlobalWorkspaceView />);
    expect(screen.getByText("globalEmpty")).toBeInTheDocument();
  });

  it("renders one tile per project with name, worker count and canvas miniature", () => {
    hookState.current = state({
      workspaces: [summary(1, 2), summary(2, 5)],
    });
    render(<GlobalWorkspaceView />);
    expect(screen.getByText("Project 1")).toBeInTheDocument();
    expect(screen.getByText("Project 2")).toBeInTheDocument();
    expect(screen.getAllByText("workerCount:2")).toHaveLength(1);
    expect(screen.getAllByText("workerCount:5")).toHaveLength(1);
    // One canvas per tile, each with 7 slots and the TRUE total count.
    expect(canvasProps).toHaveBeenCalledTimes(2);
    const first = canvasProps.mock.calls[0][0] as {
      slots: unknown[];
      projectName: string;
      agentCount: number;
      agentCountLabel: string;
    };
    expect(first.slots).toHaveLength(7);
    expect(first.projectName).toBe("Project 1");
    expect(first.agentCount).toBe(2);
    expect(first.agentCountLabel).toBe("workerCount:2");
  });

  it("omits empty projects defensively even if the service returned one", () => {
    hookState.current = state({
      workspaces: [summary(1, 0), summary(2, 1)],
    });
    const { container } = render(<GlobalWorkspaceView />);
    expect(screen.queryByText("Project 1")).toBeNull();
    expect(screen.getByText("Project 2")).toBeInTheDocument();
    // Only the non-empty project produces a tile.
    expect(container.querySelectorAll("[data-testid='tile']")).toHaveLength(1);
  });

  it("tiles are strictly read-only: no link/button semantics, no click handlers, no pointer affordances", () => {
    hookState.current = state({ workspaces: [summary(1), summary(2)] });
    const { container } = render(<GlobalWorkspaceView />);
    // No interactive elements at all in the data state.
    expect(container.querySelectorAll("a, button")).toHaveLength(0);
    // No ARIA link/button roles, no keyboard focusability.
    expect(container.querySelectorAll("[role='button'], [role='link']")).toHaveLength(0);
    expect(container.querySelectorAll("[tabindex], [tabIndex]")).toHaveLength(0);
    // No misleading cursor/hover affordance classes anywhere on tiles.
    const tileHtml = container.querySelectorAll("[data-testid='tile']");
    expect(tileHtml.length).toBe(2);
    tileHtml.forEach((tile) => {
      expect(tile.outerHTML).not.toMatch(/cursor-pointer/);
      expect(tile.outerHTML).not.toMatch(/hover:/);
    });
  });

  it("statically asserts the WorkspaceTile source has no interactive semantics", () => {
    // React handlers do not appear in rendered outerHTML, so DOM assertions
    // above cannot catch a newly-added onClick. This source-level guard reads
    // the actual component source and fails if WorkspaceTile ever gains
    // interactive semantics (review note ff605f34 round 2).
    const source = readFileSync(
      resolve(__dirname, "../../app/(dashboard)/workspace/global-workspace-view.tsx"),
      "utf8"
    );
    const start = source.indexOf("function WorkspaceTile");
    expect(start).toBeGreaterThan(-1);
    // Slice from the tile function up to the next top-level doc comment that
    // precedes GlobalWorkspaceView.
    const end = source.indexOf("export function GlobalWorkspaceView", start);
    expect(end).toBeGreaterThan(start);
    const tileSource = source.slice(start, end);
    expect(tileSource).not.toMatch(/onClick/);
    expect(tileSource).not.toMatch(/\brole=/);
    expect(tileSource).not.toMatch(/tabIndex/);
    expect(tileSource).not.toMatch(/<a\s/);
    expect(tileSource).not.toMatch(/<button/);
    expect(tileSource).not.toMatch(/\bLink\b/);
    expect(tileSource).toContain("data-testid=\"tile\"");
  });

  it("shows an explicit error card with retry when the initial fetch fails", async () => {
    hookState.current = state({
      isLoading: false,
      hasData: false,
      refreshError: "boom",
    });
    const user = userEvent.setup();
    render(<GlobalWorkspaceView />);
    // The semantic page heading is present in the error state too.
    expect(screen.getByRole("heading", { level: 1, name: "globalTitle" })).toBeInTheDocument();
    // Dedicated initial-load-error copy (NOT the refreshError wording,
    // which claims "last known data" that does not exist yet).
    expect(screen.getByText("loadError")).toBeInTheDocument();
    expect(screen.queryByText("refreshError")).toBeNull();
    const retry = screen.getByRole("button", { name: "retry" });
    await user.click(retry);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("keeps last-good tiles visible on refresh error with a non-blocking banner", async () => {
    hookState.current = state({
      workspaces: [summary(1)],
      refreshError: "boom",
    });
    const user = userEvent.setup();
    render(<GlobalWorkspaceView />);
    // Data still rendered...
    expect(screen.getByText("Project 1")).toBeInTheDocument();
    // ...plus a non-blocking banner.
    expect(screen.getByText("refreshError")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "retry" });
    await user.click(retry);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });
});