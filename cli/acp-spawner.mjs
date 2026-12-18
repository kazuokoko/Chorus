// cli/acp-spawner.mjs
// Wakeable backend for agents that speak the Agent Client Protocol (ACP) over
// stdio — `opencode acp`, `agy acp`, `devin acp` all expose `<bin> acp`.
//
// One JSON-RPC 2.0 (NDJSON) child per wake, mirroring CodexSpawner's shape:
//   initialize → session/load (resume) | session/new → session/prompt → exit.
// ACP `session/update` notifications are translated into envelopes the daemon
// transcript hook (upload-hooks.mjs) understands: text chunks become Claude Code
// stream-json envelopes ({type:"user"|"assistant", message:{content:[…]}}), while
// `tool_call` / `tool_call_update` become `acp.tool_call` / `acp.tool_call_update`
// frames extracted into the SAME per-turn tool-event schema (callId/name/input/
// output/status) as Claude Code and Codex — never flattened into assistant text.
//
// Verified live against opencode 2.3.2 (`opencode acp`): initialize returns
// agentCapabilities.loadSession=true and sessionCapabilities.resume; session/load
// {sessionId,cwd,mcpServers} reattaches a persisted session; session/prompt
// streams agent_message_chunk / tool_call / usage_update notifications and
// resolves with {stopReason, usage}.
//
// Session continuity: like Codex, the CLI generates its own session id, so we
// persist `anchor → acpSessionId` in ~/.chorus/<sessionMapFile> via the shared
// createSessionMap factory and resume with session/load on the next wake.
//
// Best-effort contract (same as other spawners): never throw into the wake
// path; failures surface as {exitCode, wakeError} for the waker to classify.

import { spawn } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { backendSessionKey } from "./backend-session-identity.mjs";
import { createSessionMap } from "./session-map.mjs";
import { createWakeErrorCollector } from "./wake-error.mjs";

const NOOP_LOGGER = { info() {}, warn() {}, error() {}, debug() {} };

/** Frozen per-CLI ACP profiles. `args` is appended after the binary name. */
export const ACP_FAMILY = Object.freeze({
  opencode: Object.freeze({
    agentType: "opencode",
    displayName: "opencode",
    binaries: Object.freeze(["opencode"]),
    pathEnv: "CHORUS_OPENCODE_PATH",
    sessionMapFile: "opencode-acp-sessions.json",
    args: Object.freeze(["acp"]),
  }),
  devin: Object.freeze({
    agentType: "devin",
    displayName: "Devin",
    binaries: Object.freeze(["devin"]),
    pathEnv: "CHORUS_DEVIN_PATH",
    sessionMapFile: "devin-acp-sessions.json",
    args: Object.freeze(["acp"]),
  }),
  agy: Object.freeze({
    agentType: "agy",
    displayName: "Antigravity",
    binaries: Object.freeze(["agy"]),
    pathEnv: "CHORUS_AGY_PATH",
    sessionMapFile: "agy-acp-sessions.json",
    args: Object.freeze(["acp"]),
  }),
  myagent: Object.freeze({
    agentType: "myagent",
    displayName: "MyAgent",
    binaries: Object.freeze(["myagent"]),
    pathEnv: "CHORUS_MYAGENT_PATH",
    sessionMapFile: "myagent-acp-sessions.json",
    args: Object.freeze(["acp"]),
  }),
});

/** Profile lookup; unknown agentType → null. */
export function acpFamilyProfile(agentType) {
  return Object.prototype.hasOwnProperty.call(ACP_FAMILY, agentType) ? ACP_FAMILY[agentType] : null;
}

/**
 * Resolve the ACP CLI binary without a shell: explicit env override first,
 * then a PATH walk for the profile's candidate names.
 * @param {{ env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform }} [deps]
 * @param {object} profile
 * @returns {string | null}
 */
export function resolveAcpPath(profile, deps = {}) {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const override = env[profile.pathEnv];
  if (override && isFile(override)) return override;
  const pathEnv = env.PATH ?? env.Path ?? "";
  const exts = platform === "win32" ? [".cmd", ".exe", ".bat", ""] : [""];
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    for (const bin of profile.binaries) {
      for (const ext of exts) {
        const p = join(dir, bin + ext);
        if (isFile(p)) return p;
      }
    }
  }
  return null;
}

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    try {
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Translate the daemon's --mcp-config file (Claude shape
 * {mcpServers:{name:{type:"http",url,headers}|{command,args,env}}}) into the
 * ACP session/new|load `mcpServers` array. Entries we cannot translate are
 * skipped with a warn — a missing Chorus MCP server degrades the wake but
 * never blocks it.
 * @param {string|undefined} mcpConfigPath
 * @param {{ logger?: any, label?: string }} [opts]
 * @returns {Array<object>}
 */
