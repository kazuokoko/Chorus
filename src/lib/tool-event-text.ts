// src/lib/tool-event-text.ts
// Server-side text boundary for persisted daemon TOOL EVENTS (daemon tool-event log).
//
// Tool input/output is the single most secret-prone text the daemon relays (a shell
// command can echo an API key, a `Read` of `.env` can return one). Two independent
// guards are enforced HERE, in the service, before any row is written — never trusted
// from the daemon:
//   1. REDACTION — credential shapes are replaced with `[redacted]` (AKIA access keys,
//      GitHub `ghp_`/`gho_`/… tokens, provider `sk-` keys, PEM private-key blocks), on
//      top of the `cho_`/`Bearer`/terminal-control scrub already used by daemon wake
//      errors (reused, not duplicated — `sanitizeWakeErrorText`).
//   2. CAPPING — each input/output field is capped at 64 KiB with a trailing
//      `[truncated]` marker so one pathological tool result cannot bloat the DB or the
//      conversation payload. The daemon caps too (defense-in-depth against an oversized
//      HTTP body), but the server is the authoritative boundary.
//
// Pure and dependency-light so it can be unit-tested in isolation and reused by any
// route/service that ingests daemon-produced text.

import { sanitizeWakeErrorText } from "@/lib/daemon-wake-error";

/** Hard cap for one tool-event input or output field: 64 KiB (UTF-8 bytes). */
export const TOOL_EVENT_TEXT_LIMIT_BYTES = 64 * 1024;

/** Marker appended when a field exceeded {@link TOOL_EVENT_TEXT_LIMIT_BYTES}. */
export const TOOL_EVENT_TRUNCATED_MARKER = "\n[truncated]";

// Credential shapes that must never be persisted verbatim. Kept deliberately broad:
// over-redacting a tool log is harmless, leaking a live key is not.
//
// A leading `\b` is not enough: tool input is often persisted as a JSON string, so a
// newline is stored as the two characters `\` + `n` and a token at the start of the next
// line is immediately preceded by the word char `n`. Use a boundary that accepts start
// of text, any non-token separator (space, quote, `=`, real newline) and a JSON escape
// sequence `\n`/`\r`/`\t`. It still rejects a token glued to a preceding word char, so
// ordinary words like `task-…` or `disk-…` are not mangled.
const CREDENTIAL_BEFORE = String.raw`(?:^|(?<=[^A-Za-z0-9_-])|(?<=\\[nrt]))`;
const CREDENTIAL_PATTERNS: Array<[RegExp, string]> = [
  // AWS access key id.
  [new RegExp(`${CREDENTIAL_BEFORE}AKIA[0-9A-Z]{16}(?![A-Za-z0-9_])`, "g"), "[redacted]"],
  // GitHub personal/oauth/user/server/refresh tokens and fine-grained PATs.
  [new RegExp(`${CREDENTIAL_BEFORE}gh[pousr]_[A-Za-z0-9]{10,}(?![A-Za-z0-9_])`, "g"), "[redacted]"],
  [new RegExp(`${CREDENTIAL_BEFORE}github_pat_[A-Za-z0-9_]{10,}(?![A-Za-z0-9_])`, "g"), "[redacted]"],
  // Provider API keys (OpenAI `sk-…`, Anthropic `sk-ant-…`, project-scoped `sk-proj-…`).
  [new RegExp(`${CREDENTIAL_BEFORE}sk-[A-Za-z0-9_-]{8,}(?![A-Za-z0-9_-])`, "g"), "[redacted]"],
  // PEM private-key blocks (RSA/EC/OPENSSH/PGP/…). Complete blocks first, then an
  // unterminated BEGIN block (a truncated tool output is still a leak).
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[redacted private key]"],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g, "[redacted private key]"],
];

/**
 * Redact credential-shaped spans from free-form tool text.
 *
 * Reuses `sanitizeWakeErrorText` for the shared baseline (CSI/OSC terminal escapes,
 * nonprinting control characters, `cho_` agent keys, `Bearer <token>`, and the live
 * `CHORUS_API_KEY` env value), then applies the tool-log-specific credential patterns.
 * Never throws; non-secret text is returned unchanged apart from that baseline scrub.
 * / Che các đoạn giống thông tin xác thực trong văn bản tool; dùng chung baseline của
 * wake-error rồi áp thêm pattern secret của tool log. Không bao giờ throw.
 *
 * @param text Raw tool input/output text. / Văn bản input/output thô.
 * @returns The same text with recognized secrets replaced by `[redacted]`. / Văn bản đã che secret.
 */
export function redactToolEventText(text: string): string {
  let cleaned = sanitizeWakeErrorText(text);
  for (const [pattern, replacement] of CREDENTIAL_PATTERNS) {
    cleaned = cleaned.replace(pattern, replacement);
  }
  return cleaned;
}

/**
 * Cap a tool-event field at {@link TOOL_EVENT_TEXT_LIMIT_BYTES} UTF-8 bytes, appending
 * {@link TOOL_EVENT_TRUNCATED_MARKER} when truncation happened. Byte-aware (not a blind
 * `slice`) so a multi-byte string never exceeds the budget, and surrogate pairs are
 * never split in half.
 * / Cắt trường tool event ở 64 KiB UTF-8, thêm marker khi bị cắt; không vượt ngân sách
 * byte và không tách đôi surrogate.
 *
 * @param text Already-redacted text. / Văn bản đã che secret.
 * @returns The original text when within budget, otherwise a capped prefix + marker. / Văn bản gốc hoặc phần đã cắt + marker.
 */
export function capToolEventText(text: string): string {
  if (Buffer.byteLength(text, "utf8") <= TOOL_EVENT_TEXT_LIMIT_BYTES) return text;

  const budget = TOOL_EVENT_TEXT_LIMIT_BYTES - Buffer.byteLength(TOOL_EVENT_TRUNCATED_MARKER, "utf8");
  // Largest code-unit prefix whose UTF-8 size fits the budget (monotonic → binary search).
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (Buffer.byteLength(text.slice(0, mid), "utf8") <= budget) low = mid;
    else high = mid - 1;
  }
  // Do not leave half of a surrogate pair at the cut point.
  const lastCode = text.charCodeAt(low - 1);
  if (low > 0 && lastCode >= 0xd800 && lastCode <= 0xdbff) low -= 1;
  return text.slice(0, low) + TOOL_EVENT_TRUNCATED_MARKER;
}

/**
 * Normalize one inbound tool-event field: redact secrets, then cap at 64 KiB.
 * `null`/`undefined` stay `null` (an absent input or output is meaningful and must not
 * become an empty string that overwrites prior data on upsert).
 * / Chuẩn hóa một trường tool event đầu vào: che secret rồi cắt 64 KiB; null/undefined
 * giữ nguyên null để không ghi đè dữ liệu cũ khi upsert.
 *
 * @param text Inbound raw field value. / Giá trị trường thô đầu vào.
 * @returns Redacted + capped text, or `null` when the field was absent. / Văn bản đã che + cắt, hoặc null nếu thiếu.
 */
export function normalizeToolEventText(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null;
  return capToolEventText(redactToolEventText(text));
}
