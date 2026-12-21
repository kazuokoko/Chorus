// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";
import type { EffectiveWorkflowSnapshot, WorkflowBindingSummary } from "@/lib/workflow-client";

const mocks = vi.hoisted(() => ({
  activities: vi.fn(),
  resumeWorkflowAutomationAction: vi.fn(),
  getProjectWorkflowAction: vi.fn(),
  refresh: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh: mocks.refresh, push: vi.fn() }) }));
vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityEvent: () => {}, useRealtimeEntityTypeEvent: () => {} }));
vi.mock("@/contexts/project-access-context", () => ({ useCanEditProject: () => true }));
vi.mock("sonner", () => ({ toast: { success: mocks.toastSuccess, error: vi.fn() } }));
vi.mock("../actions", () => ({
  getProjectWorkflowAction: mocks.getProjectWorkflowAction,
  resumeWorkflowAutomationAction: mocks.resumeWorkflowAutomationAction,
}));
vi.mock("../[taskUuid]/actions", () => ({
  updateTaskStatusAction: vi.fn(),
  createTaskAction: vi.fn(),
  updateTaskFieldsAction: vi.fn(),
  deleteTaskAction: vi.fn(),
  getTaskIdeaOptionsAction: vi.fn().mockResolvedValue({ success: true, data: [], hasMore: false }),
}));
vi.mock("../[taskUuid]/criteria-actions", () => ({
  markCriteriaAction: vi.fn(),
  selfCheckCriteriaAction: vi.fn(),
  resetCriterionAction: vi.fn(),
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
vi.mock("@/components/unified-comments", () => ({ UnifiedComments: () => <div /> }));
vi.mock("@/components/references-section", () => ({ ReferencesSection: () => <div /> }));
vi.mock("@/components/markdown-content", () => ({ MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/components/mention-renderer", () => ({ ContentWithMentions: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));

import { TaskDetailPanel } from "../task-detail-panel";

const workflow: EffectiveWorkflowSnapshot = {
  mode: "override",
  provenance: "project",
  scopeUuid: "project-1",
  templateUuid: "tpl-1",
  templateRevisionAtOverride: 1,
  automationMode: "agent_handoff",
  automationMaxConsecutive: 8,
  statuses: [
    { uuid: "st-review", key: "qa_review", label: "QA Review", color: "#7C3AED", sortOrder: 0, lifecycleCategory: "verification", enterCoreStatus: null, isInitial: false, isTerminal: false, isSystemSeeded: false },
  ],
  transitions: [],
  adjacency: {},
  bindings: [],
};

const bindings: Record<string, WorkflowBindingSummary> = {
  "st-review": {
    statusUuid: "st-review",
    enabled: true,
    instructions: "Verify all tests pass",
    primary: { kind: "agent", agentUuid: "ag-1", instanceUuid: null, name: "QA-Bot", host: null, cwd: null, online: false },
    backup: { kind: "agent", agentUuid: "ag-2", instanceUuid: null, name: "Backup-QA", host: null, cwd: null, online: true },
  },
};

beforeEach(() => {
  mocks.activities.mockReset().mockResolvedValue({
    activities: [
      {
        uuid: "act-1",
        action: "workflow_transitioned",
        value: JSON.stringify({ fromWorkflowStatusKey: "in_progress", toWorkflowStatusKey: "qa_review" }),
        createdAt: "2026-12-21T10:00:00.000Z",
      },
    ],
  });
  mocks.resumeWorkflowAutomationAction.mockReset().mockResolvedValue({ success: true });
  mocks.toastSuccess.mockReset();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TaskDetailPanel workflow observability & recovery", () => {
  it("shows workflow status, core lifecycle status, binding/offline state, history, and resumes paused automation", async () => {
    const user = userEvent.setup();
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <TaskDetailPanel
          task={{
            uuid: "task-1",
            title: "Task with paused automation",
            description: null,
            status: "to_verify",
            workflowStatusUuid: "st-review",
            priority: "medium",
            storyPoints: null,
            proposalUuid: null,
            assignee: null,
            workflowAutomation: { consecutiveAutomatedCount: 8, pausedAt: "2026-12-21T10:00:00.000Z" },
          }}
          projectUuid="project-1"
          currentUserUuid="user-1"
          workflow={workflow}
          bindingSummaries={bindings}
          onClose={vi.fn()}
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByTestId("task-detail-workflow-status")).toHaveTextContent("QA Review");
    expect(screen.getByTestId("task-detail-core-status")).toHaveTextContent("Core: To Verify");
    expect(screen.getByTestId("automation-paused-banner")).toHaveTextContent("8/8");
    expect(screen.getByText("QA-Bot")).toBeInTheDocument();
    expect(screen.getByText("Offline")).toBeInTheDocument();
    expect(screen.getByText("Backup-QA")).toBeInTheDocument();
    expect(screen.getByText("Verify all tests pass")).toBeInTheDocument();
    expect(await screen.findByText(/in_progress → qa_review/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Resume automation" }));
    await waitFor(() =>
      expect(mocks.resumeWorkflowAutomationAction).toHaveBeenCalledWith("task-1", "project-1"),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("automation-paused-banner")).not.toBeInTheDocument(),
    );
  });
});
