// @vitest-environment jsdom
//
// DaemonChat integration for conversation filters + unified timeline search:
//  - applying list filters re-queries /api/daemon-sessions with the filter params,
//  - selecting a session fetches /timeline, feeds toolEventsByTurn to the transcript,
//  - typing a search / toggling action types issues q/type timeline requests,
//  - prev-match across pages loads the older timeline page with `before`.

import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockAuthFetch = vi.fn();
const mockClearChatFocusTarget = vi.fn();

const harness = vi.hoisted(() => ({
  applyFilters: null as ((filters: Record<string, unknown>) => void) | null,
  transcriptProps: null as
    | {
        timeline?: {
          events: unknown[];
          onQueryChange: (v: string) => void;
          onTypesChange: (t: string[]) => void;
          onPrevMatch: () => void;
          onNextMatch: () => void;
          matchPosition: { index: number; total: number } | null;
          activeMatchKey: string | null;
        };
        toolEventsByTurn?: Map<string, unknown[]>;
      }
    | null,
  focusTarget: null as { agentUuid: string; sessionUuid: string } | null,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/lib/auth-client", () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));
vi.mock("@/lib/logger-client", () => ({
  clientLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/contexts/agent-presence-context", () => ({
  useAgentPresence: () => ({
    status: "ok",
    connections: [
      {
        uuid: "conn-1",
        agentUuid: "agent-1",
        agentName: "Admin Claude",
        effectiveStatus: "online",
        host: "",
      },
    ],
    executionsByConnection: new Map(),
    setOpenSession: vi.fn(),
    subscribeTranscript: vi.fn(() => vi.fn()),
    focusTarget: harness.focusTarget,
    clearChatFocusTarget: () => {
      harness.focusTarget = null;
      mockClearChatFocusTarget();
    },
  }),
}));

vi.mock("../conversation-list", () => ({
  ConversationList: (props: {
    onFiltersChange?: (filters: Record<string, unknown>) => void;
  }) => {
    harness.applyFilters = props.onFiltersChange ?? null;
    return (
      <button
        data-testid="apply-filter"
        onClick={() =>
          props.onFiltersChange?.({
            projectUuid: "proj-1",
            ideaUuid: "idea-1",
            from: "2026-12-01",
          })
        }
      />
    );
  },
}));

vi.mock("../transcript-view", () => ({
  TranscriptView: (props: NonNullable<typeof harness.transcriptProps>) => {
    harness.transcriptProps = props;
    return <div data-testid="transcript-stub" />;
  },
}));
vi.mock("../new-conversation-pane", () => ({
  NewConversationPane: () => <div />,
}));
vi.mock("../../daemon-connect-cta", () => ({ DaemonConnectCta: () => <div /> }));

import { DaemonChat } from "../daemon-chat";

const NOW = "2026-12-18T08:00:00.000Z";

const sessionTarget = {
  uuid: "session-1",
  agentUuid: "agent-1",
  sessionId: "session-1",
  directIdeaUuid: null,
  originConnectionUuid: "conn-1",
  status: "active",
  title: "Timeline conversation",
  lastTurnAt: NOW,
  originOnline: true,
  firstInstruction: "Build timeline",
  ideaTitle: null,
};

const sessionView = {
  cli: null,
  originBound: true,
  continuable: true,
  uuid: "session-1",
  agentUuid: "agent-1",
  sessionId: "session-1",
  backendSessionId: null,
  directIdeaUuid: null,
  originConnectionUuid: "conn-1",
  status: "active",
  title: "Timeline conversation",
  lastTurnAt: NOW,
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCacheReadTokens: 0,
  totalCacheCreationTokens: 0,
  createdAt: NOW,
  updatedAt: NOW,
};

const toolEvent = {
  uuid: "tool-1",
  turnUuid: "turn-1",
  callId: "call-1",
  name: "Bash",
  input: '{"command":"pnpm test"}',
  output: "needle output",
  status: "completed",
  seq: 2,
  createdAt: NOW,
  updatedAt: NOW,
};

function timelinePage(overrides: Record<string, unknown> = {}) {
  return {
    sessionUuid: "session-1",
    events: [
      {
        id: "tool-1",
        type: "tool",
        sessionUuid: "session-1",
        turnUuid: "turn-1",
        turnSeq: 1,
        seq: 2,
        createdAt: NOW,
        toolEvent,
        matches: [{ field: "toolEvent.output", offset: 0, length: 6 }],
      },
    ],
    hasMore: false,
    nextCursor: null,
    hasNewer: false,
    prevCursor: null,
    totalEvents: 1,
    matches: [{ eventId: "tool-1", field: "toolEvent.output", offset: 0, length: 6 }],
    totalMatches: 1,
    query: null,
    types: ["user", "assistant", "tool", "status", "error"],
    ...overrides,
  };
}

const isIndex = (u: unknown) => String(u).includes("view=agents");
const isPage = (u: unknown) => String(u).includes("agentUuid=");
const isTimeline = (u: unknown) => String(u).includes("/timeline");

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  harness.focusTarget = { agentUuid: "agent-1", sessionUuid: "session-1" };
  harness.transcriptProps = null;
  mockAuthFetch.mockImplementation((url: string) => {
    if (isIndex(url)) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          success: true,
          data: {
            agents: [{ agentUuid: "agent-1", lastTurnAt: NOW, sessionCount: 1 }],
          },
        }),
      });
    }
    if (isPage(url)) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          success: true,
          data: { sessions: [sessionTarget], nextCursor: null, hasMore: false },
        }),
      });
    }
    if (isTimeline(url)) {
      const u = String(url);
      if (u.includes("before=older-cursor")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: timelinePage({
              events: [
                {
                  id: "msg-old",
                  type: "assistant",
                  sessionUuid: "session-1",
                  turnUuid: "turn-0",
                  turnSeq: 0,
                  seq: 1,
                  createdAt: "2026-12-17T08:00:00.000Z",
                  message: {
                    uuid: "msg-old",
                    turnUuid: "turn-0",
                    role: "assistant",
                    text: "older needle match",
                    seq: 1,
                    createdAt: "2026-12-17T08:00:00.000Z",
                  },
                  matches: [{ field: "message.text", offset: 6, length: 6 }],
                },
              ],
              hasMore: false,
              nextCursor: null,
              totalMatches: 2,
              totalEvents: 2,
              matches: [
                { eventId: "msg-old", field: "message.text", offset: 6, length: 6 },
              ],
            }),
          }),
        });
      }
      const hasQuery = u.includes("q=needle");
      return Promise.resolve({
        ok: true,
        json: async () => ({
          success: true,
          data: timelinePage({
            hasMore: hasQuery,
            nextCursor: hasQuery ? "older-cursor" : null,
            totalMatches: hasQuery ? 2 : 1,
          }),
        }),
      });
    }
    return Promise.resolve({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          session: sessionView,
          turns: [],
          hasMore: false,
          oldestTurnSeq: null,
          oldestMsgSeq: null,
        },
      }),
    });
  });
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

