// @vitest-environment jsdom
//
// Component coverage for the presence popover's roster lenses:
//   - the four-lens segmented switch (All / Workgroups / Agent type / Status),
//   - collapsible sections with counts,
//   - name/host/cwd search that hides empty sections,
//   - remembered lens (localStorage) and corrupt-value fallback,
//   - workgroup endpoint loading/error fallback that never touches the others,
//   - one-shot workgroup fetch scoped to each open popover.
//
// Rendered inside a real AgentPresenceProvider with authFetch routed by URL,
// mirroring presence-pill-drilldown.test.tsx.

import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";

vi.mock("next-intl", async () => {
  const en = (await import("../../../../messages/en.json")).default as Record<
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

const mockAuthFetch = vi.fn();
vi.mock("@/lib/auth-client", () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

vi.mock("@/lib/logger-client", () => ({
  clientLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { AgentPresenceProvider } from "@/contexts/agent-presence-context";
import { DaemonPresenceEntry } from "@/components/daemon-presence-entry";
import { ROSTER_MODE_STORAGE_KEY } from "@/components/agent-presence/roster-mode-storage";

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = MockEventSource.OPEN;
  constructor(public url: string) {}
  close() {
    this.readyState = MockEventSource.CLOSED;
  }
}

const NOW = "2026-06-23T12:00:00.000Z";

function conn(o: Record<string, unknown> & { uuid: string }) {
  return {
    agentUuid: "agent-1",
    agentName: "Admin Claude",
    clientType: "claude_code",
    clientVersion: "0.11.0",
    host: "Laptop-Q3",
    cwd: "/home/u/dev/chorus",
    startedAt: NOW,
    status: "online",
    effectiveStatus: "online",
    connectedAt: NOW,
    lastSeenAt: NOW,
    disconnectedAt: null,
    ...o,
  };
}

const TWO_AGENTS = [
  conn({ uuid: "c1", agentUuid: "a", agentName: "Alpha", cwd: "/repo/alpha" }),
  conn({
    uuid: "c2",
    agentUuid: "b",
    agentName: "Beta",
    cwd: "/repo/beta",
    effectiveStatus: "offline",
    status: "offline",
  }),
];

function routeFetch(options: {
  connections?: unknown[];
  workgroups?: Record<string, unknown>;
  workgroupsOk?: boolean;
}) {
  const {
    connections = TWO_AGENTS,
    workgroups = {},
    workgroupsOk = true,
  } = options;
  mockAuthFetch.mockImplementation((url: string) => {
    if (typeof url === "string" && url.startsWith("/api/daemon/executions")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, data: { executions: [] } }),
      });
    }
    if (
      typeof url === "string" &&
      url.startsWith("/api/agent-connections/workgroups")
    ) {
      if (!workgroupsOk) {
        return Promise.resolve({
          ok: false,
          json: async () => ({ success: false }),
        });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({ success: true, data: { workgroups } }),
      });
    }
    return Promise.resolve({
      ok: true,
      json: async () => ({ success: true, data: { connections } }),
    });
  });
}

function workgroupCalls() {
  return mockAuthFetch.mock.calls.filter(
    ([url]) =>
      typeof url === "string" &&
      url.startsWith("/api/agent-connections/workgroups"),
  );
}

async function openPopover(options: Parameters<typeof routeFetch>[0] = {}) {
  routeFetch(options);
  render(
    <AgentPresenceProvider>
      <DaemonPresenceEntry />
    </AgentPresenceProvider>,
  );
  await waitFor(() => expect(mockAuthFetch).toHaveBeenCalled());
  const trigger = await screen.findByLabelText("Online agents — open details");
  fireEvent.click(trigger);
  await screen.findByRole("group", { name: "Group agents by" });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  // @ts-expect-error inject mock EventSource
  global.EventSource = MockEventSource;
  window.localStorage.clear();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  mockAuthFetch.mockReset();
  window.localStorage.clear();
});

