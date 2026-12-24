// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { getProjectNavItems } from "../project-nav-items";

// Translator that echoes the key so labels can be asserted deterministically.
const t = (key: string) => `t:${key}`;

describe("getProjectNavItems", () => {
  it("includes a Pixel Workspace entry pointing at /projects/<uuid>/workspace", () => {
    const items = getProjectNavItems("abc-123", t);
    const workspace = items.find((item) => item.href === "/projects/abc-123/workspace");
    expect(workspace).toBeDefined();
    expect(workspace?.label).toBe("t:nav.workspacePixel");
  });

  it("returns the full ordered sidebar list including workspace between graph and activity", () => {
    const items = getProjectNavItems("abc-123", t);
    expect(items).toHaveLength(7);
    expect(items.map((item) => item.href)).toEqual([
      "/projects/abc-123/dashboard",
      "/projects/abc-123/documents",
      "/projects/abc-123/proposals",
      "/projects/abc-123/tasks",
      "/projects/abc-123/graph",
      "/projects/abc-123/workspace",
      "/projects/abc-123/activity",
    ]);
  });

  it("every item has an icon component", () => {
    const items = getProjectNavItems("abc-123", t);
    for (const item of items) {
      expect(item.icon).toBeTruthy();
    }
  });
});