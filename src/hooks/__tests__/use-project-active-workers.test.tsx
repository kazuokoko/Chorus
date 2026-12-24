// @vitest-environment jsdom

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  useProjectActiveWorkers,
  WORKERS_POLL_INTERVAL_MS,
} from "@/hooks/use-project-active-workers";
import { getProjectActiveWorkersAction } from "@/app/(dashboard)/projects/[uuid]/actions";
import type { TaskSessionInfo } from "@/services/session.service";

vi.mock("@/app/(dashboard)/projects/[uuid]/actions", () => ({
  getProjectActiveWorkersAction: vi.fn(),
}));

const mockedAction = vi.mocked(getProjectActiveWorkersAction);

function worker(i: number): TaskSessionInfo {
  return {
    sessionUuid: `session-${i}`,
    sessionName: `agent-${i}`,
    agentUuid: `agent-uuid-${i}`,
    agentName: `agent-${i}`,
    checkinAt: new Date().toISOString(),
  };
}

function success(count: number) {
  const all = Array.from({ length: count }, (_, i) => worker(i));
  return {
    success: true as const,
    data: { workers: all.slice(0, 7), workerCount: count },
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

describe("useProjectActiveWorkers", () => {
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
    const { result } = renderHook(() => useProjectActiveWorkers("proj-1"));

    await flush();
    expect(mockedAction).toHaveBeenCalledTimes(1);
    expect(mockedAction).toHaveBeenCalledWith("proj-1");
    expect(result.current.workerCount).toBe(2);
    expect(result.current.workers).toHaveLength(2);
    expect(result.current.hasData).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.refreshError).toBeNull();
  });

  it("polls every 5s while the tab is visible", async () => {
    mockedAction.mockResolvedValue(success(1));
    renderHook(() => useProjectActiveWorkers("proj-1"));

    await flush();
    expect(mockedAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(WORKERS_POLL_INTERVAL_MS);
    });
    expect(mockedAction).toHaveBeenCalledTimes(2);

    // Advance one tick per act block so each fetch resolves (and the
    // in-flight guard resets) before the next tick fires.
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        vi.advanceTimersByTime(WORKERS_POLL_INTERVAL_MS);
      });
    }
    expect(mockedAction).toHaveBeenCalledTimes(5);
  });

  it("skips polling ticks while the tab is hidden and refreshes immediately on visibility return", async () => {
    mockedAction.mockResolvedValue(success(1));
    renderHook(() => useProjectActiveWorkers("proj-1"));
    await flush();
    expect(mockedAction).toHaveBeenCalledTimes(1);

    // Hide the tab; ticks must be skipped.
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    await act(async () => {
      vi.advanceTimersByTime(WORKERS_POLL_INTERVAL_MS * 2);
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

  it("does not overlap in-flight requests", async () => {
    let resolveFetch: (() => void) | null = null;
    mockedAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = () => resolve(success(1));
        })
    );
    renderHook(() => useProjectActiveWorkers("proj-1"));

    // Fire several ticks while the first request is still pending.
    await act(async () => {
      vi.advanceTimersByTime(WORKERS_POLL_INTERVAL_MS * 3);
    });
    expect(mockedAction).toHaveBeenCalledTimes(1);

    // Resolve the pending request; polling resumes normally afterwards.
    await act(async () => {
      resolveFetch?.();
    });
    await flush();
    expect(mockedAction).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(WORKERS_POLL_INTERVAL_MS);
    });
    expect(mockedAction).toHaveBeenCalledTimes(2);
  });

  it("preserves last-good data and sets refreshError on failure", async () => {
    mockedAction.mockResolvedValueOnce(success(3));
    const { result } = renderHook(() => useProjectActiveWorkers("proj-1"));
    await flush();
    expect(result.current.workerCount).toBe(3);
    expect(result.current.hasData).toBe(true);

    mockedAction.mockResolvedValue({
      success: false,
      error: "boom",
    });
    await act(async () => {
      vi.advanceTimersByTime(WORKERS_POLL_INTERVAL_MS);
    });

    // Last-good data preserved + non-blocking error surfaced.
    expect(result.current.workerCount).toBe(3);
    expect(result.current.workers).toHaveLength(3);
    expect(result.current.hasData).toBe(true);
    expect(result.current.refreshError).toBe("boom");

    // A later success clears the error.
    mockedAction.mockResolvedValue(success(4));
    await act(async () => {
      vi.advanceTimersByTime(WORKERS_POLL_INTERVAL_MS);
    });
    expect(result.current.refreshError).toBeNull();
    expect(result.current.workerCount).toBe(4);
  });

  it("exits loading with refreshError when the initial fetch fails (no data at all)", async () => {
    mockedAction.mockResolvedValue({ success: false, error: "nope" });
    const { result } = renderHook(() => useProjectActiveWorkers("proj-1"));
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
    const { result, unmount } = renderHook(() =>
      useProjectActiveWorkers("proj-1")
    );
    unmount();

    // Late response after unmount must not throw or update state.
    await act(async () => {
      resolveFetch?.();
    });
    await flush();
    expect(result.current.workerCount).toBe(0);

    // Unmount clears the interval: further timer advances cause no fetches.
    const callsBefore = mockedAction.mock.calls.length;
    await act(async () => {
      vi.advanceTimersByTime(WORKERS_POLL_INTERVAL_MS * 3);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(mockedAction.mock.calls.length).toBe(callsBefore);
  });
});