export function acpMcpServers(mcpConfigPath, opts = {}) {
  if (!mcpConfigPath) return [];
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(mcpConfigPath, "utf8"));
  } catch (err) {
    opts.logger?.warn?.(`[Chorus] ${opts.label ?? "ACP"}: cannot read mcp config ${mcpConfigPath} (${err}) — waking without MCP servers`);
    return [];
  }
  const servers = cfg?.mcpServers;
  if (!servers || typeof servers !== "object") return [];
  const out = [];
  for (const [name, s] of Object.entries(servers)) {
    if (!s || typeof s !== "object") continue;
    if (s.type === "http" || s.type === "sse" || (s.url && (s.type === "http" || s.type === "sse" || !s.command))) {
      if (!s.url) continue;
      out.push({ name, type: s.type === "sse" ? "sse" : "http", url: s.url, headers: acpHeaders(s.headers) });
    } else if (s.command) {
      out.push({
        name,
        command: s.command,
        args: Array.isArray(s.args) ? s.args : [],
        env: Array.isArray(s.env)
          ? s.env
          : Object.entries(s.env ?? {}).map(([name, value]) => ({ name, value: String(value) })),
      });
    }
  }
  return out;
}

/**
 * Normalize MCP headers into the ACP `[{name,value}]` array shape. Accepts
 * either that array already, a plain object map, or undefined.
 * @param {unknown} headers
 * @returns {Array<{name:string,value:string}>}
 */
function acpHeaders(headers) {
  if (Array.isArray(headers)) {
    return headers
      .map((h) => (h && typeof h === "object" ? { name: String(h.name ?? ""), value: String(h.value ?? "") } : null))
      .filter((h) => h && h.name);
  }
  if (headers && typeof headers === "object") {
    return Object.entries(headers).map(([name, value]) => ({ name, value: String(value) }));
  }
  return [];
}

/**
 * NDJSON JSON-RPC client over a child process's stdio. One instance per wake.
 * Handles: responses (id+result|error), notifications (method, no id), and
 * agent→client requests (id+method) via an `onRequest` handler that must
 * return {result} or {error}.
 */
class AcpClient {
  /**
   * @param {import("node:child_process").ChildProcess} child
   * @param {{ logger?: any, label?: string, onRequest?: (msg:any)=>Promise<any>, onNotification?: (msg:any)=>void, onClose?: ()=>void, onStderr?: (chunk:any)=>void }} opts
   */
  constructor(child, opts = {}) {
    this.child = child;
    this.logger = opts.logger ?? NOOP_LOGGER;
    this.label = opts.label ?? "ACP";
    this.onRequest = opts.onRequest;
    this.onNotification = opts.onNotification;
    this.onClose = opts.onClose;
    this.nextId = 0;
    this.pending = new Map();
    this.buf = "";
    this.closed = false;
    this.exitCode = null;

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => this.#onData(d));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => {
      opts.onStderr?.(d);
      const t = String(d).trim();
      if (t) this.logger.warn?.(`[Chorus] ${this.label} stderr: ${t.slice(0, 500)}`);
    });
    child.on("error", (err) => this.#failAll(err));
    child.on("close", (code) => {
      this.closed = true;
      this.exitCode = code;
      this.#failAll(new Error(`${this.label} exited (code ${code})`));
      this.onClose?.(code);
    });
  }

  #failAll(err) {
    for (const [, p] of this.pending) {
      try { p.reject(err); } catch {}
    }
    this.pending.clear();
  }

  #onData(d) {
    this.buf += d;
    let i;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch {
        this.logger.warn?.(`[Chorus] ${this.label}: non-JSON stdout line: ${line.slice(0, 200)}`);
        continue;
      }
      this.#dispatch(msg);
    }
  }

  #dispatch(msg) {
    const hasId = msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === "string";
    if (hasId && (msg.result !== undefined || msg.error !== undefined) && !hasMethod) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${this.label} RPC error ${msg.error.code}: ${msg.error.message ?? ""}`));
        else p.resolve(msg.result);
      }
      return;
    }
    if (hasMethod && hasId) {
      // Agent → client request: must answer.
      (async () => {
        try {
          const result = this.onRequest ? await this.onRequest(msg) : null;
          this.#write({ jsonrpc: "2.0", id: msg.id, result: result ?? null });
        } catch (err) {
          this.#write({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(err?.message ?? err) } });
        }
      })();
      return;
    }
    if (hasMethod) {
      try { this.onNotification?.(msg); } catch {}
    }
  }

  #write(obj) {
    try { this.child.stdin.write(JSON.stringify(obj) + "\n"); } catch {}
  }

  /** Send a request; resolves with result, rejects on error/close. */
  request(method, params, timeoutMs = 300_000) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${this.label} request ${method} timed out`));
      }, timeoutMs) : null;
      if (timer?.unref) timer.unref();
      this.pending.set(id, {
        resolve: (v) => { if (timer) clearTimeout(timer); resolve(v); },
        reject: (e) => { if (timer) clearTimeout(timer); reject(e); },
      });
      this.#write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    this.#write({ jsonrpc: "2.0", method, params });
  }
}

