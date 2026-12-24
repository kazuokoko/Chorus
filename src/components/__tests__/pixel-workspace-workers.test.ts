// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  PIXEL_WORKSPACE_SLOT_COUNT,
  workersToSlots,
} from "../pixel-workspace-workers";

describe("workersToSlots", () => {
  it("returns exactly 7 slots for an empty worker list", () => {
    const slots = workersToSlots([]);
    expect(slots).toHaveLength(PIXEL_WORKSPACE_SLOT_COUNT);
    expect(slots.every((s) => s.state === "empty")).toBe(true);
  });

  it("maps workers 1:1 to slots with typing state", () => {
    const slots = workersToSlots([
      { sessionName: "agent-a" },
      { sessionName: "agent-b" },
    ]);
    expect(slots).toHaveLength(PIXEL_WORKSPACE_SLOT_COUNT);
    expect(slots[0]).toEqual({ state: "typing", sessionName: "agent-a" });
    expect(slots[1]).toEqual({ state: "typing", sessionName: "agent-b" });
    expect(slots.slice(2).every((s) => s.state === "empty")).toBe(true);
  });

  it("caps visual slots at 7 even when more workers are given", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      sessionName: `agent-${i}`,
    }));
    const slots = workersToSlots(many);
    expect(slots).toHaveLength(PIXEL_WORKSPACE_SLOT_COUNT);
    // First 7 filled, the 8th+ dropped from the VISUAL mapping only.
    expect(slots[6]).toEqual({ state: "typing", sessionName: "agent-6" });
  });
});