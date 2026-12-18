// @vitest-environment jsdom
//
// Task detail panel — collapsible section shell + Activity/Comments tabs.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom/vitest";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../../../../../messages/en.json";

const mocks = vi.hoisted(() => ({
  activities: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(),
  createTaskAction: vi.fn(),
  updateTaskFieldsAction: vi.fn(),
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn().mockResolvedValue({ success: true, data: [], hasMore: false }),
}));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(), selfCheckCriteriaAction: vi.fn(), resetCriterionAction: vi.fn(),
}));
vi.mock("../[taskUuid]/activity-actions", () => ({ getTaskActivitiesAction: mocks.activities }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskSourceAction: vi.fn().mockResolvedValue(null),
  getTaskIdeaSourceAction: vi.fn().mockResolvedValue(null),
}));
vi.mock("../[taskUuid]/dependency-actions", () => ({
  getTaskDependenciesAction: vi.fn().mockResolvedValue({ dependsOn: [], dependedBy: [] }),
  addTaskDependencyAction: vi.fn(),
  removeTaskDependencyAction: vi.fn(),
  getProjectTasksForDependencyAction: vi.fn().mockResolvedValue({ tasks: [] }),
}));
vi.mock("../session-actions", () => ({ getTaskSessionsAction: vi.fn().mockResolvedValue({ success: true, data: [] }) }));
vi.mock("../assign-task-modal", () => ({ AssignTaskModal: () => null }));
vi.mock("@/components/unified-comments", () => ({
  UnifiedComments: () => <div data-testid="unified-comments" />,
}));
vi.mock("@/components/references-section", () => ({
  ReferencesSection: () => <div data-testid="references-section" />,
}));
vi.mock("@/components/markdown-content", () => ({
  MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/mention-renderer", () => ({
  ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { TaskDetailPanel } from "../task-detail-panel";

const PROJECT = "project-1";
const baseTask = {
  uuid: "task-1",
  title: "Collapsible task",
  description: "Detailed task description",
  status: "open",
  priority: "medium",
  storyPoints: 2,
  proposalUuid: null as string | null,
  ideaUuid: null as string | null,
  acceptanceCriteriaItems: [
    {
      uuid: "ac-1",
      description: "Structured criterion",
      required: true,
      devStatus: "pending",
      devEvidence: null,
      status: "pending",
      evidence: null,
      sortOrder: 0,
    },
  ],
  acceptanceStatus: "pending",
  acceptanceSummary: {
    total: 1,
    required: 1,
    passed: 0,
    failed: 0,
    pending: 1,
    requiredPassed: 0,
    requiredFailed: 0,
    requiredPending: 1,
  },
  assignee: null,
};

type TaskProp = React.ComponentProps<typeof TaskDetailPanel>["task"];

function panelFor(task: TaskProp = baseTask) {
  return (
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskDetailPanel task={task} projectUuid={PROJECT} currentUserUuid="user-1" onClose={vi.fn()} />
    </NextIntlClientProvider>
  );
}

function renderPanel(task: TaskProp = baseTask) {
  return render(panelFor(task));
}

beforeEach(() => {
  vi.clearAllMocks();
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  mocks.activities.mockResolvedValue({
    activities: [
      {
        uuid: "activity-1",
        action: "task_created",
        actorName: "Alice",
        sessionName: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
});
afterEach(cleanup);

describe("TaskDetailPanel — collapsible sections and Activity/Comments tabs", () => {
  it("defaults heavy sections to collapsed and opens Activity/Comments on the Comments tab", async () => {
    renderPanel();

    expect(await screen.findByRole("button", { name: en.common.description })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: en.tasks.dependencies })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: new RegExp(en.acceptanceCriteria.title) })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: en.references.title })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: en.tasks.activityAndComments })).toHaveAttribute("aria-expanded", "true");

    // Collapsed content is not mounted.
    expect(screen.queryByText("Detailed task description")).toBeNull();
    expect(screen.queryByText("Structured criterion")).toBeNull();
    expect(screen.queryByTestId("references-section")).toBeNull();

    // Comments tab is the default and renders UnifiedComments; Activity stays hidden.
    expect(screen.getByRole("tab", { name: en.comments.title })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: en.common.activity })).toHaveAttribute("aria-selected", "false");
    const comments = screen.getByTestId("unified-comments");
    expect(comments).toBeInTheDocument();
    expect(comments.closest('[role="tabpanel"]')).not.toHaveAttribute("hidden");
    const activityText = await screen.findByText(en.activity.taskCreated.replace("{actor}", "Alice"));
    expect(activityText.closest('[role="tabpanel"]')).toHaveAttribute("hidden");
  });

  it("expands a collapsed section on trigger click", async () => {
    const user = userEvent.setup();
    renderPanel();

    const trigger = await screen.findByRole("button", { name: en.common.description });
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Detailed task description")).toBeInTheDocument();

    const referencesTrigger = screen.getByRole("button", { name: en.references.title });
    await user.click(referencesTrigger);
    expect(screen.getByTestId("references-section")).toBeInTheDocument();
  });

  it("shows the existing activity timeline in the Activity tab", async () => {
    const user = userEvent.setup();
    renderPanel();

    const activityTab = await screen.findByRole("tab", { name: en.common.activity });
    await user.click(activityTab);

    expect(activityTab).toHaveAttribute("aria-selected", "true");
    const activityText = await screen.findByText(en.activity.taskCreated.replace("{actor}", "Alice"));
    expect(activityText.closest('[role="tabpanel"]')).not.toHaveAttribute("hidden");
    expect(screen.getByRole("tab", { name: en.comments.title })).toHaveAttribute("aria-selected", "false");
  });

  it("hides the Comments tabpanel when switching to the Activity tab", async () => {
    const user = userEvent.setup();
    renderPanel();

    const comments = await screen.findByTestId("unified-comments");
    expect(comments.closest('[role="tabpanel"]')).not.toHaveAttribute("hidden");

    await user.click(screen.getByRole("tab", { name: en.common.activity }));

    // Both panels stay mounted (drafts survive) but only the active one is visible.
    expect(screen.getByTestId("unified-comments")).toBeInTheDocument();
    expect(screen.getByTestId("unified-comments").closest('[role="tabpanel"]')).toHaveAttribute("hidden");
    const activityText = await screen.findByText(en.activity.taskCreated.replace("{actor}", "Alice"));
    expect(activityText.closest('[role="tabpanel"]')).not.toHaveAttribute("hidden");
  });

  it("resets expanded sections and the active tab when the task changes", async () => {
    const user = userEvent.setup();
    const { rerender } = renderPanel();

    const description = await screen.findByRole("button", { name: en.common.description });
    await user.click(description);
    expect(description).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Detailed task description")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: en.common.activity }));
    expect(screen.getByTestId("unified-comments").closest('[role="tabpanel"]')).toHaveAttribute("hidden");

    rerender(panelFor({ ...baseTask, uuid: "task-2", title: "Second task" }));

    // Expansion + tab state belongs to the previous task and must not leak.
    expect(screen.getByRole("button", { name: en.common.description })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Detailed task description")).toBeNull();
    expect(screen.getByRole("tab", { name: en.comments.title })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: en.common.activity })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("unified-comments").closest('[role="tabpanel"]')).not.toHaveAttribute("hidden");
    const activityText = await screen.findByText(en.activity.taskCreated.replace("{actor}", "Alice"));
    expect(activityText.closest('[role="tabpanel"]')).toHaveAttribute("hidden");
  });

  it("renders legacy markdown criteria inside the Acceptance Criteria block", async () => {
    const user = userEvent.setup();
    renderPanel({
      ...baseTask,
      acceptanceCriteria: "Legacy criterion text",
      acceptanceCriteriaItems: [],
      acceptanceSummary: undefined,
    });

    const trigger = await screen.findByRole("button", { name: new RegExp(en.acceptanceCriteria.title) });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    expect(screen.getByText("Legacy criterion text")).toBeInTheDocument();
  });
});