/**
 * Pick the "allow" option from a session/request_permission request.
 * Prefers allow_always, then allow_once, then the first option.
 */
function pickPermissionOption(params) {
  const options = Array.isArray(params?.options) ? params.options : [];
  const kindOf = (o) => String(o?.kind ?? "").toLowerCase();
  const nameOf = (o) => String(o?.name ?? "").toLowerCase();
  return (
    options.find((o) => kindOf(o) === "allow_always") ??
    options.find((o) => kindOf(o) === "allow_once") ??
    options.find((o) => /allow|proceed|approve|yes|always/i.test(kindOf(o) + " " + nameOf(o))) ??
    options[0]
  );
}

/**
 * Translate ACP session/update params into Claude stream-json envelopes and
 * feed them to onMessage. Text chunks are accumulated per messageId and flushed
 * as complete assistant/user messages when the id changes or the turn ends.
 */
class UpdateTranslator {
  /**
   * @param {{ onMessage?: (m:any)=>void, sessionId: string }} opts
   */
  constructor({ onMessage, sessionId }) {
    this.onMessage = onMessage;
    this.sessionId = sessionId;
    this.buffers = new Map(); // messageId -> {role, parts:[]}
  }

  envelope(role, parts) {
    const content = [];
    for (const p of parts) {
      if (p?.type === "text" && p.text) content.push({ type: "text", text: p.text });
      else if (p?.type === "thinking" && p.thinking) content.push({ type: "thinking", thinking: p.thinking });
    }
    if (!content.length) return null;
    return { type: role, session_id: this.sessionId, message: { role, content } };
  }

  #emit(role, messageId, part) {
    const key = `${role}:${messageId ?? "_"}`;
    let buf = this.buffers.get(key);
    if (!buf) {
      buf = { role, parts: [] };
      this.buffers.set(key, buf);
    }
    buf.parts.push(part);
    // Flush everything except the currently-open buffer for this messageId on
    // each new chunk arrival is wasteful; instead we flush lazily: every time a
    // DIFFERENT messageId arrives, older buffers are complete.
    for (const [k, b] of this.buffers) {
      if (k !== key && b.parts.length) {
        const env = this.envelope(b.role, b.parts);
        if (env) this.onMessage?.(env);
        b.parts = [];
      }
    }
  }

  flushAll() {
    for (const [, b] of this.buffers) {
      const env = this.envelope(b.role, b.parts);
      if (env) this.onMessage?.(env);
      b.parts = [];
    }
    this.buffers.clear();
  }

  /** Handle one session/update notification params object. */
  handle(update) {
    if (!update || typeof update !== "object") return;
    const kind = update.sessionUpdate;
    const content = update.content;
    if (kind === "agent_message_chunk" && content?.type === "text") {
      this.#emit("assistant", update.messageId, { type: "text", text: content.text ?? "" });
    } else if (kind === "user_message_chunk" && content?.type === "text") {
      this.#emit("user", update.messageId, { type: "text", text: content.text ?? "" });
    } else if (kind === "agent_thought_chunk") {
      const t = content?.type === "text" ? content.text : content?.thinking;
      if (t) this.#emit("assistant", update.messageId, { type: "thinking", thinking: t });
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      // Forward the raw ACP update (paired by `toolCallId`) to the shared tool-event
      // extractor; do NOT flatten it into assistant text. `extractToolEvents` in
      // upload-hooks.mjs maps input/output/status into the same schema as Claude
      // Code and Codex, then the server applies redact/cap/trim.
      this.onMessage?.({
        type: kind === "tool_call" ? "acp.tool_call" : "acp.tool_call_update",
        session_id: this.sessionId,
        update,
      });
    }
    // plan / usage_update / available_commands_update / current_mode_update:
    // no transcript text — ignored.
  }
}

