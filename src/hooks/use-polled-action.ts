"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Minimal server-action result contract accepted by {@link usePolledAction}.
 *
 * Hợp đồng kết quả tối thiểu của server action mà {@link usePolledAction} chấp nhận.
 */
export interface PollableActionResult<TData> {
  /** Whether the action succeeded. */
  success: boolean;
  /** Payload on success. */
  data?: TData;
  /** Error message on failure. */
  error?: string;
}

/** Result shape of {@link usePolledAction}. */
export interface UsePolledActionResult<TData> {
  /** Last-good payload; `null` until the first successful fetch lands. */
  data: TData | null;
  /** True until the first fetch settles (success or failure). */
  isLoading: boolean;
  /** True once at least one successful fetch has landed. */
  hasData: boolean;
  /** Non-blocking error from the latest failed attempt; last-good data is kept. */
  refreshError: string | null;
  /** Manually trigger an immediate refresh (e.g. a retry button). */
  refresh: () => void;
}

/** Options for {@link usePolledAction}. */
export interface UsePolledActionOptions {
  /** Polling interval in milliseconds while the tab is visible. */
  intervalMs: number;
  /** Fallback error string when an attempt fails without an `error` message. */
  fallbackErrorMessage: string;
}

/**
 * Shared visibility-aware polling engine for Pixel Workspace hooks.
 *
 * Extracted so `useActiveWorkspaces` (global grid) and
 * `useProjectActiveWorkers` (project page) share ONE implementation of the
 * identical polling contract instead of duplicating it (review note
 * ff605f34 round 2). Contract:
 * - fetches once on mount;
 * - re-fetches every `intervalMs` while the tab is visible, skipping ticks
 *   while `document.hidden`;
 * - never overlaps in-flight requests (an in-flight guard drops ticks that
 *   fire while a request is pending);
 * - refreshes immediately when the tab becomes visible again;
 * - preserves last-good data on failure and exposes a non-blocking
 *   `refreshError`;
 * - clears its interval + visibility listener on unmount and ignores late
 *   responses after unmount.
 *
 * Engine polling dùng chung cho các hook Pixel Workspace (trích xuất theo
 * góp ý review ff605f34 vòng 2 để bỏ trùng lặp): fetch khi mount, poll theo
 * `intervalMs`, không chồng lấn request, bỏ qua tick khi tab ẩn, refresh ngay
 * khi tab hiện lại, giữ dữ liệu tốt cuối khi lỗi, cleanup khi unmount.
 *
 * @param fetcher - stable callback invoking the server action; changing its
 *   identity (e.g. new `projectUuid`) restarts the polling effect.
 * @param options - polling interval + fallback error message.
 * @returns {@link UsePolledActionResult} state + manual `refresh`.
 */
export function usePolledAction<TData>(
  fetcher: () => Promise<PollableActionResult<TData>>,
  options: UsePolledActionOptions
): UsePolledActionResult<TData> {
  const { intervalMs, fallbackErrorMessage } = options;
  const [data, setData] = useState<TData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasData, setHasData] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  // Ignore state updates from responses that arrive after unmount.
  const mountedRef = useRef(true);
  // Guard against overlapping in-flight requests.
  const inFlightRef = useRef(false);
  // Mirror of `hasData` readable inside the fetch closure.
  const hasDataRef = useRef(false);

  const poll = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const result = await fetcher();
      if (!mountedRef.current) return;
      if (result.success && result.data !== undefined) {
        setData(result.data);
        setHasData(true);
        hasDataRef.current = true;
        setIsLoading(false);
        setRefreshError(null);
      } else {
        // Keep last-good data; surface a non-blocking refresh error.
        setRefreshError(result.error ?? fallbackErrorMessage);
        // First attempt failed → leave loading state so the view can show an
        // explicit error state with retry instead of a skeleton forever.
        if (!hasDataRef.current) setIsLoading(false);
      }
    } catch {
      if (mountedRef.current) {
        setRefreshError(fallbackErrorMessage);
        if (!hasDataRef.current) setIsLoading(false);
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [fetcher, fallbackErrorMessage]);

  useEffect(() => {
    mountedRef.current = true;

    // Initial fetch on mount.
    void poll();

    // Periodic refresh, skipped while the tab is hidden.
    const intervalId = setInterval(() => {
      if (document.hidden) return;
      void poll();
    }, intervalMs);

    // Immediate refresh when the tab becomes visible again.
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        void poll();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      mountedRef.current = false;
      clearInterval(intervalId);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [poll, intervalMs]);

  const refresh = useCallback(() => {
    void poll();
  }, [poll]);

  return { data, isLoading, hasData, refreshError, refresh };
}