describe("DaemonChat filters + timeline integration", () => {
  it("re-queries the session list with filter params when filters change", async () => {
    const view = render(<DaemonChat />);
    await flush();
    expect(harness.applyFilters).toBeTruthy();

    await act(async () => {
      harness.applyFilters?.({
        projectUuid: "proj-1",
        ideaUuid: "idea-1",
        from: "2026-12-01",
      });
    });
    await flush();

    const filtered = mockAuthFetch.mock.calls
      .map(([u]) => String(u))
      .filter((u) => isPage(u) && u.includes("projectUuid=proj-1"));
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered[0]).toContain("ideaUuid=idea-1");
    expect(filtered[0]).toContain("from=2026-12-01");
    expect(filtered[0]).toContain("agentUuid=agent-1");
    expect(filtered[0]).toContain("limit=12");
    view.unmount();
  });

  it("feeds tool events to the transcript and sends q/type to the timeline API", async () => {
    const view = render(<DaemonChat />);
    await flush();

    expect(harness.transcriptProps?.timeline).toBeTruthy();
    expect(harness.transcriptProps?.timeline?.events.length).toBe(1);
    expect(
      harness.transcriptProps?.toolEventsByTurn?.get("turn-1")?.length,
    ).toBe(1);

    await act(async () => {
      harness.transcriptProps?.timeline?.onQueryChange("needle");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    const queryCalls = mockAuthFetch.mock.calls
      .map(([u]) => String(u))
      .filter((u) => isTimeline(u) && u.includes("q=needle"));
    expect(queryCalls.length).toBeGreaterThan(0);
    expect(queryCalls[0]).toContain("limit=50");

    await act(async () => {
      harness.transcriptProps?.timeline?.onTypesChange(["tool"]);
    });
    await flush();
    const typeCalls = mockAuthFetch.mock.calls
      .map(([u]) => String(u))
      .filter((u) => isTimeline(u) && u.includes("type=tool"));
    expect(typeCalls.length).toBeGreaterThan(0);
    view.unmount();
  });

  it("prev match loads the older timeline page through the before cursor", async () => {
    const view = render(<DaemonChat />);
    await flush();

    await act(async () => {
      harness.transcriptProps?.timeline?.onQueryChange("needle");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(harness.transcriptProps?.timeline?.matchPosition).toEqual({
      index: 2,
      total: 2,
    });
    expect(harness.transcriptProps?.timeline?.activeMatchKey).toBe(
      "tool-1:toolEvent.output:0",
    );

    await act(async () => {
      harness.transcriptProps?.timeline?.onPrevMatch();
      await vi.advanceTimersByTimeAsync(0);
    });

    const olderCalls = mockAuthFetch.mock.calls
      .map(([u]) => String(u))
      .filter((u) => isTimeline(u) && u.includes("before=older-cursor"));
    expect(olderCalls.length).toBeGreaterThan(0);
    expect(harness.transcriptProps?.timeline?.events.length).toBe(2);
    expect(harness.transcriptProps?.timeline?.activeMatchKey).toBe(
      "msg-old:message.text:6",
    );
    expect(harness.transcriptProps?.timeline?.matchPosition).toEqual({
      index: 1,
      total: 2,
    });
    view.unmount();
  });
});