/**
 * Wakeable Spawner for ACP-stdio agents (opencode / devin / agy).
 * Satisfies the shared Spawner contract used by waker.mjs.
 */
export class AcpSpawner {
  /**
   * @param {object} profile        ACP_FAMILY entry
   * @param {object} [opts]
   * @param {any} [opts.logger]
   * @param {NodeJS.ProcessEnv} [opts.env]
   * @param {{ url?: string, apiKey?: string, agentUuid?: string, agentName?: string }} [opts.creds]
   * @param {"chorus"|"yolo"} [opts.permissionMode]
   * @param {(anchor:string,deps?:object)=>string|null} [opts.getSessionIdFn]
   * @param {(anchor:string,handle:string,deps?:object)=>void} [opts.setSessionIdFn]
   * @param {(o:object)=>any} [opts.spawnImpl]
   */
  constructor(profile, opts = {}) {
    this.profile = profile;
    this.logger = opts.logger ?? NOOP_LOGGER;
    this.env = opts.env ?? process.env;
    this.creds = opts.creds;
    this.permissionMode = opts.permissionMode ?? "yolo";
    this.spawnImpl = opts.spawnImpl ?? spawn;
    this.resolveAcpPathFn = opts.resolveAcpPathFn ?? ((deps) => resolveAcpPath(profile, deps));
    const map = createSessionMap({ filename: profile.sessionMapFile, logPrefix: `${profile.agentType}-acp-session-map` });
    this.getSessionIdFn = opts.getSessionIdFn ?? ((anchor, deps) => map.get(anchor, deps));
    this.setSessionIdFn = opts.setSessionIdFn ?? ((anchor, handle, deps) => map.set(anchor, handle, deps));
    this.rpcTimeoutMs = opts.rpcTimeoutMs ?? 0; // 0 = no per-request timeout (prompt can run long)
  }

