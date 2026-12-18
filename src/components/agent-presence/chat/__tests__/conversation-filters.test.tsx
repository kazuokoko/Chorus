// @vitest-environment jsdom
//
// Conversation list filters: query-string builder + active filter chips.

import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";

vi.mock("next-intl", async () => {
  const en = (await import("../../../../../messages/en.json")).default as Record<
    string,
    unknown
  >;
  function resolve(namespace: string, key: string): string {
    const fullKey = namespace ? `${namespace}.${key}` : key;
    let node: unknown = en;
    for (const p of fullKey.split(".")) {
      if (node && typeof node === "object" && p in (node as Record<string, unknown>)) {
        node = (node as Record<string, unknown>)[p];
      } else {
        return fullKey;
      }
    }
    return typeof node === "string" ? node : fullKey;
  }
  return {
    useTranslations:
      (namespace = "") =>
      (key: string, params?: Record<string, string | number>) => {
        let s = resolve(namespace, key);
        if (params) {
          for (const [k, v] of Object.entries(params)) {
            s = s.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
          }
        }
        return s;
      },
  };
});

vi.mock("@/lib/auth-client", () => ({
  authFetch: vi.fn(),
}));

import {
  ConversationFiltersBar,
  activeConversationFilterCount,
  buildConversationListQuery,
} from "../conversation-filters";

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe("buildConversationListQuery", () => {
  it("builds the plain server-paginated URL unchanged when no filters are active", () => {
    expect(buildConversationListQuery({ agentUuid: "agent-1", limit: 12 })).toBe(
      "/api/daemon-sessions?agentUuid=agent-1&limit=12",
    );
  });

  it("includes every active filter param plus cursor in canonical order", () => {
    const url = buildConversationListQuery({
      agentUuid: "agent-1",
      limit: 12,
      before: "cursor-1",
      filters: {
        projectUuid: "proj-1",
        ideaUuid: "idea-1",
        taskUuid: "task-1",
        proposalUuid: "prop-1",
        actorUuid: "actor-1",
        from: "2026-12-01",
        to: "2026-12-18",
      },
    });
    const params = new URL(url, "http://x").searchParams;
    expect(params.get("agentUuid")).toBe("agent-1");
    expect(params.get("limit")).toBe("12");
    expect(params.get("before")).toBe("cursor-1");
    expect(params.get("projectUuid")).toBe("proj-1");
    expect(params.get("ideaUuid")).toBe("idea-1");
    expect(params.get("taskUuid")).toBe("task-1");
    expect(params.get("proposalUuid")).toBe("prop-1");
    expect(params.get("actorUuid")).toBe("actor-1");
    expect(params.get("from")).toBe("2026-12-01");
    expect(params.get("to")).toBe("2026-12-18");
  });

  it("ignores whitespace-only filter values", () => {
    const url = buildConversationListQuery({
      agentUuid: "agent-1",
      limit: 12,
      filters: { projectUuid: "  ", ideaUuid: "" },
    });
    expect(url).toBe("/api/daemon-sessions?agentUuid=agent-1&limit=12");
    expect(activeConversationFilterCount({ projectUuid: " ", ideaUuid: "i" })).toBe(1);
  });
});

describe("ConversationFiltersBar chips", () => {
  it("renders active chips and removes a single filter when its X is clicked", () => {
    const onChange = vi.fn();
    render(
      <ConversationFiltersBar
        filters={{
          projectUuid: "proj-1",
          actorUuid: "actor-1",
          from: "2026-12-01",
          to: "2026-12-18",
        }}
        onChange={onChange}
      />,
    );
    expect(screen.getByTestId("active-filter-chips")).toBeTruthy();
    expect(screen.getByTestId("filter-chip-project").textContent).toContain("proj-1");
    expect(screen.getByTestId("filter-chip-actor").textContent).toContain("actor-1");
    expect(screen.getByTestId("filter-chip-time").textContent).toContain("2026-12-01");

    const removeProject = screen.getByTestId("filter-chip-project").querySelector("button");
    expect(removeProject).toBeTruthy();
    fireEvent.click(removeProject!);
    expect(onChange).toHaveBeenCalledWith({
      actorUuid: "actor-1",
      from: "2026-12-01",
      to: "2026-12-18",
    });
  });

  it("reset clears all filters", () => {
    const onChange = vi.fn();
    render(
      <ConversationFiltersBar
        filters={{ projectUuid: "proj-1", ideaUuid: "idea-1" }}
        onChange={onChange}
      />,
    );
    const resetButtons = screen.getAllByRole("button", { name: "Reset" });
    fireEvent.click(resetButtons[0]);
    expect(onChange).toHaveBeenCalledWith({});
  });
});
