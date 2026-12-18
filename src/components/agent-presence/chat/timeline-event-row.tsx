"use client";

// One unified timeline event row for the filtered / search timeline view.
// Handles every enum type (`user | assistant | tool | status | error`) with a
// consistent type glyph + clock header, reusing Message for transcript text and
// ToolBlock for expandable tool input/output.
//
// Một dòng sự kiện timeline thống nhất cho chế độ lọc / tìm kiếm: xử lý đủ 5 loại
// enum (user/assistant/tool/status/error), dùng lại Message cho văn bản và
// ToolBlock cho tool call có thể mở rộng.

import { useTranslations } from "next-intl";
import {
  Activity,
  Bot,
  TriangleAlert,
  User,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type {
  TimelineEvent,
  TimelineType,
} from "@/services/daemon-session.service";
import { HighlightText } from "./highlight-text";
import { Message } from "./message";
import { ToolBlock } from "./tool-block";

/** Locale-aware HH:MM:SS clock for an event timestamp. */
function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

const TYPE_META: Record<
  TimelineType,
  { icon: LucideIcon; labelKey: string; tone: string; iconTone: string }
> = {
  user: {
    icon: User,
    labelKey: "timeline.typeUser",
    tone: "bg-[#FBF0E8] text-primary dark:bg-[#2a211b]",
    iconTone: "text-primary",
  },
  assistant: {
    icon: Bot,
    labelKey: "timeline.typeAssistant",
    tone: "bg-[#F0EDE8] text-muted-foreground dark:bg-[#1f1e1c]",
    iconTone: "text-muted-foreground",
  },
  tool: {
    icon: Wrench,
    labelKey: "timeline.typeTool",
    tone: "bg-[#EEF4FB] text-[#2D5A8C] dark:bg-[#16212e] dark:text-[#8AB6E8]",
    iconTone: "text-[#2D5A8C] dark:text-[#8AB6E8]",
  },
  status: {
    icon: Activity,
    labelKey: "timeline.typeStatus",
    tone: "bg-[#F0EDE8] text-muted-foreground dark:bg-[#1f1e1c]",
    iconTone: "text-muted-foreground",
  },
  error: {
    icon: TriangleAlert,
    labelKey: "timeline.typeError",
    tone: "bg-red-50 text-red-700 dark:bg-[#2a1414] dark:text-red-300",
    iconTone: "text-red-700 dark:text-red-300",
  },
};

function turnStatusKey(status: string | undefined): string {
  switch (status) {
    case "pending":
      return "turnStatusPending";
    case "running":
      return "turnStatusRunning";
    case "interrupted":
      return "turnStatusInterrupted";
    case "merged":
      return "turnStatusMerged";
    default:
      return "turnStatusEnded";
  }
}

function errorKindKey(kind: TimelineEvent["errorKind"]): string {
  switch (kind) {
    case "wake_error":
      return "timeline.errorKindWake";
    case "relay_error":
      return "timeline.errorKindRelay";
    case "interrupted":
      return "timeline.errorKindInterrupted";
    default:
      return "timeline.errorKindUnknown";
  }
}

export function TimelineEventRow({
  event,
  agentName,
  query,
  activeMatchKey,
}: {
  event: TimelineEvent;
  agentName: string;
  query?: string;
  activeMatchKey?: string | null;
}) {
  const t = useTranslations("daemonChat");
  const meta = TYPE_META[event.type];
  const Icon = meta.icon;
  const clock = formatClock(event.createdAt);
  const matches = event.matches;

  return (
    <div
      className="flex min-w-0 gap-3 [content-visibility:auto] [contain-intrinsic-size:auto_96px]"
      data-timeline-event-type={event.type}
      data-timeline-event-id={event.id}
    >
      <div className="flex w-6 shrink-0 justify-center pt-0.5">
        <span
          className={`inline-flex h-6 w-6 items-center justify-center rounded-lg ${meta.tone}`}
        >
          <Icon className={`h-3.5 w-3.5 ${meta.iconTone}`} aria-hidden />
        </span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 border-b border-border/60 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="secondary"
            className={`border-0 px-1.5 py-0 text-[10px] font-medium ${meta.tone}`}
          >
            {t(meta.labelKey)}
          </Badge>
          {clock && (
            <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
              {clock}
            </span>
          )}
          {event.turnSeq > 0 && (
            <span className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
              {t("turnLabel", { seq: event.turnSeq })}
            </span>
          )}
        </div>

        {(event.type === "user" || event.type === "assistant") && event.message && (
          <Message
            message={event.message}
            agentName={agentName}
            highlight={{
              eventId: event.id,
              matches,
              query,
              activeMatchKey,
            }}
          />
        )}

        {event.type === "tool" && event.toolEvent && (
          <ToolBlock
            toolEvent={event.toolEvent}
            eventId={event.id}
            matches={matches}
            query={query}
            activeMatchKey={activeMatchKey}
          />
        )}

        {event.type === "status" && (
          <div className="flex flex-col gap-1">
            <span className="text-[12px] font-medium text-foreground">
              {t(turnStatusKey(event.turnStatus))}
            </span>
            {event.text && (
              <p className="whitespace-pre-wrap break-words font-mono text-[11px] text-muted-foreground">
                <HighlightText
                  text={event.text}
                  field="text"
                  eventId={event.id}
                  matches={matches}
                  query={query}
                  activeMatchKey={activeMatchKey}
                />
              </p>
            )}
          </div>
        )}

        {event.type === "error" && (
          <div className="flex flex-col gap-1 rounded-lg border border-[#E7D9C9] bg-[#FFF9F3] px-3 py-2 dark:border-[#33302a] dark:bg-[#2a2113]">
            <span className="text-[12px] font-semibold text-[#92400E] dark:text-[#E0A34E]">
              {t(errorKindKey(event.errorKind))}
            </span>
            {event.text && (
              <p className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-[#A98B54] dark:text-[#B89355]">
                <HighlightText
                  text={event.text}
                  field="text"
                  eventId={event.id}
                  matches={matches}
                  query={query}
                  activeMatchKey={activeMatchKey}
                />
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
