// src/lib/activity-action-labels.ts
// Thin label-key/color helpers backed by the canonical action display map.
// Helper lấy i18n key/màu cho action, dựa trên bảng display chuẩn.
// Unknown actions resolve to the neutral `activity.actionOther` label instead
// of falling back to `activity.actionUpdated`.

import {
  ACTIVITY_ACTION_DISPLAY,
  getActivityActionDisplay,
} from "@/lib/activity-action-display";

/** Map raw activity action values to translation keys. */
export const ACTIVITY_ACTION_LABEL_KEYS: Record<string, string> =
  Object.fromEntries(
    Object.entries(ACTIVITY_ACTION_DISPLAY).map(([action, display]) => [
      action,
      display.i18nKey,
    ]),
  );

/**
 * Lấy i18n key cho một action value; trả undefined nếu action chưa được map.
 * Return the i18n key for an action value, or undefined when it is unknown.
 *
 * @param action Raw activity.action value.
 * @returns Translation key (label + any ICU args live in messages) or undefined.
 */
export function getActivityActionLabelKey(
  action: string,
): string | undefined {
  return Object.prototype.hasOwnProperty.call(
    ACTIVITY_ACTION_DISPLAY,
    action,
  )
    ? ACTIVITY_ACTION_DISPLAY[action].i18nKey
    : undefined;
}

/**
 * Trả class màu semantic cho action label; action lạ dùng màu trung tính.
 * Return the semantic color class for an action label; unknown actions are muted.
 *
 * @param action Raw activity.action value.
 * @returns Tailwind text color classes supporting light + dark themes.
 */
export function getActivityActionColor(action: string): string {
  return getActivityActionDisplay(action).color;
}