describe("presence roster lenses", () => {
  it("renders all four lenses with All active by default", async () => {
    await openPopover();
    expect(
      screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: "Workgroups" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Agent type" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Status" })).toBeTruthy();
    // Flat list: no section chrome in All mode.
    expect(screen.queryByRole("button", { name: /Hide Online/ })).toBeNull();
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.getByText("Beta")).toBeTruthy();
  });

  it("Status lens shows Online/Offline sections in order with counts and collapses", async () => {
    await openPopover();
    fireEvent.click(screen.getByRole("button", { name: "Status" }));
    const onlineHeader = await screen.findByRole("button", {
      name: "Hide Online",
    });
    expect(screen.getByRole("button", { name: "Hide Offline" })).toBeTruthy();
    // Online first, offline second.
    const headers = screen.getAllByRole("button", { name: /Hide (Online|Offline)/ });
    expect(headers[0]).toBe(onlineHeader);
    expect(onlineHeader.textContent).toContain("1");
    // Collapsing Online hides Alpha but leaves Beta visible.
    fireEvent.click(onlineHeader);
    await waitFor(() => expect(screen.queryByText("Alpha")).toBeNull());
    expect(screen.getByText("Beta")).toBeTruthy();
  });

  it("Agent type lens sections carry the localized client label", async () => {
    await openPopover();
    fireEvent.click(screen.getByRole("button", { name: "Agent type" }));
    expect(
      await screen.findByRole("button", { name: "Hide Claude Code" }),
    ).toBeTruthy();
  });

  it("search filters by name/host/cwd and hides empty sections", async () => {
    await openPopover();
    fireEvent.click(screen.getByRole("button", { name: "Status" }));
    await screen.findByRole("button", { name: "Hide Online" });

    fireEvent.change(
      screen.getByLabelText("Search agents by name, host or working directory"),
      { target: { value: "alpha" } },
    );
    await waitFor(() => expect(screen.queryByText("Beta")).toBeNull());
    expect(screen.getByText("Alpha")).toBeTruthy();
    // The Offline section had zero matches, so it is gone.
    expect(screen.queryByRole("button", { name: /Offline/ })).toBeNull();

    // Host and cwd matches work too.
    fireEvent.change(
      screen.getByLabelText("Search agents by name, host or working directory"),
      { target: { value: "/repo/beta" } },
    );
    await waitFor(() => expect(screen.getByText("Beta")).toBeTruthy());
    expect(screen.queryByText("Alpha")).toBeNull();
  });

  it("shows a no-results message when nothing matches", async () => {
    await openPopover();
    fireEvent.change(
      screen.getByLabelText("Search agents by name, host or working directory"),
      { target: { value: "zzz-nope" } },
    );
    expect(
      await screen.findByText("No agents match “zzz-nope”."),
    ).toBeTruthy();
  });

  it("Workgroups lens renders project sections with Ungrouped last", async () => {
    await openPopover({
      workgroups: {
        a: [{ projectUuid: "p1", projectName: "Chorus" }],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "Workgroups" }));
    expect(
      await screen.findByRole("button", { name: "Hide Chorus" }),
    ).toBeTruthy();
    const sections = screen.getAllByRole("button", {
      name: /Hide (Chorus|Ungrouped)/,
    });
    expect(sections.at(-1)?.getAttribute("aria-label")).toBe("Hide Ungrouped");
    expect(screen.getByText("Alpha")).toBeTruthy();
    expect(screen.getByText("Beta")).toBeTruthy();
  });

  it("Workgroups failure is local: error + retry, other lenses still work", async () => {
    await openPopover({ workgroupsOk: false });
    fireEvent.click(screen.getByRole("button", { name: "Workgroups" }));
    expect(await screen.findByText("Couldn't load workgroups.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeTruthy();
    // The trigger/roster are unaffected: switch lenses and both agents render.
    fireEvent.click(screen.getByRole("button", { name: "Status" }));
    expect(await screen.findByRole("button", { name: "Hide Online" })).toBeTruthy();
    expect(screen.getByText("Alpha")).toBeTruthy();
  });

  it("remembers the chosen lens across opens", async () => {
    window.localStorage.setItem(ROSTER_MODE_STORAGE_KEY, "status");
    await openPopover();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Status" }).getAttribute("aria-pressed"),
      ).toBe("true"),
    );
    // Switching persists.
    fireEvent.click(screen.getByRole("button", { name: "Agent type" }));
    expect(window.localStorage.getItem(ROSTER_MODE_STORAGE_KEY)).toBe(
      "clientType",
    );
    expect(
      screen.getByRole("button", { name: "Agent type" }).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
  });

  it("falls back to All when the stored lens is corrupt", async () => {
    window.localStorage.setItem(ROSTER_MODE_STORAGE_KEY, "not-a-mode");
    await openPopover();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "All" }).getAttribute("aria-pressed"),
      ).toBe("true"),
    );
  });

  it("fetches workgroups only once per open popover, never before opening", async () => {
    routeFetch({});
    render(
      <AgentPresenceProvider>
        <DaemonPresenceEntry />
      </AgentPresenceProvider>,
    );
    await waitFor(() => expect(mockAuthFetch).toHaveBeenCalled());
    // Provider requests connections/executions only; no workgroups until open.
    expect(workgroupCalls()).toHaveLength(0);

    const trigger = await screen.findByLabelText("Online agents — open details");
    fireEvent.click(trigger);
    await screen.findByRole("group", { name: "Group agents by" });
    await waitFor(() => expect(workgroupCalls()).toHaveLength(1));

    // Switching lenses reuses the cached fetch (no extra request).
    fireEvent.click(screen.getByRole("button", { name: "Workgroups" }));
    fireEvent.click(screen.getByRole("button", { name: "Status" }));
    expect(workgroupCalls()).toHaveLength(1);
  });
});
