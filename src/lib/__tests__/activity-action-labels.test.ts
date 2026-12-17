import { describe, expect, it } from "vitest";
import {
  getActivityActionColor,
  getActivityActionLabelKey,
} from "@/lib/activity-action-labels";

describe("activity action label mapping", () => {
  it("maps dynamic task_status_changed to its own status-changed label", () => {
    expect(getActivityActionLabelKey("task_status_changed")).toBe(
      "activity.actionStatusChanged",
    );
    expect(getActivityActionLabelKey("task_status_changed")).not.toBe(
      "activity.actionUpdated",
    );
  });

  it("leaves unknown dynamic actions unmapped for the neutral fallback", () => {
    expect(getActivityActionLabelKey("some_future_action")).toBeUndefined();
    expect(getActivityActionColor("some_future_action")).toBe(
      "text-muted-foreground",
    );
  });

  it("keeps known action colors theme-aware", () => {
    expect(getActivityActionColor("created")).toContain("dark:");
    expect(getActivityActionColor("task_status_changed")).toContain("dark:");
  });
});
