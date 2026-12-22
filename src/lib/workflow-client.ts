// Shared client-safe types and pure helpers for the custom workflow board,
// task detail, and project workflow settings UI.

import type { CSSProperties } from "react";

export interface WorkflowStatusItem {
  uuid: string;
  key: string;
  label: string;
  description?: string | null;
  color: string | null;
  icon?: string | null;
  sortOrder: number;
  lifecycleCategory: string;
  enterCoreStatus: string | null;
  isInitial: boolean;
  isTerminal: boolean;
  isSystemSeeded?: boolean;
  archivedAt?: string | null;
}

export interface WorkflowTransitionItem {
  uuid: string;
  key: string;
  label: string | null;
  fromStatusUuid: string;
  toStatusUuid: string;
  sortOrder: number;
  automationPolicy: string;
}

export interface WorkflowBindingItem {
  uuid: string;
  statusUuid: string;
  primaryAgentUuid: string | null;
  primaryAgentInstanceUuid: string | null;
  backupAgentUuid: string | null;
  backupAgentInstanceUuid: string | null;
  instructions: string | null;
  enabled: boolean;
}

export interface EffectiveWorkflowSnapshot {
  mode: string;
  provenance: string;
  scopeUuid: string;
  templateUuid: string | null;
  templateRevisionAtOverride: number | null;
  statuses: readonly WorkflowStatusItem[];
  transitions: readonly WorkflowTransitionItem[];
  adjacency: Record<string, readonly WorkflowTransitionItem[]>;
  bindings: readonly WorkflowBindingItem[];
  automationMode: string;
  automationMaxConsecutive: number;
}

export interface AgentBindingTargetSummary {
  kind: "agent" | "agent_instance";
  agentUuid: string;
  instanceUuid: string | null;
  name: string;
  host: string | null;
  cwd: string | null;
  online: boolean;
}

export interface WorkflowBindingSummary {
  statusUuid: string;
  enabled: boolean;
  instructions: string | null;
  primary: AgentBindingTargetSummary | null;
  backup: AgentBindingTargetSummary | null;
}

export const DEFAULT_SEEDED_STATUS_I18N_KEYS: Record<string, string> = {
  todo: "status.todo",
  in_progress: "status.inProgress",
  to_verify: "status.toVerify",
  done: "status.done",
};

const DEFAULT_SEEDED_STATUS_LABELS: Record<string, string> = {
  todo: "To Do",
  in_progress: "In Progress",
  to_verify: "To Verify",
  done: "Done",
};

/** Lighten a #rrggbb hex towards white by `amount` (0-1) for dark-theme swatches. */
export function liftHexForDark(hex: string, amount = 0.35): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match) return hex;
  const int = parseInt(match[1], 16);
  const r = (int >> 16) & 0xff;
  const g = (int >> 8) & 0xff;
  const b = int & 0xff;
  const lift = (c: number) => Math.round(c + (255 - c) * amount);
  return `#${((1 << 24) + (lift(r) << 16) + (lift(g) << 8) + lift(b)).toString(16).slice(1)}`;
}

/** CSS custom properties for `.wf-status-swatch` light/dark status dots. */
export function statusSwatchStyle(color: string | null | undefined): CSSProperties {
  const base = color || "#6B7280";
  return {
    "--swatch": base,
    "--swatch-dark": liftHexForDark(base),
  } as CSSProperties;
}

/** Map a core Task.status to its lifecycleCategory for fallback grouping. */
export function coreStatusToCategory(coreStatus: string): string {
  switch (coreStatus) {
    case "open":
    case "assigned":
      return "todo";
    case "in_progress":
      return "in_progress";
    case "to_verify":
      return "verification";
    case "done":
      return "done";
    case "closed":
      return "closed";
    default:
      return "todo";
  }
}

/**
 * Resolve which workflow column a task belongs to.
 * Prefers `task.workflowStatusUuid` when it matches an active status in the
 * effective workflow; otherwise falls back deterministically by core status
 * lifecycle category so unbackfilled tasks still render in the right column.
 */
export function resolveTaskColumnStatusUuid(
  task: { status: string; workflowStatusUuid?: string | null },
  statuses: readonly WorkflowStatusItem[],
): string | null {
  const active = statuses.filter((s) => !s.archivedAt);
  if (active.length === 0) return null;

  if (task.workflowStatusUuid && active.some((s) => s.uuid === task.workflowStatusUuid)) {
    return task.workflowStatusUuid;
  }

  const category = coreStatusToCategory(task.status);
  const exact = active.find((s) => s.lifecycleCategory === category);
  if (exact) return exact.uuid;

  if (category === "closed") {
    const done = active.find((s) => s.lifecycleCategory === "done");
    if (done) return done.uuid;
  }

  const initial = active.find((s) => s.isInitial);
  return initial?.uuid ?? active[0].uuid;
}

/** Check whether a directed transition exists from `fromStatusUuid` to `toStatusUuid`. */
export function findDirectedTransition(
  workflow: EffectiveWorkflowSnapshot,
  fromStatusUuid: string | null | undefined,
  toStatusUuid: string,
): WorkflowTransitionItem | null {
  if (!fromStatusUuid) return null;
  const outgoing = workflow.adjacency[fromStatusUuid] ?? [];
  return outgoing.find((edge) => edge.toStatusUuid === toStatusUuid) ?? null;
}

/**
 * Resolve a workflow status label for display, localizing unchanged built-in
 * columns while rendering customized labels verbatim. / Resolve nhãn trạng
 * thái workflow để hiển thị, bản địa hoá các cột mặc định chưa đổi còn giữ
 * nguyên văn nhãn đã tuỳ biến.
 *
 * Project overrides copy the stock English labels but intentionally clear
 * `isSystemSeeded` so their rows remain editable; therefore the stock-label
 * comparison, not that flag alone, decides whether a canonical key is still
 * the built-in column. / Override của project copy nhãn tiếng Anh mặc định
 * nhưng cố ý xoá `isSystemSeeded` để các dòng vẫn sửa được; vì vậy việc so
 * khớp nhãn mặc định, không chỉ cờ đó, quyết định key chuẩn còn là cột có sẵn.
 *
 * @param status - Status key/label metadata to display. / Metadata key/label của trạng thái cần hiển thị.
 * @param t - Translation function accepting a nested message key. / Hàm dịch nhận key message dạng lồng nhau.
 * @returns The localized built-in label or the custom label unchanged. / Nhãn mặc định đã bản địa hoá hoặc nhãn tuỳ biến giữ nguyên.
 */
export function getWorkflowStatusDisplayLabel(
  status: Pick<WorkflowStatusItem, "key" | "label" | "isSystemSeeded">,
  t: (key: string) => string,
): string {
  const defaultI18nKey = DEFAULT_SEEDED_STATUS_I18N_KEYS[status.key];
  if (defaultI18nKey && status.label === DEFAULT_SEEDED_STATUS_LABELS[status.key]) {
    return t(defaultI18nKey);
  }
  return status.label;
}
