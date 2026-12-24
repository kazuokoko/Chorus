"use client";

import { useCallback } from "react";
import { getActivePixelWorkspacesAction } from "@/app/(dashboard)/workspace/actions";
import { usePolledAction } from "./use-polled-action";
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
 * Thin consumer of the shared {@link usePolledAction} engine — the polling
 * contract (mount fetch, 5s interval, in-flight guard, `document.hidden`
 * skip, visibilitychange refresh, last-good data, unmount cleanup) lives in
 * the engine (extracted per review note ff605f34 round 2); this hook only
 * supplies the fetcher and maps the payload to `workspaces`.
 *
 * Hook polling cho lưới Pixel Workspace toàn cục (xuyên dự án).
 * Consumer mỏng của engine {@link usePolledAction} dùng chung — hợp đồng
 * polling nằm trong engine; hook này chỉ cung cấp fetcher và map dữ liệu.
 *
 * @returns {@link UseActiveWorkspacesResult} state + manual `refresh`.
 */
export function useActiveWorkspaces(): UseActiveWorkspacesResult {
  const fetchWorkspaces = useCallback(
    async () => getActivePixelWorkspacesAction(),
    []
  );

  const { data, isLoading, hasData, refreshError, refresh } = usePolledAction(
    fetchWorkspaces,
    {
      intervalMs: ACTIVE_WORKSPACES_POLL_INTERVAL_MS,
      fallbackErrorMessage: "Failed to fetch active pixel workspaces",
    }
  );

  return {
    // The action's payload IS the summary array itself.
    // Payload của action chính là mảng summary.
    workspaces: data ?? [],
    isLoading,
    hasData,
    refreshError,
    refresh,
  };
}