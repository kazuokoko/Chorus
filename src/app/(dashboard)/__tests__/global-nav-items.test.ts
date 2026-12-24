// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  getGlobalNavItems,
  isGlobalPagePathname,
} from "../global-nav-items";

// Translator that echoes the key so labels can be asserted deterministically.
const t = (key: string) => `t:${key}`;

/**
 * Unit tests for the global (outside project context) sidebar navigation.
 *
 * Tests đơn vị cho điều hướng thanh bên toàn cục (ngoài ngữ cảnh dự án).
 */
describe("getGlobalNavItems", () => {
  it("includes a Pixel Workspace entry pointing at /workspace", () => {
    const items = getGlobalNavItems(t);
    const workspace = items.find((item) => item.href === "/workspace");
    expect(workspace).toBeDefined();
    expect(workspace?.label).toBe("t:nav.workspacePixel");
  });

  it("keeps Projects first and Pixel Workspace after it", () => {
    const items = getGlobalNavItems(t);
    expect(items.map((item) => item.href)).toEqual([
      "/projects",
      "/workspace",
    ]);
  });

  it("every item has an icon component", () => {
    const items = getGlobalNavItems(t);
    for (const item of items) {
      expect(item.icon).toBeTruthy();
    }
  });
});

describe("isGlobalPagePathname", () => {
  it("classifies /workspace and its children as global pages", () => {
    expect(isGlobalPagePathname("/workspace")).toBe(true);
    expect(isGlobalPagePathname("/workspace/")).toBe(true);
    expect(isGlobalPagePathname("/workspace/anything")).toBe(true);
  });

  it("classifies pre-existing global pages (projects list, settings, project groups)", () => {
    expect(isGlobalPagePathname("/projects")).toBe(true);
    expect(isGlobalPagePathname("/settings")).toBe(true);
    expect(isGlobalPagePathname("/settings/preferences")).toBe(true);
    expect(isGlobalPagePathname("/project-groups")).toBe(true);
    expect(isGlobalPagePathname("/project-groups/group-1")).toBe(true);
  });

  it("does NOT classify in-project pages as global (nav context unchanged)", () => {
    const uuid = "123e4567-e89b-12d3-a456-426614174000";
    expect(isGlobalPagePathname(`/projects/${uuid}/dashboard`)).toBe(false);
    expect(isGlobalPagePathname(`/projects/${uuid}/workspace`)).toBe(false);
    expect(isGlobalPagePathname("/projects/")).toBe(false);
    expect(isGlobalPagePathname("/dashboard")).toBe(false);
  });
});