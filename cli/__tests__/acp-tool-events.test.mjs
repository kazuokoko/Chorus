// ACP tool-event capture (task 5ad48006).
// Verifies that acp-spawner forwards session/update tool_call / tool_call_update
// as ACP tool frames (not flattened "[tool] ..." transcript text), that the shared
// extractor pairs them by callId into the same schema as Claude Code/Codex, and
// that the daemon caps oversized input/output before POSTing the transcript batch.
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { ACP_FAMILY, AcpSpawner } from "../acp-spawner.mjs";
import {
  TOOL_EVENT_TEXT_LIMIT_BYTES,
  createTranscriptUploadHooks,
  extractToolEvents,
  extractTranscriptText,
} from "../upload-hooks.mjs";

const SID = "33333333-3333-4333-8333-333333333333";
const silent = { info() {}, warn() {}, error() {} };

const ACP_TOOL_CALL = {
  type: "acp.tool_call",
  session_id: SID,
  update: {
    sessionUpdate: "tool_call",
    toolCallId: "call_1",
    title: "Read config",
    name: "read_file",
    kind: "read",
    status: "pending",
    rawInput: { path: "/etc/hosts" },
  },
};
const ACP_TOOL_UPDATE = {
  type: "acp.tool_call_update",
  session_id: SID,
  update: {
    sessionUpdate: "tool_call_update",
    toolCallId: "call_1",
    status: "completed",
    rawOutput: { content: "127.0.0.1 localhost" },
  },
};

function acpChild(onUpdate) {
  const child = new EventEmitter();
  const stdout = new EventEmitter();
  stdout.setEncoding = vi.fn();
  child.stdout = stdout;
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = vi.fn();
  const stdin = new EventEmitter();
  stdin.write = vi.fn((line) => {
    const request = JSON.parse(line);
    const reply = (result) => {
      queueMicrotask(() => {
        child.stdout.emit(
          "data",
          JSON.stringify({ jsonrpc: "2.0", id: request.id, result }) + "\n",
        );
      });
    };
    if (request.method === "initialize") reply({ protocolVersion: 1 });
    else if (request.method === "session/new") reply({ sessionId: "acp-sess-1" });
    else if (request.method === "session/prompt") {
      queueMicrotask(() => {
        for (const update of onUpdate(request.params.sessionId)) {
          child.stdout.emit(
            "data",
            JSON.stringify({
              jsonrpc: "2.0",
              method: "session/update",
              params: { sessionId: request.params.sessionId, update },
            }) + "\n",
          );
        }
        child.stdout.emit(
          "data",
          JSON.stringify({ jsonrpc: "2.0", id: request.id, result: { stopReason: "end_turn" } }) + "\n",
        );
      });
    }
    return true;
  });
  stdin.end = vi.fn();
  child.stdin = stdin;
  child.kill = vi.fn();
  return child;
}

describe("extractToolEvents — ACP tool_call / tool_call_update", () => {
  it("maps initial tool_call to a running event with rawInput JSON and programmatic name", () => {
    expect(extractToolEvents(ACP_TOOL_CALL)).toEqual([
      {
        callId: "call_1",
        name: "read_file",
        input: JSON.stringify({ path: "/etc/hosts" }),
        status: "running",
      },
    ]);
    expect(extractTranscriptText(ACP_TOOL_CALL)).toBeNull();
  });

  it("maps completed/failed updates by callId with rawOutput / error status", () => {
    expect(extractToolEvents(ACP_TOOL_UPDATE)).toEqual([
      {
        callId: "call_1",
        output: JSON.stringify({ content: "127.0.0.1 localhost" }),
        status: "completed",
      },
    ]);
    expect(
      extractToolEvents({
        type: "acp.tool_call_update",
        update: { toolCallId: "call_1", status: "failed" },
      }),
    ).toEqual([{ callId: "call_1", status: "error" }]);
  });

  it("leaves omitted/null rawInput + status untouched on updates, and picks up late rawInput", () => {
    expect(
      extractToolEvents({
        type: "acp.tool_call_update",
        update: { toolCallId: "call_1", rawInput: null },
      }),
    ).toEqual([{ callId: "call_1" }]);
    expect(
      extractToolEvents({
        type: "acp.tool_call_update",
        update: { toolCallId: "call_1", rawInput: { path: "/tmp/a" }, status: "in_progress" },
      }),
    ).toEqual([
      {
        callId: "call_1",
        input: JSON.stringify({ path: "/tmp/a" }),
        status: "running",
      },
    ]);
  });

  it("uses title/kind fallback on the initial call but never lets an update title rename it", () => {
    expect(
      extractToolEvents({
        type: "acp.tool_call",
        update: { toolCallId: "c", title: "List files", status: "pending" },
      }),
    ).toEqual([{ callId: "c", name: "List files", status: "running" }]);
    expect(
      extractToolEvents({
        type: "acp.tool_call_update",
        update: { toolCallId: "c", title: "Renamed", status: "completed" },
      }),
    ).toEqual([{ callId: "c", status: "completed" }]);
  });

  it("flattens content updates (text, diff, terminal) and prefers rawOutput when both exist", () => {
    expect(
      extractToolEvents({
        type: "acp.tool_call_update",
        update: {
          toolCallId: "c2",
          status: "in_progress",
          content: [
            { type: "content", content: { type: "text", text: "Found 3 files" } },
            { type: "diff", path: "/a.ts", oldText: "a", newText: "b" },
            { type: "terminal", terminalId: "term_1" },
          ],
        },
      }),
    ).toEqual([
      {
        callId: "c2",
        output: [
          "Found 3 files",
          JSON.stringify({ type: "diff", path: "/a.ts", oldText: "a", newText: "b" }),
          JSON.stringify({ type: "terminal", terminalId: "term_1" }),
        ].join("\n"),
        status: "running",
      },
    ]);
    expect(
      extractToolEvents({
        type: "acp.tool_call_update",
        update: {
          toolCallId: "c2",
          status: "completed",
          rawOutput: "final",
          content: [{ type: "content", content: { type: "text", text: "stale" } }],
        },
      }),
    ).toEqual([{ callId: "c2", output: "final", status: "completed" }]);
  });

  it("ignores frames without callId, and caps oversized output at 64 KiB", () => {
    expect(
      extractToolEvents({ type: "acp.tool_call", update: { title: "no id" } }),
    ).toEqual([]);
    const huge = "y".repeat(TOOL_EVENT_TEXT_LIMIT_BYTES + 100);
    const [event] = extractToolEvents({
      type: "acp.tool_call_update",
      update: { toolCallId: "big", status: "completed", rawOutput: huge },
    });
    expect(event.callId).toBe("big");
    expect(Buffer.byteLength(event.output, "utf8")).toBeLessThanOrEqual(TOOL_EVENT_TEXT_LIMIT_BYTES);
    expect(event.output.endsWith("\n[truncated]")).toBe(true);
  });
});

