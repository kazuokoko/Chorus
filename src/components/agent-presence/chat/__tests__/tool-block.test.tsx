// @vitest-environment jsdom
//
// ToolBlock + TurnBand tool integration: collapsed by default, expand shows full
// input/output, long fields have a show-more toggle, and the `[truncated]` marker
// is surfaced. Agent turns without tool events keep rendering plain text.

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

import { ToolBlock } from "../tool-block";
import { TurnBand } from "../turn-band";
import type {
  ToolEventView,
  TurnWithMessagesView,
} from "@/services/daemon-session.service";

const LONG_OUTPUT = `${"line\n".repeat(20)}final [truncated]`;

function toolEvent(overrides: Partial<ToolEventView> = {}): ToolEventView {
  return {
    uuid: "tool-1",
    turnUuid: "turn-1",
    callId: "call-1",
    name: "Bash",
    input: '{"command":"pnpm test"}',
    output: LONG_OUTPUT,
    status: "completed",
    seq: 2,
    createdAt: "2026-12-18T08:00:00.000Z",
    updatedAt: "2026-12-18T08:00:01.000Z",
    ...overrides,
  };
}

function turn(overrides: Partial<TurnWithMessagesView> = {}): TurnWithMessagesView {
  return {
    uuid: "turn-1",
    sessionUuid: "sess-1",
    backendSessionId: null,
    seq: 1,
    trigger: "task_assigned",
    promptText: null,
    status: "ended",
    interruptedReason: null,
    relayError: null,
    usage: null,
    executionUuid: null,
    startedAt: "2026-12-18T07:59:00.000Z",
    endedAt: "2026-12-18T08:01:00.000Z",
    createdAt: "2026-12-18T07:58:00.000Z",
    messages: [],
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe("ToolBlock expand / collapse", () => {
  it("collapsed by default; expanding shows full input and output with [truncated]", () => {
    render(<ToolBlock toolEvent={toolEvent()} />);
    expect(screen.queryByText('{"command":"pnpm test"}')).toBeNull();
    expect(screen.queryByText(/final \[truncated\]/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Bash/ }));

    expect(screen.getByText("Input")).toBeTruthy();
    expect(screen.getByText("Output")).toBeTruthy();
    expect(screen.getByText('{"command":"pnpm test"}')).toBeTruthy();
    expect(screen.getByText(/final \[truncated\]/)).toBeTruthy();
    expect(screen.getByTestId("tool-truncated-badge")).toBeTruthy();
  });

  it("long output exposes a Show more / Show less toggle", () => {
    render(<ToolBlock toolEvent={toolEvent()} />);
    fireEvent.click(screen.getByRole("button", { name: /Bash/ }));
    const toggle = screen.getByTestId("tool-field-toggle");
    expect(toggle.textContent).toBe("Show more");
    fireEvent.click(toggle);
    expect(toggle.textContent).toBe("Show less");
  });

  it("shows localized no-input/no-output when fields are null", () => {
    render(
      <ToolBlock toolEvent={toolEvent({ input: null, output: null })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Bash/ }));
    expect(screen.getByText("No input recorded")).toBeTruthy();
    expect(screen.getByText("No output recorded")).toBeTruthy();
  });

  it("auto-opens when the active search match lands inside the tool block", () => {
    render(
      <ToolBlock
        toolEvent={toolEvent()}
        eventId="tool-1"
        matches={[{ field: "toolEvent.input", offset: 17, length: 4 }]}
        query="test"
        activeMatchKey="tool-1:toolEvent.input:17"
      />,
    );
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "PRE" &&
          element.textContent === '{"command":"pnpm test"}',
      ),
    ).toBeTruthy();
    expect(document.querySelector('[data-match-active="true"]')?.textContent).toBe(
      "test",
    );
  });

  it("renders tool error status with a dark-mode-safe destructive tone", () => {
    render(<ToolBlock toolEvent={toolEvent({ status: "error" })} />);
    const block = screen.getByTestId("tool-block");
    expect(block.getAttribute("data-tool-status")).toBe("error");
    expect(screen.getByText("Failed")).toBeTruthy();
  });
});

describe("TurnBand tool events", () => {
  it("renders tool events inline alongside messages and keeps plain-text turns working", () => {
    const withTool = {
      ...turn(),
      messages: [
        {
          uuid: "msg-1",
          turnUuid: "turn-1",
          role: "assistant",
          text: "I will run the tests.",
          seq: 1,
          createdAt: "2026-12-18T08:00:00.000Z",
        },
      ],
      toolEvents: [toolEvent()],
    };
    render(<TurnBand turn={withTool} agentName="Alpha" linkedExecution={null} />);
    expect(screen.getByText("I will run the tests.")).toBeTruthy();
    expect(screen.getByTestId("tool-block")).toBeTruthy();
  });

  it("agent without tool events still shows text and no tool block", () => {
    const noTools = {
      ...turn(),
      messages: [
        {
          uuid: "msg-2",
          turnUuid: "turn-1",
          role: "assistant",
          text: "Plain reply without tool calls",
          seq: 1,
          createdAt: "2026-12-18T08:00:00.000Z",
        },
      ],
    };
    render(<TurnBand turn={noTools} agentName="Alpha" linkedExecution={null} />);
    expect(screen.getByText("Plain reply without tool calls")).toBeTruthy();
    expect(screen.queryByTestId("tool-block")).toBeNull();
  });
});
