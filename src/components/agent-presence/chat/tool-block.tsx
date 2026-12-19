"use client";

// One persisted tool call inside a turn band / timeline: collapsed by default to
// its name + status, expandable to show the full input and output. Long text gets
// an inline "show more / show less" toggle, and the server/daemon `[truncated]`
// marker is surfaced explicitly so a capped payload is never mistaken for the
// complete call.
//
// Một lời gọi tool được thu gọn mặc định (tên + trạng thái), mở rộng để xem đầy đủ
// input/output. Nội dung dài có nút "xem thêm / thu gọn", và marker `[truncated]`
// được hiển thị rõ ràng để không bị nhầm là dữ liệu đầy đủ.

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import {
  Check,
  ChevronDown,
  Loader2,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type {
  ToolEventView,
  TimelineEventMatch,
} from "@/services/daemon-session.service";
import { HighlightText } from "./highlight-text";
import { isTruncatedToolText, timelineMatchKey } from "./timeline-utils";

/** Character / line thresholds after which a tool field collapses to "show more". */
export const TOOL_TEXT_COLLAPSE_CHARS = 900;
export const TOOL_TEXT_COLLAPSE_LINES = 14;

/**
 * Whether a persisted tool field is long enough to offer the inline show-more toggle.
 * Kiểm tra nội dung tool có đủ dài để hiện nút xem thêm hay không.
 */
export function isLongToolText(text: string): boolean {
  return (
    text.length > TOOL_TEXT_COLLAPSE_CHARS ||
    text.split("\n").length > TOOL_TEXT_COLLAPSE_LINES
  );
}

/**
 * One expandable input/output section of a tool call.
 * Một phần input/output có thể mở rộng của một tool call.
 */
function ToolTextField({
  label,
  emptyLabel,
  field,
  value,
  eventId,
  matches,
  query,
  activeMatchKey,
}: {
  label: string;
  emptyLabel: string;
  field: "toolEvent.input" | "toolEvent.output";
  value: string | null;
  eventId?: string;
  matches?: TimelineEventMatch[] | null;
  query?: string;
  activeMatchKey?: string | null;
}) {
  const t = useTranslations("daemonChat");
  const [showAll, setShowAll] = useState(false);

  if (value === null || value.length === 0) {
    return (
      <div className="flex flex-col gap-1" data-tool-field={field}>
        <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        <span className="text-[12px] italic text-muted-foreground">{emptyLabel}</span>
      </div>
    );
  }

  const long = isLongToolText(value);
  const truncated = isTruncatedToolText(value);
  const collapsed = long && !showAll;

  return (
    <div className="flex min-w-0 flex-col gap-1" data-tool-field={field}>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        {truncated && (
          <Badge
            variant="warning"
            data-testid="tool-truncated-badge"
            className="px-1.5 py-0 text-[10px]"
          >
            {t("tool.truncated")}
          </Badge>
        )}
      </div>
      <pre
        className={`thin-scrollbar min-w-0 max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/50 px-2.5 py-2 font-mono text-[11px] leading-relaxed text-foreground ${
          collapsed ? "max-h-36 overflow-y-hidden" : ""
        }`}
      >
        <HighlightText
          text={value}
          field={field}
          eventId={eventId}
          matches={matches}
          query={query}
          activeMatchKey={activeMatchKey}
        />
      </pre>
      {long && (
        <div>
          <Button
            type="button"
            variant="link"
            size="xs"
            data-testid="tool-field-toggle"
            onClick={() => setShowAll((prev) => !prev)}
            className="h-auto px-0 text-[11px] font-medium"
          >
            {showAll ? t("tool.showLess") : t("tool.showMore")}
          </Button>
        </div>
      )}
    </div>
  );
}

export function ToolBlock({
  toolEvent,
  eventId,
  matches,
  query,
  activeMatchKey,
}: {
  toolEvent: ToolEventView;
  /** Timeline event id (defaults to the tool event uuid). */
  eventId?: string;
  matches?: TimelineEventMatch[] | null;
  query?: string;
  activeMatchKey?: string | null;
}) {
  const t = useTranslations("daemonChat");
  const [open, setOpen] = useState(false);
  const effectiveEventId = eventId ?? toolEvent.uuid;
  // When prev/next navigation lands on a match inside this tool call, open the
  // block so the highlighted range is actually visible.
  // Khi điều hướng prev/next tới một kết quả nằm trong tool call này, tự mở
  // khối để phần highlight thực sự hiển thị.
  const activeMatchInside =
    !!activeMatchKey &&
    !!matches?.some(
      (match) =>
        (match.field === "toolEvent.input" ||
          match.field === "toolEvent.output" ||
          match.field === "toolEvent.name") &&
        timelineMatchKey(effectiveEventId, match.field, match.offset) ===
          activeMatchKey,
    );
  useEffect(() => {
    if (activeMatchInside) setOpen(true);
  }, [activeMatchInside]);

  const status = toolEvent.status;
  const statusLabel =
    status === "running"
      ? t("tool.statusRunning")
      : status === "error"
        ? t("tool.statusError")
        : t("tool.statusCompleted");

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      data-testid="tool-block"
      data-tool-name={toolEvent.name}
      data-tool-status={status}
      className="min-w-0 rounded-lg border border-border bg-background/60"
    >
      <CollapsibleTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={open}
          className="h-auto min-h-8 w-full justify-start gap-2 rounded-lg px-2.5 py-1.5 text-left font-normal hover:bg-accent"
        >
          <span
            className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${
              status === "error"
                ? "bg-red-50 text-red-700 dark:bg-[#2a1414] dark:text-red-300"
                : status === "running"
                  ? "bg-primary/10 text-primary"
                  : "bg-[#F1ECE3] text-muted-foreground dark:bg-[#201e1a]"
            }`}
          >
            {status === "running" ? (
              <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden />
            ) : status === "error" ? (
              <TriangleAlert className="h-3 w-3" aria-hidden />
            ) : (
              <Check className="h-3 w-3" aria-hidden />
            )}
          </span>
          <Wrench className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate font-mono text-[12px] font-medium text-foreground">
            <HighlightText
              text={toolEvent.name}
              field="toolEvent.name"
              eventId={effectiveEventId}
              matches={matches}
              query={query}
              activeMatchKey={activeMatchKey}
            />
          </span>
          <Badge
            variant="secondary"
            className={`shrink-0 border-0 px-1.5 py-0 text-[10px] font-medium ${
              status === "error"
                ? "bg-red-50 text-red-700 dark:bg-[#2a1414] dark:text-red-300"
                : status === "running"
                  ? "bg-[#FBF0E8] text-primary dark:bg-[#221e1b]"
                  : "bg-[#F0EDE8] text-muted-foreground dark:bg-[#1f1e1c]"
            }`}
          >
            {statusLabel}
          </Badge>
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform ${
              open ? "rotate-180" : ""
            }`}
            aria-hidden
          />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex min-w-0 flex-col gap-2.5 border-t border-border px-2.5 py-2.5">
          <ToolTextField
            label={t("tool.input")}
            emptyLabel={t("tool.noInput")}
            field="toolEvent.input"
            value={toolEvent.input}
            eventId={effectiveEventId}
            matches={matches}
            query={query}
            activeMatchKey={activeMatchKey}
          />
          <ToolTextField
            label={t("tool.output")}
            emptyLabel={t("tool.noOutput")}
            field="toolEvent.output"
            value={toolEvent.output}
            eventId={effectiveEventId}
            matches={matches}
            query={query}
            activeMatchKey={activeMatchKey}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