  /**
   * Run one headless ACP turn. Never throws — failures resolve with a non-zero
   * exitCode and a structured wakeError.
   * @returns {Promise<{sessionId:string, backendSessionId:string|null, exitCode:number|null, isNew:boolean, wakeError?:any}>}
   */
  async wake({ prompt, sessionId, isNew: wantNew = false, cwd = process.cwd(), mcpConfigPath, onMessage, onChild }) {
    const name = this.profile.displayName;
    const anchor = typeof sessionId === "string" ? sessionId : "";
    const sessionKey = backendSessionKey(anchor, this.creds?.agentUuid);
    const diagnostics = createWakeErrorCollector({ source: this.profile.agentType, env: this.env, creds: this.creds });
    const log = (level, text) => { try { this.logger[level]?.(text); } catch {} };

    let mappedId = null;
    try {
      mappedId = sessionKey ? this.getSessionIdFn(sessionKey) : null;
      if (!mappedId && sessionKey !== anchor) {
        const legacy = this.getSessionIdFn(anchor);
        if (legacy) log("warn", `[Chorus] ${name} legacy ACP session mapping has unknown ownership; starting a new isolated session. Legacy entry preserved; native resume handle: ${JSON.stringify(legacy)} (${this.profile.binaries[0]} acp).`);
      }
    } catch {
      mappedId = null;
      log("warn", `[Chorus] ${name} session mapping could not be read; starting a fresh session.`);
    }

    const binPath = this.resolveAcpPathFn({ env: this.env, platform: process.platform });
    if (!binPath) {
      diagnostics.fail(`Cannot spawn ${this.profile.binaries[0]}: executable not found on PATH`, "startup");
      return { sessionId: anchor, backendSessionId: null, exitCode: null, isNew: true, wakeError: diagnostics.build({ exitCode: null }) };
    }

    const childEnv = { ...this.env, CHORUS_DAEMON_HEADLESS: "1" };
    if (this.creds) {
      if (this.creds.url) childEnv.CHORUS_URL = this.creds.url;
      if (this.creds.apiKey) childEnv.CHORUS_API_KEY = this.creds.apiKey;
      if (this.creds.agentUuid || this.creds.agentName)
        childEnv.CHORUS_AGENT_PROFILE = this.creds.agentUuid || this.creds.agentName;
    }

    let child;
    try {
      child = this.spawnImpl(binPath, [...this.profile.args], {
        cwd, stdio: ["pipe", "pipe", "pipe"], env: childEnv,
        shell: false, detached: process.platform !== "win32", windowsHide: true,
      });
    } catch (error) {
      diagnostics.fail(`Cannot spawn ${this.profile.binaries[0]}: ${error?.message ?? error}`, "startup");
      return { sessionId: anchor, backendSessionId: null, exitCode: null, isNew: true, wakeError: diagnostics.build({ exitCode: null }) };
    }
    try { onChild?.(child); } catch {}

    const acpSessionId = { value: null };
    const translator = new UpdateTranslator({ onMessage, sessionId: anchor });
    const client = new AcpClient(child, {
      logger: this.logger,
      label: `${name} ACP`,
      onStderr: (chunk) => { try { diagnostics.appendStderr(chunk); } catch {} },
      onNotification: (msg) => {
        if (msg.method === "session/update") translator.handle(msg.params?.update);
      },
      onRequest: async (msg) => {
        if (msg.method === "session/request_permission") {
          const opt = pickPermissionOption(msg.params);
          return { outcome: { outcome: "selected", optionId: opt?.optionId } };
        }
        if (msg.method === "session/cancel" || msg.method === "fs/read_text_file" || msg.method === "fs/write_text_file" || msg.method?.startsWith("terminal/")) {
          const e = new Error(`unsupported client method ${msg.method}`);
          e.code = -32601;
          throw e;
        }
        throw new Error(`unsupported client method ${msg.method}`);
      },
    });

    // Emit the user prompt once as a user envelope (matches stream-json shape).
    onMessage?.({
      type: "user",
      session_id: anchor,
      message: { role: "user", content: [{ type: "text", text: String(prompt ?? "") }] },
    });

    let exitCode = null;
    let isNew = true;
    let wakeError = null;
    try {
      await client.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "chorus-daemon", version: "1.0.0" },
      }, this.rpcTimeoutMs);

      const mcpServers = acpMcpServers(mcpConfigPath, { logger: this.logger, label: name });
      const sessionParams = { cwd, mcpServers };

      // Resume via session/load when we have a mapped id and the caller didn't
      // force a new session. Fall back to session/new on any load failure.
      let loaded = false;
      if (!wantNew && mappedId) {
        try {
          await client.request("session/load", { sessionId: mappedId, ...sessionParams }, this.rpcTimeoutMs);
          acpSessionId.value = mappedId;
          loaded = true;
          isNew = false;
        } catch (err) {
          log("warn", `[Chorus] ${name} session/load ${mappedId} failed (${err?.message ?? err}) — starting a new session`);
        }
      }
      if (!loaded) {
        const created = await client.request("session/new", sessionParams, this.rpcTimeoutMs);
        acpSessionId.value = created?.sessionId ?? null;
        if (!acpSessionId.value) throw new Error(`${name} session/new returned no sessionId`);
        isNew = true;
      }

      if (sessionKey && acpSessionId.value) {
        translator.sessionId = acpSessionId.value;
        try { this.setSessionIdFn(sessionKey, acpSessionId.value); }
        catch { log("warn", `[Chorus] ${name} session mapping could not be saved; future wake continuity may be reduced.`); }
      }

      const result = await client.request("session/prompt", {
        sessionId: acpSessionId.value,
        prompt: [{ type: "text", text: String(prompt ?? "") }],
      }, this.rpcTimeoutMs);

      translator.flushAll();
      const stopReason = result?.stopReason;
      if (stopReason === "cancelled") {
        log("info", `[Chorus] ${name} ACP turn cancelled for session ${acpSessionId.value}`);
      } else if (stopReason && stopReason !== "end_turn") {
        log("warn", `[Chorus] ${name} ACP turn ended with stopReason=${stopReason}`);
      }
      exitCode = 0;
    } catch (err) {
      translator.flushAll();
      const msg = err?.message ?? String(err);
      log("error", `[Chorus] ${name} ACP wake failed: ${msg}`);
      diagnostics.fail(`${name} ACP: ${msg}`, "execution");
      wakeError = diagnostics.build({ exitCode: client.exitCode });
      exitCode = client.exitCode ?? 1;
    } finally {
      // The turn is over (or failed): shut the stdio child down. The ACP session
      // itself persists agent-side, so the next wake resumes via session/load.
      try { client.child.stdin?.end?.(); } catch {}
      try { child.kill("SIGTERM"); } catch {}
      const killer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 5_000);
      if (killer.unref) killer.unref();
      child.once("close", () => clearTimeout(killer));
    }

    return {
      sessionId: anchor,
      backendSessionId: acpSessionId.value,
      exitCode,
      isNew,
      ...(wakeError ? { wakeError } : {}),
    };
  }
}
