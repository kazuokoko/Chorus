// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskSessionInfo } from "@/services/session.service";
import type { UseProjectActiveWorkersResult } from "@/hooks/use-project-active-workers";

// Captured props of the last rendered PixelCanvas so tests can assert the
// TRUE worker count and the locale-driven agentCountLabel.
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
  current: null as unknown as UseProjectActiveWorkersResult,
}));
const refreshMock = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-project-active-workers", () => ({
  useProjectActiveWorkers: () => hookState.current,
}));

import { ProjectWorkspaceView } from "../../app/(dashboard)/projects/[uuid]/workspace/project-workspace-view";

function worker(i: number): TaskSessionInfo {
  return {
    sessionUuid: `session-${i}`,
    sessionName: `Worker ${i}`,
    agentUuid: `agent-${i}`,
    agentName: `Agent${i}`,
    checkinAt: new Date().toISOString(),
  };
}

function state(partial: Partial<UseProjectActiveWorkersResult>): UseProjectActiveWorkersResult {
  return {
    workers: [],
    workerCount: 0,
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

describe("ProjectWorkspaceView", () => {
  it("shows a loading skeleton while the first fetch is in flight", () => {
    hookState.current = state({ isLoading: true, hasData: false });
    const { container } = render(
      <ProjectWorkspaceView projectUuid="p1" projectName="Chorus" />
    );
    expect(container.querySelector(".animate-pulse")).toBeTruthy();
    expect(screen.queryByText("title")).toBeNull();
  });

  it("shows the empty state when there are no workers", () => {
    hookState.current = state({});
    render(<ProjectWorkspaceView projectUuid="p1" projectName="Chorus" />);
    expect(screen.getByText("empty")).toBeInTheDocument();
  });

  it("passes the TRUE total count to the canvas even when workers exceed 7 slots", () => {
    const workers = Array.from({ length: 10 }, (_, i) => worker(i));
    hookState.current = state({ workers, workerCount: 10 });
    render(<ProjectWorkspaceView projectUuid="p1" projectName="Chorus" />);
    // Canvas receives the true total count + locale-driven label.
    expect(canvasProps).toHaveBeenCalledWith(
      expect.objectContaining({
        agentCount: 10,
        agentCountLabel: "workerCount:10",
      })
    );
    // Slots are capped at 7 (pixelCanvas.NUM_SLOTS).
    const props = canvasProps.mock.calls[0][0] as { slots: unknown[] };
    expect(props.slots).toHaveLength(7);
    // Header badge also shows the true total.
    expect(screen.getAllByText("workerCount:10").length).toBeGreaterThanOrEqual(1);
  });

  it("explains the overflow with a localized '+N more' note when the list is slot-capped", () => {
    // Mirrors the real service shape: workers sliced to 7, workerCount is the TRUE total.
    const workers = Array.from({ length: 7 }, (_, i) => worker(i));
    hookState.current = state({ workers, workerCount: 10 });
    render(<ProjectWorkspaceView projectUuid="p1" projectName="Chorus" />);
    expect(screen.getByText("moreAgents:3")).toBeInTheDocument();
    expect(screen.queryByText("moreAgents:0")).toBeNull();
  });

  it("lists workers with their session name and agent badge", () => {
    hookState.current = state({ workers: [worker(1)], workerCount: 1 });
    render(<ProjectWorkspaceView projectUuid="p1" projectName="Chorus" />);
    expect(screen.getByText("Worker 1")).toBeInTheDocument();
    expect(screen.getByText("Agent1")).toBeInTheDocument();
  });

  it("shows an explicit error card with retry when the initial fetch fails", async () => {
    hookState.current = state({
      isLoading: false,
      hasData: false,
      refreshError: "boom",
    });
    const user = userEvent.setup();
    render(<ProjectWorkspaceView projectUuid="p1" projectName="Chorus" />);
    // Dedicated initial-load-error copy (NOT the refreshError wording,
    // which claims "showing last known data" that does not exist yet).
    expect(screen.getByText("loadError")).toBeInTheDocument();
    expect(screen.queryByText("refreshError")).toBeNull();
    const retry = screen.getByRole("button", { name: "retry" });
    await user.click(retry);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });

  it("keeps last-good data visible on refresh error with a non-blocking banner", async () => {
    const workers = [worker(1)];
    hookState.current = state({ workers, workerCount: 1, refreshError: "boom" });
    const user = userEvent.setup();
    render(<ProjectWorkspaceView projectUuid="p1" projectName="Chorus" />);
    // Data still rendered...
    expect(screen.getByText("Worker 1")).toBeInTheDocument();
    // ...plus a non-blocking banner.
    expect(screen.getByText("refreshError")).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "retry" });
    await user.click(retry);
    expect(refreshMock).toHaveBeenCalledTimes(1);
  });
});