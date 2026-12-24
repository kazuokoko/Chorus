// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  useActiveWorkspaces,
  ACTIVE_WORKSPACES_POLL_INTERVAL_MS,
} from "@/hooks/use-active-workspaces";
import { getActivePixelWorkspacesAction } from "@/app/(dashboard)/workspace/actions";
import type { PixelWorkspaceSummary } from "@/services/pixel-workspace.service";

vi.mock("@/app/(dashboard)/workspace/actions", () => ({
  getActivePixelWorkspacesAction: vi.fn(),
}));

const mockedAction = vi.mocked(getActivePixelWorkspacesAction);

function summary(i: number, workerCount = 1): PixelWorkspaceSummary {
  return {
    projectUuid: `project-${i}`,
    projectName: `Project ${i}`,
    workers: Array.from({ length: workerCount }, (_, w) => ({
      sessionUuid: `session-${i}-${w}`,
      sessionName: `agent-${i}-${w}`,
      agentUuid: `agent-uuid-${i}-${w}`,
      agentName: `Agent ${i}-${w}`,
      checkinAt: new Date().toISOString(),
    })),
    workerCount,
  };
}

function success(count: number) {
  return {
    success: true as const,
    data: Array.from({ length: count }, (_, i) => summary(i)),
  };
}

/**
 * Flush pending microtasks + React state updates inside act().
 *
 * NOTE: with fake timers, `waitFor` cannot be used — its retry interval is
 * faked and never fires. Every polling tick is advanced in its own act block
 * so in-flight promises resolve (and the overlap guard resets) between ticks.
 */
async function flush() {
  await act(async () => {});
}

describe("useActiveWorkspaces", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockedAction.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("fetches once on mount", async () => {
    mockedAction.mockResolvedValue(success(2));
    const { result } = renderHook(() => useActiveWorkspaces());

    await flush();
    expect(mockedAction).toHaveBeenCalledTimes(1);
    expect(result.current.workspaces).toHaveLength(2);
    expect(result.current.hasData).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.refreshError).toBeNull();
  });

  it("polls every 5s while the tab is visible", async () => {
    mockedAction.mockResolvedValue(success(1));
    renderHook(() => useActiveWorkspaces());

    await flush();
    expect(mockedAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(ACTIVE_WORKSPACES_POLL_INTERVAL_MS);
    });
    expect(mockedAction).toHaveBeenCalledTimes(2);

    // Advance one tick per act block so each fetch resolves (and the
    // in-flight guard resets) before the next tick fires.
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        vi.advanceTimersByTime(ACTIVE_WORKSPACES_POLL_INTERVAL_MS);
      });
    }
    expect(mockedAction).toHaveBeenCalledTimes(5);
  });

  it("does not overlap in-flight requests", async () => {
    let resolveFetch: (() => void) | null = null;
    mockedAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = () => resolve(success(1));
        })
    );
    renderHook(() => useActiveWorkspaces());

    // Fire several ticks while the first request is still pending.
    await act(async () => {
      vi.advanceTimersByTime(ACTIVE_WORKSPACES_POLL_INTERVAL_MS * 3);
    });
    expect(mockedAction).toHaveBeenCalledTimes(1);

    // Resolve the pending request; polling resumes normally afterwards.
    await act(async () => {
      resolveFetch?.();
    });
    await flush();

    await act(async () => {
      vi.advanceTimersByTime(ACTIVE_WORKSPACES_POLL_INTERVAL_MS);
    });
    expect(mockedAction).toHaveBeenCalledTimes(2);
  });

  it("skips polling ticks while the tab is hidden and refreshes immediately on visibility return", async () => {
    mockedAction.mockResolvedValue(success(1));
    renderHook(() => useActiveWorkspaces());
    await flush();
    expect(mockedAction).toHaveBeenCalledTimes(1);

    // Hide the tab; ticks must be skipped.
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    await act(async () => {
      vi.advanceTimersByTime(ACTIVE_WORKSPACES_POLL_INTERVAL_MS * 2);
    });
    expect(mockedAction).toHaveBeenCalledTimes(1);

    // Tab becomes visible → immediate refresh, then normal polling resumes.
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: false,
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mockedAction).toHaveBeenCalledTimes(2);
  });

  it("preserves last-good data and sets refreshError on failure", async () => {
    mockedAction.mockResolvedValueOnce(success(3));
    const { result } = renderHook(() => useActiveWorkspaces());
    await flush();
    expect(result.current.workspaces).toHaveLength(3);
    expect(result.current.hasData).toBe(true);

    mockedAction.mockResolvedValue({
      success: false,
      error: "boom",
    });
    await act(async () => {
      vi.advanceTimersByTime(ACTIVE_WORKSPACES_POLL_INTERVAL_MS);
    });

    // Last-good data preserved + non-blocking error surfaced.
    expect(result.current.workspaces).toHaveLength(3);
    expect(result.current.hasData).toBe(true);
    expect(result.current.refreshError).toBe("boom");

    // A later success clears the error.
    mockedAction.mockResolvedValue(success(4));
    await act(async () => {
      vi.advanceTimersByTime(ACTIVE_WORKSPACES_POLL_INTERVAL_MS);
    });
    expect(result.current.refreshError).toBeNull();
    expect(result.current.workspaces).toHaveLength(4);
  });

  it("exits loading with refreshError when the initial fetch fails (no data at all)", async () => {
    mockedAction.mockResolvedValue({ success: false, error: "nope" });
    const { result } = renderHook(() => useActiveWorkspaces());
    await flush();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.hasData).toBe(false);
    expect(result.current.refreshError).toBe("nope");
  });

  it("cleans up interval and visibility listener on unmount and ignores late responses", async () => {
    let resolveFetch: (() => void) | null = null;
    mockedAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = () => resolve(success(2));
        })
    );
    const { result, unmount } = renderHook(() => useActiveWorkspaces());
    unmount();

    // Late response after unmount must not throw or update state.
    await act(async () => {
      resolveFetch?.();
    });
    await flush();
    expect(result.current.workspaces).toHaveLength(0);

    // Unmount clears the interval: further timer advances cause no fetches.
    const callsBefore = mockedAction.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(ACTIVE_WORKSPACES_POLL_INTERVAL_MS * 3);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mockedAction.mock.calls.length).toBe(callsBefore);
  });
});