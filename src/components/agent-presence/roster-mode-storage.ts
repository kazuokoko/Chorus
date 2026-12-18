// Persisted segmented-switch mode for the presence roster popover.
//
// The roster remembers the user's last lens (All / Workgroups / Agent type /
// Status) across opens in localStorage. Everything here is defensive: a missing,
// corrupt, or unreadable preference always falls back to "all" so the popover
// never fails to open because of stale client storage.

import type { RosterGroupMode } from "./roster-sections";

/** localStorage key holding the last selected roster lens. */
export const ROSTER_MODE_STORAGE_KEY = "chorus.agent-presence.roster-mode";

const ROSTER_GROUP_MODES: readonly RosterGroupMode[] = [
  "all",
  "workgroup",
  "clientType",
  "status",
];

/**
 * Narrow an arbitrary stored value to a valid {@link RosterGroupMode}.
 *
 * @param value - Raw value read from storage.
 * @returns True when `value` is one of the four supported roster lenses.
 */
export function isRosterGroupMode(value: unknown): value is RosterGroupMode {
  return (
    typeof value === "string" &&
    (ROSTER_GROUP_MODES as readonly string[]).includes(value)
  );
}

/**
 * Read the remembered roster lens from a Storage-like object.
 *
 * @param storage - localStorage (or a test double); may be null/undefined.
 * @returns The stored lens, or "all" when absent, corrupt, or unreadable.
 */
export function readStoredRosterMode(
  storage: Pick<Storage, "getItem"> | null | undefined,
): RosterGroupMode {
  if (!storage) return "all";
  try {
    const raw = storage.getItem(ROSTER_MODE_STORAGE_KEY);
    return isRosterGroupMode(raw) ? raw : "all";
  } catch {
    return "all";
  }
}

/**
 * Persist the selected roster lens; storage failures (quota/private mode) are
 * swallowed because persistence is best-effort.
 *
 * @param storage - localStorage (or a test double); may be null/undefined.
 * @param mode - The lens to remember.
 */
export function writeStoredRosterMode(
  storage: Pick<Storage, "setItem"> | null | undefined,
  mode: RosterGroupMode,
): void {
  if (!storage) return;
  try {
    storage.setItem(ROSTER_MODE_STORAGE_KEY, mode);
  } catch {
    // Best-effort preference persistence; the in-memory mode still works.
  }
}
