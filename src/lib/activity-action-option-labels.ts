// src/lib/activity-action-option-labels.ts
// Builds unambiguous labels for the Activity "Action" filter dropdown.
// Tạo label không trùng lặp cho dropdown filter Action của trang Activity.
//
// The canonical display map intentionally shares one label across many raw
// action values (e.g. `created`, `task_created`, `idea_created` all render
// `activity.actionCreated`) because row-level labels are already scoped by the
// entity chip next to them. A filter dropdown has no such context, so several
// entries would read exactly the same. This helper keeps the shared verb labels
// and appends the entity scope (or the raw action value as a last resort) only
// when a label collision would otherwise make the option indistinguishable.

/**
 * Các prefix action gắn với một entity type, dùng để thêm scope vào label.
 * Action prefixes that map to an activity target type.
 */
const ACTION_SCOPE_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ["task_", "task"],
  ["idea_", "idea"],
  ["proposal_", "proposal"],
  ["document_workflow_", "document_workflow_run"],
  ["document_", "document"],
  ["project_", "project"],
];

/**
 * Xác định entity scope (targetType) của một action dựa trên prefix.
 * Resolve the entity scope of an action from its prefix.
 *
 * @param action Giá trị `activity.action` gốc. / Raw activity action value.
 * @returns targetType (task/idea/proposal/document/project/document_workflow_run) hoặc undefined.
 *          The matching target type, or undefined when the action has no scope.
 */
export function getActivityActionScope(action: string): string | undefined {
  for (const [prefix, targetType] of ACTION_SCOPE_PREFIXES) {
    if (action.startsWith(prefix)) return targetType;
  }
  return undefined;
}

/** Nguồn label đã dịch cho helper. / Localized label sources for the helper. */
export interface ActivityActionOptionLabelSources {
  /** Map action → label hiển thị dùng chung. / Shared action → label map. */
  actionLabels: Record<string, string>;
  /** Map targetType → tên entity đã dịch. / targetType → localized entity name. */
  entityLabels: Record<string, string>;
}

/**
 * Tạo map action → label duy nhất cho dropdown Action.
 * Build a unique action → label map for the Action filter dropdown.
 *
 * - Label dùng chung được giữ nguyên khi chỉ có một action mang label đó.
 * - Khi nhiều action trùng label, thêm scope entity (`verb · Task`) hoặc giá trị
 *   action gốc nếu không suy ra được entity type.
 * - Nếu vẫn trùng (ví dụ `task_submitted` và `task_submitted_for_verify`),
 *   thêm giá trị action gốc trong ngoặc để đảm bảo duy nhất.
 *
 * @param actions Danh sách action value sẽ hiển thị trong dropdown.
 *                Action values rendered in the dropdown.
 * @param sources Label nguồn đã dịch. / Localized label sources.
 * @returns Map action → label duy nhất. / Action → unique label map.
 */
export function buildActivityActionOptionLabels(
  actions: readonly string[],
  sources: ActivityActionOptionLabelSources,
): Record<string, string> {
  const { actionLabels, entityLabels } = sources;

  // 1. Base label per action, grouped by base to detect collisions.
  //    Gom theo label gốc để phát hiện trùng lặp.
  const byBaseLabel = new Map<string, string[]>();
  for (const action of actions) {
    const baseLabel = actionLabels[action] ?? action;
    const group = byBaseLabel.get(baseLabel);
    if (group) group.push(action);
    else byBaseLabel.set(baseLabel, [action]);
  }

  // 2. First pass: keep unique labels untouched, scope ambiguous ones.
  //    Lượt 1: giữ label duy nhất, thêm scope cho label bị trùng.
  const candidateLabels = new Map<string, string>();
  for (const [baseLabel, group] of byBaseLabel) {
    if (group.length === 1) {
      candidateLabels.set(group[0], baseLabel);
      continue;
    }
    for (const action of group) {
      const scopeType = getActivityActionScope(action);
      const scopeLabel = scopeType ? entityLabels[scopeType] : undefined;
      if (scopeLabel) {
        candidateLabels.set(action, `${baseLabel} · ${scopeLabel}`);
        continue;
      }
      // The plain verb value (e.g. `created`) stays the canonical generic
      // option; compound values without a mapped entity keep their raw name.
      // Giá trị verb thuần giữ label gốc; action ghép không map được giữ tên gốc.
      candidateLabels.set(
        action,
        action.includes("_") ? `${baseLabel} · ${action}` : baseLabel,
      );
    }
  }

  // 3. Second pass: scoped labels can still collide within the same entity
  //    (e.g. task_submitted / task_submitted_for_verify), so fall back to the
  //    raw action value as the final discriminator.
  //    Lượt 2: nếu scope vẫn trùng thì dùng action gốc làm khác biệt cuối.
  const byCandidateLabel = new Map<string, string[]>();
  for (const [action, candidate] of candidateLabels) {
    const group = byCandidateLabel.get(candidate);
    if (group) group.push(action);
    else byCandidateLabel.set(candidate, [action]);
  }

  const labels: Record<string, string> = {};
  for (const [candidate, group] of byCandidateLabel) {
    if (group.length === 1) {
      labels[group[0]] = candidate;
      continue;
    }
    for (const action of group) {
      labels[action] = `${candidate} (${action})`;
    }
  }
  return labels;
}
