"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  getProjectActiveWorkersAction,
  type ProjectActiveWorkersData,
} from "@/app/(dashboard)/projects/[uuid]/actions";
import type { TaskSessionInfo } from "@/services/session.service";

/** Polling interval for the Pixel Workspace active-workers refresh. */
export const WORKERS_POLL_INTERVAL_MS = 5000;

/** Result shape of {@link useProjectActiveWorkers}. */
export interface UseProjectActiveWorkersResult {
  /** Slot-capped worker list (at most 7), empty until first successful fetch. */
  workers: TaskSessionInfo[];
  /** TRUE total active worker count (may exceed the visual slot cap). */
  workerCount: number;
  /** True until the first successful fetch has landed. */
  isLoading: boolean;
  /** True once at least one successful fetch has landed. */
  hasData: boolean;
  /** Non-blocking error from the latest failed refresh; last-good data is kept. */
  refreshError: string | null;
  /** Manually trigger an immediate refresh (e.g. the retry button). */
  refresh: () => void;
}

/**
 * Polling hook for project active workers used by the Pixel Workspace page.
 *
 * Contract:
 * - fetches once on mount;
 * - re-fetches every {@link WORKERS_POLL_INTERVAL_MS} (5s) while the tab is
 *   visible, skipping ticks while `document.hidden`;
 * - never overlaps in-flight requests (an in-flight guard drops ticks that
 *   fire while a request is pending);
 * - refreshes immediately when the tab becomes visible again;
 * - preserves last-good data on failure and exposes a non-blocking
 *   `refreshError`;
 * - clears its interval + visibility listener on unmount and ignores late
 *   responses after unmount.
 *
 * @param projectUuid - Project to poll workers for.
 * @returns {@link UseProjectActiveWorkersResult} state + manual `refresh`.
 */
export function useProjectActiveWorkers(
  projectUuid: string
): UseProjectActiveWorkersResult {
  const [workers, setWorkers] = useState<TaskSessionInfo[]>([]);
  const [workerCount, setWorkerCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [hasData, setHasData] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  // Ignore state updates from responses that arrive after unmount.
  const mountedRef = useRef(true);
  // Guard against overlapping in-flight requests.
  const inFlightRef = useRef(false);
  // Mirror of `hasData` readable inside the fetch closure.
  const hasDataRef = useRef(false);

  const fetchWorkers = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const result = await getProjectActiveWorkersAction(projectUuid);
      if (!mountedRef.current) return;
      if (result.success && result.data) {
        const data: ProjectActiveWorkersData = result.data;
        setWorkers(data.workers);
        setWorkerCount(data.workerCount);
        setHasData(true);
        hasDataRef.current = true;
        setIsLoading(false);
        setRefreshError(null);
      } else {
        // Keep last-good data; surface a non-blocking refresh error.
        setRefreshError(result.error ?? "Failed to fetch active workers");
        // First fetch failed → leave loading state so the view can show an
        // explicit error state with retry instead of a skeleton forever.
        if (!hasDataRef.current) setIsLoading(false);
      }
    } catch {
      if (mountedRef.current) {
        setRefreshError("Failed to fetch active workers");
        if (!hasDataRef.current) setIsLoading(false);
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [projectUuid]);

  useEffect(() => {
    mountedRef.current = true;

    // Initial fetch on mount.
    void fetchWorkers();

    // Periodic refresh, skipped while the tab is hidden.
    const intervalId = setInterval(() => {
      if (document.hidden) return;
      void fetchWorkers();
    }, WORKERS_POLL_INTERVAL_MS);

    // Immediate refresh when the tab becomes visible again.
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void fetchWorkers();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      mountedRef.current = false;
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [fetchWorkers]);

  const refresh = useCallback(() => {
    void fetchWorkers();
  }, [fetchWorkers]);

  return { workers, workerCount, isLoading, hasData, refreshError, refresh };
}