import { Badge } from "@/components/ui/badge";
import { isActiveRunStatus, isTerminalRunStatus } from "@/lib/workflow-run-status";

const STATE_CLASSES = {
  active: "border-0 bg-[#E3F2FD] text-[#1976D2] dark:bg-[#13253a] dark:text-[#5AA9F0]",
  terminal: "border-0 bg-[#F5F5F5] text-[#6B6B6B] dark:bg-[#1e1e20] dark:text-[#aba29a]",
  unknown: "border-border text-muted-foreground",
} as const;

interface WorkflowRunStatusBadgeProps {
  status: string;
  /** Localized status label; falls back to the raw status when omitted. */
  label?: string;
  className?: string;
}

/**
 * Small status indicator for a document workflow run. Classifies the status
 * with the shared ACTIVE_RUN_STATUSES / TERMINAL_RUN_STATUSES helpers and
 * exposes `data-run-state` ("active" | "terminal" | "unknown") for tests.
 */
export function WorkflowRunStatusBadge({ status, label, className }: WorkflowRunStatusBadgeProps) {
  const state = isActiveRunStatus(status)
    ? "active"
    : isTerminalRunStatus(status)
      ? "terminal"
      : "unknown";
  return (
    <Badge
      data-testid="workflow-run-status-badge"
      data-run-state={state}
      data-run-status={status}
      className={`${STATE_CLASSES[state]}${className ? ` ${className}` : ""}`}
    >
      {label ?? status}
    </Badge>
  );
}
