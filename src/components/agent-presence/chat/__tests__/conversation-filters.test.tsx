// @vitest-environment jsdom
//
// Conversation list filters: query-string builder + active filter chips.

import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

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

import { authFetch } from "@/lib/auth-client";
import {
  ConversationFiltersBar,
  activeConversationFilterCount,
  buildConversationListQuery,
} from "../conversation-filters";

const PROJECTS = [
  { uuid: "proj-1", name: "Alpha" },
  { uuid: "proj-2", name: "Beta" },
];

function jsonResponse(body: unknown, ok = true): Response {
  return {
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
  } as Response;
}

function projectCalls() {
  return vi
    .mocked(authFetch)
    .mock.calls.filter(([url]) => String(url).startsWith("/api/projects"));
}

beforeEach(() => {
  vi.clearAllMocks();
  // jsdom lacks the pointer-capture + scroll APIs Radix Select touches.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  (window.HTMLElement.prototype as any).hasPointerCapture = vi.fn(() => false);
  (window.HTMLElement.prototype as any).setPointerCapture = vi.fn();
  (window.HTMLElement.prototype as any).releasePointerCapture = vi.fn();
  (window.HTMLElement.prototype as any).scrollIntoView = vi.fn();
  /* eslint-enable @typescript-eslint/no-explicit-any */
});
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

describe("ConversationFiltersBar project options", () => {
  it("loads delayed projects from /api/projects, renders options and filters by project", async () => {
    const user = userEvent.setup();
    let resolveProjects!: () => void;
    const projectsPending = new Promise<Response>((resolve) => {
      resolveProjects = () =>
        resolve(jsonResponse({ success: true, data: PROJECTS }));
    });
    vi.mocked(authFetch).mockImplementation((input) => {
      const url = String(input);
      if (url.startsWith("/api/projects")) return projectsPending;
      return Promise.resolve(jsonResponse({ success: true, data: [] }));
    });

    const onChange = vi.fn();
    render(<ConversationFiltersBar filters={{}} onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Filters" }));
    expect(projectCalls()).toHaveLength(1);
    expect(projectCalls()[0][0]).toBe("/api/projects?pageSize=100");

    // Resolve after the popover is already open: the effect cleanup must not
    // discard the response (regression for setProjectsTried triggering cleanup).
    resolveProjects();
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    expect(await screen.findByRole("option", { name: "Alpha" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Beta" })).toBeTruthy();

    await user.click(screen.getByRole("option", { name: "Alpha" }));
    expect(onChange).toHaveBeenCalledWith({ projectUuid: "proj-1" });
  });

  it("does not refetch /api/projects when reopening after a successful load", async () => {
    const user = userEvent.setup();
    vi.mocked(authFetch).mockImplementation((input) => {
      const url = String(input);
      if (url.startsWith("/api/projects")) {
        return Promise.resolve(jsonResponse({ success: true, data: PROJECTS }));
      }
      return Promise.resolve(jsonResponse({ success: true, data: [] }));
    });

    render(<ConversationFiltersBar filters={{}} onChange={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Filters" });
    await user.click(trigger);
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    expect(await screen.findByRole("option", { name: "Alpha" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await user.click(trigger); // close popover
    await user.click(trigger); // reopen
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    expect(await screen.findByRole("option", { name: "Beta" })).toBeTruthy();
    expect(projectCalls()).toHaveLength(1);
  });

  it("retries /api/projects after a failed fetch when reopening", async () => {
    const user = userEvent.setup();
    let attempts = 0;
    let resolveSecond!: () => void;
    vi.mocked(authFetch).mockImplementation((input) => {
      const url = String(input);
      if (url.startsWith("/api/projects")) {
        attempts += 1;
        if (attempts === 1) {
          return Promise.resolve(jsonResponse({ success: false }, false));
        }
        return new Promise<Response>((resolve) => {
          resolveSecond = () =>
            resolve(jsonResponse({ success: true, data: PROJECTS }));
        });
      }
      return Promise.resolve(jsonResponse({ success: true, data: [] }));
    });

    render(<ConversationFiltersBar filters={{}} onChange={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Filters" });
    await user.click(trigger);
    await waitFor(() => expect(projectCalls()).toHaveLength(1));
    await act(async () => {
      await Promise.resolve();
    });
    await user.click(trigger); // close so the next open retries
    await user.click(trigger);
    await waitFor(() => expect(projectCalls()).toHaveLength(2));

    resolveSecond();
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    expect(await screen.findByRole("option", { name: "Alpha" })).toBeTruthy();
  });
});
