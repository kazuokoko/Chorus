// src/lib/__tests__/tool-event-text.test.ts
// Unit tests for the server-side tool-event text boundary: secret redaction and the
// 64 KiB cap with a `[truncated]` marker. These run before any row is written, so the
// cases are the exact credentials a shell/Read tool could surface.
import { describe, expect, it } from "vitest";
import {
  TOOL_EVENT_TEXT_LIMIT_BYTES,
  TOOL_EVENT_TRUNCATED_MARKER,
  capToolEventText,
  normalizeToolEventText,
  redactToolEventText,
} from "../tool-event-text";

describe("redactToolEventText", () => {
  it("redacts AWS access key ids", () => {
    expect(redactToolEventText("key=AKIAIOSFODNN7EXAMPLE done")).toBe("key=[redacted] done");
  });

  it("redacts GitHub tokens", () => {
    expect(redactToolEventText(`token ${"ghp_"}${"a".repeat(36)}`)).toBe("token [redacted]");
  });

  it("redacts provider sk- keys", () => {
    expect(redactToolEventText(`OPENAI_API_KEY=sk-proj-${"A".repeat(24)}`)).toBe(
      "OPENAI_API_KEY=[redacted]",
    );
  });

  it("redacts a complete PEM private-key block", () => {
    const text = [
      "before",
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEA...",
      "-----END RSA PRIVATE KEY-----",
      "after",
    ].join("\n");
    expect(redactToolEventText(text)).toBe("before\n[redacted private key]\nafter");
  });

  it("redacts an unterminated PEM private-key block (truncated output)", () => {
    const text = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA";
    expect(redactToolEventText(text)).toBe("[redacted private key]");
  });

  it("reuses the wake-error baseline: cho_ keys, Bearer tokens and ANSI escapes", () => {
    const text = "\u001b[31mAuthorization: Bearer provider.token\u001b[0m cho_fixture-key";
    expect(redactToolEventText(text)).toBe("Authorization: Bearer [redacted] [redacted]");
  });

  it("leaves ordinary tool text untouched", () => {
    const text = 'ls -la\nfile.txt\n{"path":"/tmp/a"}';
    expect(redactToolEventText(text)).toBe(text);
  });

  it("redacts secrets at the start of lines in JSON-serialized tool input", () => {
    const input = JSON.stringify({
      command:
        "printf 'X\nAKIAIOSFODNN7EXAMPLE\nghp_1234567890abcdefghijklmnopqrstuvwxyz\nsk-ant-api03-FAKE1234567890abcdefghijklmnop'",
    });
    const out = redactToolEventText(input);
    expect(out).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(out).not.toContain("ghp_1234567890");
    expect(out).not.toContain("sk-ant-api03");
    expect(out).toBe(
      JSON.stringify({
        command: "printf 'X\n[redacted]\n[redacted]\n[redacted]'",
      }),
    );
  });

  it("redacts secrets at line start and after space, quote or equals", () => {
    expect(redactToolEventText("AKIAIOSFODNN7EXAMPLE")).toBe("[redacted]");
    expect(redactToolEventText("x\nghp_1234567890abcdef")).toBe("x\n[redacted]");
    expect(redactToolEventText('{"k":"sk-ant-abcdefgh1234"}')).toBe(
      '{"k":"[redacted]"}',
    );
    expect(redactToolEventText("github_pat_abc123def456ghi789")).toBe("[redacted]");
    expect(redactToolEventText("K=sk-proj-abcdefgh1234")).toBe("K=[redacted]");
  });

  it("does not redact ordinary words that merely contain a token prefix", () => {
    const text = "task-1234567890abcdef disk-ABCDEFGH12345678 tasker sk-learn";
    expect(redactToolEventText(text)).toBe(text);
  });
});

describe("capToolEventText", () => {
  it("returns text at exactly the limit unchanged", () => {
    const text = "a".repeat(TOOL_EVENT_TEXT_LIMIT_BYTES);
    expect(capToolEventText(text)).toBe(text);
  });

  it("caps oversized text and appends the [truncated] marker within the byte budget", () => {
    const text = "a".repeat(TOOL_EVENT_TEXT_LIMIT_BYTES + 100);
    const capped = capToolEventText(text);
    expect(capped.endsWith(TOOL_EVENT_TRUNCATED_MARKER)).toBe(true);
    expect(Buffer.byteLength(capped, "utf8")).toBeLessThanOrEqual(TOOL_EVENT_TEXT_LIMIT_BYTES);
  });

  it("never exceeds the byte budget for multi-byte text", () => {
    const text = "é".repeat(TOOL_EVENT_TEXT_LIMIT_BYTES);
    const capped = capToolEventText(text);
    expect(Buffer.byteLength(capped, "utf8")).toBeLessThanOrEqual(TOOL_EVENT_TEXT_LIMIT_BYTES);
    expect(capped.endsWith(TOOL_EVENT_TRUNCATED_MARKER)).toBe(true);
  });

  it("does not split a surrogate pair at the cut point", () => {
    // 4-byte emoji fills one byte more than half of the cap ×2; the binary search lands
    // on an odd code-unit index without the guard.
    const text = "😀".repeat(TOOL_EVENT_TEXT_LIMIT_BYTES / 4 + 10);
    const capped = capToolEventText(text);
    // No lone (unpaired) high surrogate at the end of the retained prefix.
    const prefix = capped.slice(0, -TOOL_EVENT_TRUNCATED_MARKER.length);
    const last = prefix.charCodeAt(prefix.length - 1);
    expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
  });
});

describe("normalizeToolEventText", () => {
  it("redacts then caps", () => {
    const text = `AKIAIOSFODNN7EXAMPLE ${"x".repeat(TOOL_EVENT_TEXT_LIMIT_BYTES)}`;
    const normalized = normalizeToolEventText(text);
    expect(normalized?.startsWith("[redacted] ")).toBe(true);
    expect(normalized?.endsWith(TOOL_EVENT_TRUNCATED_MARKER)).toBe(true);
    expect(Buffer.byteLength(normalized ?? "", "utf8")).toBeLessThanOrEqual(
      TOOL_EVENT_TEXT_LIMIT_BYTES,
    );
  });

  it("keeps an absent field null (never an empty string)", () => {
    expect(normalizeToolEventText(undefined)).toBeNull();
    expect(normalizeToolEventText(null)).toBeNull();
    expect(normalizeToolEventText("")).toBe("");
  });
});
