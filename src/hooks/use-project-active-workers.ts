"use client";

import { useCallback } from "react";
import { getProjectActiveWorkersAction } from "@/app/(dashboard)/projects/[uuid]/actions";
import { usePolledAction } from "./use-polled-action";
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
 * Thin consumer of the shared {@link usePolledAction} engine — the polling
 * contract (mount fetch, 5s interval, in-flight guard, `document.hidden`
 * skip, visibilitychange refresh, last-good data, unmount cleanup) lives in
 * the engine (extracted per review note ff605f34 round 2); this hook only
 * supplies the project-scoped fetcher and maps the payload to `workers` /
 * `workerCount`. A new `projectUuid` restarts polling automatically because
 * the fetcher identity changes.
 *
 * Hook polling worker đang hoạt động của dự án cho trang Pixel Workspace.
 * Consumer mỏng của engine {@link usePolledAction} dùng chung; hook này chỉ
 * cung cấp fetcher theo dự án và map dữ liệu.
 *
 * @param projectUuid - Project to poll workers for.
 * @returns {@link UseProjectActiveWorkersResult} state + manual `refresh`.
 */
export function useProjectActiveWorkers(
  projectUuid: string
): UseProjectActiveWorkersResult {
  const fetchWorkers = useCallback(
    () => getProjectActiveWorkersAction(projectUuid),
    [projectUuid]
  );

  const { data, isLoading, hasData, refreshError, refresh } = usePolledAction(
    fetchWorkers,
    {
      intervalMs: WORKERS_POLL_INTERVAL_MS,
      fallbackErrorMessage: "Failed to fetch active workers",
    }
  );

  return {
    workers: data?.workers ?? [],
    workerCount: data?.workerCount ?? 0,
    isLoading,
    hasData,
    refreshError,
    refresh,
  };
}