// src/app/api/daemon/transcript/route.ts
// Daemon per-turn transcript ingest (子1 — daemon-session-conversation).
//
// POST — an authenticated daemon uploads the transcript of ONE turn of one of its OWN
// sessions. Distinct from `execution-state` in two ways:
//   - semantics are APPEND/UPSERT (this call ADDS messages and upserts tool events onto
//     the turn), NOT the snapshot-reconcile of execution-state (which ends rows absent
//     from the body), and
//   - it stores `user`/`assistant` TEXT in `DaemonTranscriptMessage` and tool ACTIVITY
//     (name/input/output/status, one row per callId) in `DaemonToolEvent`. Thinking
//     content is still dropped.
// After a successful append the service publishes a `transcript:{sessionUuid}` SSE
// event (the `transcript_appended` trigger) on the existing event bus / Redis fan-out,
// so a viewer re-renders live. Retained rows are bounded by per-session rolling windows
// trimmed in application code (no data-mutating migration).
//
// Backward compatibility: `messages` and `toolEvents` are both OPTIONAL, so an older
// daemon that sends only text keeps working unchanged (a text-only body appends zero
// tool events), and a session with no tool events reads back with an empty list.
//
// Auth mirrors the execution-state / agent-connections precedent exactly: any valid
// auth context (notably an agent API key) is accepted, there is NO MCP tool and NO new
// permission bit, and the writable set is scoped to the caller's OWN sessions/turns by
// the service. A turn/session the authenticated agent does not own (or that does not
// exist) yields 404 — never a 403 that would confirm another agent's session exists.

import { NextRequest } from "next/server";
import { z } from "zod";
import { withErrorHandler } from "@/lib/api-handler";
import { success, errors } from "@/lib/api-response";
import { getAuthContext } from "@/lib/auth";
import {
  TRANSCRIPT_ROLES,
  appendTranscriptMessages,
  appendTranscriptToolEvents,
  type InboundToolEvent,
  type InboundTranscriptMessage,
  type ToolEventView,
} from "@/services/daemon-session.service";

// One inbound transcript message. `role` is constrained to the persisted roles
// (`user` | `assistant`) at the boundary — a tool-call/tool-result/thinking entry is
// expected to be stripped by the daemon, but the service also re-filters defensively.
// `text` is the plain message body.
const messageSchema = z.object({
  role: z.enum([...TRANSCRIPT_ROLES]),
  text: z.string(),
});

// One inbound tool event. `callId` is the provider's stable id (Claude tool_use id /
// Codex item id / ACP callId) and is what the service upserts on together with the
// turn. Every other field is optional because a call frame and its result frame carry
// different halves of the event: the service merges them into one row. Text fields are
// accepted unbounded here and REDACTED + capped at 64 KiB by the service before write.
const toolEventSchema = z.object({
  callId: z.string().min(1).max(200),
  name: z.string().max(200).optional(),
  input: z.string().nullish(),
  output: z.string().nullish(),
  // Normalized to a known value inside the service; a drifted CLI value is ignored
  // rather than rejected so a tool event is never lost over its status string.
  status: z.string().max(32).optional(),
});

// Body: exactly one of `turnUuid` / `sessionId` plus the messages/tool events to
// append. Both payload arrays are optional so a text-only (legacy daemon) body, a
// tool-only body, and an empty keep-alive all validate.
//  - `turnUuid` targets a specific turn (the daemon's normal path), or
//  - `sessionId` (the conversation BUSINESS KEY — directIdeaUuid or ad-hoc uuid, NOT
//    the session's `uuid`) targets the session's most-recent turn.
// `.refine` enforces the one-of so a body with neither (or both) is a 422, never a
// silent mis-route.
const bodySchema = z
  .object({
    turnUuid: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    messages: z.array(messageSchema).optional().default([]),
    toolEvents: z.array(toolEventSchema).optional().default([]),
  })
  .refine((b) => Boolean(b.turnUuid) !== Boolean(b.sessionId), {
    message: "Provide exactly one of turnUuid or sessionId",
  });

// POST /api/daemon/transcript — append a turn's text and upsert its tool events.
export const POST = withErrorHandler(async (request: NextRequest) => {
  const auth = await getAuthContext(request);
  if (!auth) {
    return errors.unauthorized();
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return errors.badRequest("Invalid JSON body");
  }

  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return errors.validationError(parsed.error.flatten());
  }
  const { turnUuid, sessionId, messages, toolEvents } = parsed.data;

  // Ownership + append happen in the service (no turn/session business logic in the
  // route, per convention). companyUuid/agentUuid are stamped from the authenticated
  // context — never trusted from the body. A turn/session the agent does not own (or
  // that does not exist) returns the SAME `not_found` so we never confirm another
  // agent's session exists. Tool events are ingested AFTER text so a batch that carries
  // both keeps text-first insertion order on the shared per-turn `seq` counter.
  const result = await appendTranscriptMessages({
    companyUuid: auth.companyUuid,
    agentUuid: auth.actorUuid,
    turnUuid: turnUuid ?? null,
    sessionId: sessionId ?? null,
    messages: messages as InboundTranscriptMessage[],
  });

  if (!result.ok) {
    // 404 (not 403) — non-disclosure, indistinguishable from a non-existent turn.
    return errors.notFound("Turn");
  }

  let toolEventViews: ToolEventView[] = [];
  let toolEventStored = 0;
  if (toolEvents.length > 0) {
    const toolResult = await appendTranscriptToolEvents({
      companyUuid: auth.companyUuid,
      agentUuid: auth.actorUuid,
      turnUuid: turnUuid ?? null,
      sessionId: sessionId ?? null,
      toolEvents: toolEvents as InboundToolEvent[],
    });
    if (!toolResult.ok) return errors.notFound("Turn");
    toolEventViews = toolResult.events;
    toolEventStored = toolResult.stored;
  }

  return success({
    appended: result.appended,
    stored: result.stored,
    messages: result.messages,
    // Present for every request (empty when the body carried no tool events) so a
    // caller never branches on undefined.
    toolEvents: toolEventViews,
    toolEventStored,
  });
});
