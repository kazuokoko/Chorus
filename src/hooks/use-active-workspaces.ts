"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getActivePixelWorkspacesAction } from "@/app/(dashboard)/workspace/actions";
import type { PixelWorkspaceSummary } from "@/services/pixel-workspace.service";

/**
 * Polling interval for the global Pixel Workspace grid refresh.
 *
 * Chu kỳ polling cho lưới Pixel Workspace toàn cục.
 */
export const ACTIVE_WORKSPACES_POLL_INTERVAL_MS = 5000;

/** Result shape of {@link useActiveWorkspaces}. */
export interface UseActiveWorkspacesResult {
  /** Batched workspace summaries (only projects with active workers). */
  workspaces: PixelWorkspaceSummary[];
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
 * Polling hook for the global (cross-project) Pixel Workspace grid.
 *
 * Contract (mirrors {@link useProjectActiveWorkers}):
 * - fetches once on mount;
 * - re-fetches every {@link ACTIVE_WORKSPACES_POLL_INTERVAL_MS} (5s) while
 *   the tab is visible, skipping ticks while `document.hidden`;
 * - never overlaps in-flight requests (an in-flight guard drops ticks that
 *   fire while a request is pending);
 * - refreshes immediately when the tab becomes visible again;
 * - preserves last-good data on failure and exposes a non-blocking
 *   `refreshError`;
 * - clears its interval + visibility listener on unmount and ignores late
 *   responses after unmount.
 *
 * Hook polling cho lưới Pixel Workspace toàn cục (xuyên dự án).
 * Hợp đồng giống {@link useProjectActiveWorkers}: fetch khi mount, poll 5s,
 * không chồng lấn request, bỏ qua khi tab ẩn, refresh ngay khi tab hiện lại,
 * giữ dữ liệu tốt cuối khi lỗi, cleanup khi unmount.
 *
 * @returns {@link UseActiveWorkspacesResult} state + manual `refresh`.
 */
export function useActiveWorkspaces(): UseActiveWorkspacesResult {
  const [workspaces, setWorkspaces] = useState<PixelWorkspaceSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [hasData, setHasData] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  // Ignore state updates from responses that arrive after unmount.
  const mountedRef = useRef(true);
  // Guard against overlapping in-flight requests.
  const inFlightRef = useRef(false);
  // Mirror of `hasData` readable inside the fetch closure.
  const hasDataRef = useRef(false);

  const fetchWorkspaces = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const result = await getActivePixelWorkspacesAction();
      if (!mountedRef.current) return;
      if (result.success && result.data) {
        setWorkspaces(result.data);
        setHasData(true);
        hasDataRef.current = true;
        setIsLoading(false);
        setRefreshError(null);
      } else {
        // Keep last-good data; surface a non-blocking refresh error.
        setRefreshError(
          result.error ?? "Failed to fetch active pixel workspaces"
        );
        // First fetch failed → leave loading state so the view can show an
        // explicit error state with retry instead of a skeleton forever.
        if (!hasDataRef.current) setIsLoading(false);
      }
    } catch {
      if (mountedRef.current) {
        setRefreshError("Failed to fetch active pixel workspaces");
        if (!hasDataRef.current) setIsLoading(false);
      }
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    // Initial fetch on mount.
    void fetchWorkspaces();

    // Periodic refresh, skipped while the tab is hidden.
    const intervalId = setInterval(() => {
      if (document.hidden) return;
      void fetchWorkspaces();
    }, ACTIVE_WORKSPACES_POLL_INTERVAL_MS);

    // Immediate refresh when the tab becomes visible again.
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void fetchWorkspaces();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      mountedRef.current = false;
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [fetchWorkspaces]);

  const refresh = useCallback(() => {
    void fetchWorkspaces();
  }, [fetchWorkspaces]);

  return { workspaces, isLoading, hasData, refreshError, refresh };
}