// @vitest-environment jsdom
//
// TranscriptView timeline search / type-filter mode: unified event rendering by
// enum type, highlight marks, match counter, prev/next navigation across pages,
// and expandable tool blocks inside filtered results.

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

vi.mock("../../send-instruction-box", () => ({
  ConversationReplyBox: () => null,
}));
vi.mock("@/lib/logger-client", () => ({
  clientLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import {
  TranscriptView,
  type TranscriptTimelineState,
} from "../transcript-view";
import type {
  SessionView,
  TimelineEvent,
  TimelineType,
} from "@/services/daemon-session.service";

const NOW = "2026-12-18T08:00:00.000Z";
const ALL_TYPES: TimelineType[] = ["user", "assistant", "tool", "status", "error"];

function session(): SessionView {
  return {
    cli: null,
    originBound: true,
    continuable: true,
    uuid: "sess-1",
    agentUuid: "agent-1",
    sessionId: "sess-1",
    backendSessionId: null,
    directIdeaUuid: null,
    originConnectionUuid: "conn-1",
    status: "active",
    title: "Build timeline",
    lastTurnAt: NOW,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalCacheReadTokens: 0,
    totalCacheCreationTokens: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function events(): TimelineEvent[] {
  return [
    {
      id: "ev-user",
      type: "user",
      sessionUuid: "sess-1",
      turnUuid: "turn-1",
      turnSeq: 1,
      seq: 0,
      createdAt: "2026-12-18T08:00:00.000Z",
      message: {
        uuid: "ev-user",
        turnUuid: "turn-1",
        role: "user",
        text: "Please build the app",
        seq: 0,
        createdAt: "2026-12-18T08:00:00.000Z",
      },
      matches: [{ field: "message.text", offset: 7, length: 5 }],
    },
    {
      id: "ev-tool",
      type: "tool",
      sessionUuid: "sess-1",
      turnUuid: "turn-1",
      turnSeq: 1,
      seq: 1,
      createdAt: "2026-12-18T08:00:01.000Z",
      toolEvent: {
        uuid: "ev-tool",
        turnUuid: "turn-1",
        callId: "call-1",
        name: "Bash",
        input: '{"command":"build"}',
        output: "build succeeded [truncated]",
        status: "completed",
        seq: 1,
        createdAt: "2026-12-18T08:00:01.000Z",
        updatedAt: "2026-12-18T08:00:02.000Z",
      },
      matches: [
        { field: "toolEvent.input", offset: 13, length: 5 },
        { field: "toolEvent.output", offset: 0, length: 5 },
      ],
    },
    {
      id: "ev-status",
      type: "status",
      sessionUuid: "sess-1",
      turnUuid: "turn-1",
      turnSeq: 1,
      seq: 2,
      createdAt: "2026-12-18T08:00:03.000Z",
      phase: "terminal",
      turnStatus: "ended",
      text: "Turn status: ended",
    },
    {
      id: "ev-error",
      type: "error",
      sessionUuid: "sess-1",
      turnUuid: "turn-2",
      turnSeq: 2,
      seq: 0,
      createdAt: "2026-12-18T08:00:04.000Z",
      errorKind: "wake_error",
      text: "build failed to wake",
      matches: [{ field: "text", offset: 0, length: 5 }],
    },
  ];
}

function timelineState(
  overrides: Partial<TranscriptTimelineState> = {},
): TranscriptTimelineState {
  return {
    events: events(),
    loading: false,
    error: false,
    filtered: true,
    appliedQuery: "build",
    queryInput: "build",
    onQueryChange: vi.fn(),
    activeTypes: ALL_TYPES,
    onTypesChange: vi.fn(),
    totalEvents: 4,
    totalMatches: 3,
    matchPosition: { index: 1, total: 3 },
    activeMatchKey: "ev-user:message.text:7",
    canPrevMatch: false,
    canNextMatch: true,
    onPrevMatch: vi.fn(),
    onNextMatch: vi.fn(),
    hasMore: true,
    hasNewer: false,
    loadingMore: false,
    onLoadOlder: vi.fn(),
    onLoadNewer: vi.fn(),
    ...overrides,
  };
}

function renderTranscript(timeline: TranscriptTimelineState) {
  return render(
    <TranscriptView
      session={session()}
      turns={[]}
      title="Build timeline"
      loading={false}
      error={false}
      originConnection={null}
      originOnline={false}
      sessionExecutions={[]}
      executionsByUuid={new Map()}
      hasMoreEarlier={false}
      loadingEarlier={false}
      onLoadEarlier={() => {}}
      timeline={timeline}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => cleanup());

describe("TranscriptView unified timeline mode", () => {
  it("renders all enum event types with highlights and active match", () => {
    const timeline = timelineState();
    renderTranscript(timeline);

    expect(screen.getByTestId("timeline-filtered-results")).toBeTruthy();
    // Highlighted text is split across <mark> nodes, so match on element textContent.
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "P" && element.textContent === "Please build the app",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "P" && element.textContent === "build failed to wake",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("tool-block")).toBeTruthy();
    expect(screen.getByText("Ended")).toBeTruthy();
    expect(screen.getAllByText("build").length).toBeGreaterThan(0);

    const marks = document.querySelectorAll('[data-search-match="true"]');
    expect(marks.length).toBeGreaterThanOrEqual(2);
    const active = document.querySelector('[data-match-active="true"]');
    expect(active?.textContent).toBe("build");
  });

  it("search input + Enter navigate matches and counter shows position", () => {
    const timeline = timelineState();
    renderTranscript(timeline);

    expect(screen.getByTestId("timeline-match-counter").textContent).toBe("1 / 3");
    fireEvent.change(screen.getByLabelText("Search this conversation…"), {
      target: { value: "tests" },
    });
    expect(timeline.onQueryChange).toHaveBeenCalledWith("tests");

    fireEvent.keyDown(screen.getByLabelText("Search this conversation…"), {
      key: "Enter",
    });
    expect(timeline.onNextMatch).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByLabelText("Search this conversation…"), {
      key: "Enter",
      shiftKey: true,
    });
    expect(timeline.onPrevMatch).toHaveBeenCalledTimes(1);
  });

  it("prev/next buttons respect disabled state and invoke handlers", () => {
    const timeline = timelineState();
    renderTranscript(timeline);
    const prev = screen.getByRole("button", { name: "Previous match" });
    const next = screen.getByRole("button", { name: "Next match" });
    expect((prev as HTMLButtonElement).disabled).toBe(true);
    expect((next as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(next);
    expect(timeline.onNextMatch).toHaveBeenCalledTimes(1);
  });

  it("type filter chips toggle types and call onTypesChange in canonical order", () => {
    const onTypesChange = vi.fn();
    const timeline = timelineState({
      activeTypes: ["user", "assistant", "tool", "status", "error"],
      onTypesChange,
    });
    renderTranscript(timeline);
    const toolChip = screen.getByTestId("timeline-type-tool");
    expect(toolChip.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toolChip);
    expect(onTypesChange).toHaveBeenCalledWith(["user", "assistant", "status", "error"]);

    onTypesChange.mockClear();
    cleanup();
    renderTranscript(
      timelineState({ activeTypes: ["user"], onTypesChange }),
    );
    fireEvent.click(screen.getByTestId("timeline-type-error"));
    expect(onTypesChange).toHaveBeenCalledWith(["user", "error"]);
  });

  it("expanding a tool block in filtered results shows input and output", () => {
    renderTranscript(timelineState());
    const preWithText = (text: string) =>
      screen.queryByText(
        (_, element) => element?.tagName === "PRE" && element.textContent === text,
      );
    expect(preWithText('{"command":"build"}')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Bash/ }));
    expect(preWithText('{"command":"build"}')).toBeTruthy();
    expect(preWithText("build succeeded [truncated]")).toBeTruthy();
  });

  it("load older/newer controls call handlers", () => {
    const timeline = timelineState({ hasMore: true, hasNewer: true });
    renderTranscript(timeline);
    fireEvent.click(screen.getByRole("button", { name: /Load older results/i }));
    expect(timeline.onLoadOlder).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: /Load newer results/i }));
    expect(timeline.onLoadNewer).toHaveBeenCalledTimes(1);
  });

  it("empty filtered results show the localized empty state", () => {
    renderTranscript(timelineState({ events: [], totalEvents: 0, totalMatches: 0, matchPosition: null, activeMatchKey: null, canNextMatch: false }));
    expect(screen.getByText("No matching events")).toBeTruthy();
  });
});
