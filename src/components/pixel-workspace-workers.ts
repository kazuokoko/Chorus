// Shared worker → PixelCanvas slot mapping for Pixel Workspace surfaces.
// Extracted from the legacy PixelCanvasWidget so the new project
// /workspace page and the widget reuse ONE deterministic mapping.

import type { SlotData, SlotState } from "@/components/pixel-canvas";

/**
 * Number of visual worker slots rendered by the PixelCanvas.
 * Worker lists longer than this are truncated for DISPLAY purposes only —
 * the true total count lives outside the slots (see workerCount on the
 * Pixel Workspace result shape).
 */
export const PIXEL_WORKSPACE_SLOT_COUNT = 7;

/** Minimal worker shape needed for slot rendering (TaskSessionInfo-compatible). */
export interface PixelWorkspaceWorkerLike {
  sessionName: string;
}

/**
 * Map an ordered worker list to the fixed set of PixelCanvas slots.
 *
 * Deterministic contract: worker[i] fills slot[i] in the given order;
 * slots beyond the worker list are `empty`. Workers occupying a slot are
 * rendered in the `typing` state with their session name as label —
 * sessionless workers carry the agent name in `sessionName` already.
 *
 * @param workers - ordered active workers (session-based first, sessionless after)
 * @returns exactly {@link PIXEL_WORKSPACE_SLOT_COUNT} SlotData entries
 */
export function workersToSlots(workers: PixelWorkspaceWorkerLike[]): SlotData[] {
  return Array.from({ length: PIXEL_WORKSPACE_SLOT_COUNT }, (_, i) => {
    const worker = workers[i];
    if (!worker) return { state: "empty" as SlotState };
    return {
      state: "typing" as SlotState,
      sessionName: worker.sessionName,
    };
  });
}