describe("AcpSpawner — forwards tool updates as tool frames, not [tool] text", () => {
  it("emits paired ACP tool frames and assistant text without flattening tools into text", async () => {
    const child = acpChild(() => [
      {
        sessionUpdate: "tool_call",
        toolCallId: "call_1",
        title: "Read config",
        name: "read_file",
        status: "pending",
        rawInput: { path: "/etc/hosts" },
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call_1",
        status: "completed",
        rawOutput: "127.0.0.1 localhost",
      },
      {
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "Read it." },
      },
    ]);
    const messages = [];
    const spawner = new AcpSpawner(ACP_FAMILY.opencode, {
      logger: silent,
      env: { PATH: "" },
      spawnImpl: () => child,
      resolveAcpPathFn: () => "/fake/opencode",
      getSessionIdFn: () => null,
      setSessionIdFn: vi.fn(),
    });
    const result = await spawner.wake({
      prompt: "go",
      sessionId: SID,
      isNew: true,
      onMessage: (message) => messages.push(message),
    });

    expect(result.exitCode).toBe(0);
    const transcript = messages.map(extractTranscriptText).filter(Boolean);
    expect(transcript).toEqual([
      { role: "user", text: "go" },
      { role: "assistant", text: "Read it." },
    ]);
    expect(transcript.some((m) => m.text.includes("[tool]"))).toBe(false);

    const toolFrames = messages.filter((m) => extractToolEvents(m).length > 0);
    expect(toolFrames.map((m) => m.type)).toEqual(["acp.tool_call", "acp.tool_call_update"]);
    expect(toolFrames.flatMap(extractToolEvents)).toEqual([
      {
        callId: "call_1",
        name: "read_file",
        input: JSON.stringify({ path: "/etc/hosts" }),
        status: "running",
      },
      { callId: "call_1", output: "127.0.0.1 localhost", status: "completed" },
    ]);
  });

  it("uploads ACP tool events through the same transcript batch as Claude/Codex", async () => {
    const child = acpChild(() => [
      {
        sessionUpdate: "tool_call",
        toolCallId: "call_9",
        title: "Run ls",
        kind: "execute",
        status: "pending",
        rawInput: { command: "ls" },
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call_9",
        status: "failed",
        rawOutput: "permission denied",
      },
    ]);
    const messages = [];
    const spawner = new AcpSpawner(ACP_FAMILY.opencode, {
      logger: silent,
      env: { PATH: "" },
      spawnImpl: () => child,
      resolveAcpPathFn: () => "/fake/opencode",
      getSessionIdFn: () => null,
      setSessionIdFn: vi.fn(),
    });
    await spawner.wake({
      prompt: "go",
      sessionId: SID,
      isNew: true,
      onMessage: (message) => messages.push(message),
    });

    const posts = [];
    const hooks = createTranscriptUploadHooks({
      url: "https://chorus.test",
      apiKey: "cho_test",
      logger: silent,
      batchDelayMs: 60_000,
      fetchImpl: vi.fn(async (url, init) => {
        posts.push({ url: String(url), body: JSON.parse(init.body) });
        return { ok: true, status: 200, async json() { return { success: true, data: {} }; } };
      }),
    });
    await hooks.onSessionStart({ sessionId: SID, isNew: true });
    for (const message of messages) {
      await hooks.onTranscriptMessage({ sessionId: SID, message });
    }
    await hooks.onSessionEnd({ sessionId: SID });

    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe("https://chorus.test/api/daemon/transcript");
    expect(posts[0].body.toolEvents).toEqual([
      {
        callId: "call_9",
        name: "Run ls",
        input: JSON.stringify({ command: "ls" }),
        status: "running",
      },
      { callId: "call_9", output: "permission denied", status: "error" },
    ]);
  });
});
