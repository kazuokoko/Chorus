import { describe, expect, it } from "vitest";
import {
  buildActivityActionOptionLabels,
  getActivityActionScope,
} from "@/lib/activity-action-option-labels";

const actionLabels: Record<string, string> = {
  created: "created",
  updated: "updated",
  submitted: "submitted",
  requested: "requested",
  task_created: "created",
  idea_created: "created",
  proposal_created: "created",
  document_created: "created",
  report_created: "created",
  task_submitted: "submitted",
  task_submitted_for_verify: "submitted",
  yolo_requested: "requested",
  research_requested: "requested",
};

const entityLabels: Record<string, string> = {
  task: "Task",
  idea: "Idea",
  proposal: "Proposal",
  document: "Document",
  project: "Project",
};

describe("activity action option labels", () => {
  it("resolves the entity scope from the action prefix", () => {
    expect(getActivityActionScope("task_created")).toBe("task");
    expect(getActivityActionScope("idea_status_changed")).toBe("idea");
    expect(getActivityActionScope("created")).toBeUndefined();
    expect(getActivityActionScope("some_future_action")).toBeUndefined();
  });

  it("keeps unique labels untouched", () => {
    const labels = buildActivityActionOptionLabels(["created", "updated"], {
      actionLabels,
      entityLabels,
    });

    expect(labels).toEqual({ created: "created", updated: "updated" });
  });

  it("disambiguates the created family with the entity scope", () => {
    const actions = [
      "created",
      "task_created",
      "idea_created",
      "proposal_created",
      "document_created",
    ];
    const labels = buildActivityActionOptionLabels(actions, {
      actionLabels,
      entityLabels,
    });

    expect(labels.created).toBe("created");
    expect(labels.task_created).toBe("created · Task");
    expect(labels.idea_created).toBe("created · Idea");
    expect(labels.proposal_created).toBe("created · Proposal");
    expect(labels.document_created).toBe("created · Document");
    expect(new Set(Object.values(labels)).size).toBe(actions.length);
  });

  it("falls back to the raw action value when no entity type matches", () => {
    const labels = buildActivityActionOptionLabels(["created", "report_created"], {
      actionLabels,
      entityLabels,
    });

    expect(labels.report_created).toBe("created · report_created");
  });

  it("adds the raw action value when the scoped label also collides", () => {
    const actions = ["task_submitted", "task_submitted_for_verify"];
    const labels = buildActivityActionOptionLabels(actions, {
      actionLabels,
      entityLabels,
    });

    expect(labels.task_submitted).toBe("submitted · Task (task_submitted)");
    expect(labels.task_submitted_for_verify).toBe(
      "submitted · Task (task_submitted_for_verify)",
    );
    expect(new Set(Object.values(labels)).size).toBe(actions.length);
  });

  it("disambiguates unscoped actions that share a verb label", () => {
    const actions = ["yolo_requested", "research_requested"];
    const labels = buildActivityActionOptionLabels(actions, {
      actionLabels,
      entityLabels,
    });

    expect(new Set(Object.values(labels)).size).toBe(actions.length);
  });

  it("uses the raw action value when it has no translated label", () => {
    const labels = buildActivityActionOptionLabels(["custom_future_action"], {
      actionLabels,
      entityLabels,
    });

    expect(labels.custom_future_action).toBe("custom_future_action");
  });
});
