import { describe, expect, it } from "vitest";
import { getWorkflowStatusDisplayLabel } from "@/lib/workflow-client";

const zhStatus = {
  "status.todo": "待办",
  "status.inProgress": "进行中",
  "status.toVerify": "待验证",
  "status.done": "已完成",
} as const;

function zhTranslate(key: string): string {
  return zhStatus[key as keyof typeof zhStatus] ?? key;
}

describe("getWorkflowStatusDisplayLabel", () => {
  it("localizes unchanged stock labels copied into editable project overrides", () => {
    expect(
      getWorkflowStatusDisplayLabel(
        { key: "todo", label: "To Do", isSystemSeeded: false },
        zhTranslate,
      ),
    ).toBe("待办");
    expect(
      getWorkflowStatusDisplayLabel(
        { key: "done", label: "Done", isSystemSeeded: false },
        zhTranslate,
      ),
    ).toBe("已完成");
  });

  it("renders customized default-column labels as user content", () => {
    expect(
      getWorkflowStatusDisplayLabel(
        { key: "todo", label: "Backlog", isSystemSeeded: true },
        zhTranslate,
      ),
    ).toBe("Backlog");
  });

  it("leaves custom non-default columns untouched", () => {
    expect(
      getWorkflowStatusDisplayLabel(
        { key: "qa_review", label: "QA Review", isSystemSeeded: false },
        zhTranslate,
      ),
    ).toBe("QA Review");
  });
});
