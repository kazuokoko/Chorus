// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";
import zh from "../../../../../../../messages/zh.json";
import type { EffectiveWorkflowSnapshot, WorkflowBindingSummary } from "@/lib/workflow-client";

const mocks = vi.hoisted(() => ({
  transitionTaskWorkflowAction: vi.fn(),
  fetchTasksAction: vi.fn(),
  getProjectWorkflowAction: vi.fn(),
  resumeWorkflowAutomationAction: vi.fn(),
  getBatchWorkerCountsAction: vi.fn(),
  toastError: vi.fn(),
  isMobile: false,
  lastOnDragEnd: null as ((result: unknown) => Promise<void> | void) | null,
}));

vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: vi.fn() } }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mocks.isMobile }));
vi.mock("@/hooks/use-panel-url", () => ({
  usePanelUrl: () => ({ selectedId: null, openPanel: vi.fn(), closePanel: vi.fn() }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/projects/project-1/tasks",
}));
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityTypeEvent: () => {},
  useRealtimeEntityEvent: () => {},
}));
vi.mock("@/contexts/project-access-context", () => ({
  useCanEditProject: () => true,
}));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/ui/agent-avatar", () => ({
  AgentAvatar: ({ name }: { name: string }) => <span data-testid={`avatar-${name}`}>{name}</span>,
}));
vi.mock("@/components/user-identity-avatar", () => ({
  UserIdentityAvatar: ({ name }: { name: string }) => <span>{name}</span>,
}));
vi.mock("@/components/proposal-filter", () => ({
  ProposalFilter: () => <div data-testid="proposal-filter" />,
}));
vi.mock("../dag-view", () => ({ DagView: () => <div data-testid="dag-view" /> }));
vi.mock("../task-detail-panel", () => ({ TaskDetailPanel: () => null }));
vi.mock("../[taskUuid]/source-actions", () => ({
  getTaskIdeaSourceAction: vi.fn().mockResolvedValue(null),
}));
vi.mock("../session-actions", () => ({
  getBatchWorkerCountsAction: mocks.getBatchWorkerCountsAction,
}));
vi.mock("../actions", () => ({
  transitionTaskWorkflowAction: mocks.transitionTaskWorkflowAction,
  fetchTasksAction: mocks.fetchTasksAction,
  getProjectWorkflowAction: mocks.getProjectWorkflowAction,
  resumeWorkflowAutomationAction: mocks.resumeWorkflowAutomationAction,
}));

vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({
    onDragEnd,
    children,
  }: {
    onDragEnd: (result: unknown) => void;
    children: React.ReactNode;
  }) => {
    mocks.lastOnDragEnd = onDragEnd;
    return <div data-testid="dnd-context">{children}</div>;
  },
  Droppable: ({
    droppableId,
    children,
  }: {
    droppableId: string;
    children: (provided: unknown, snapshot: { isDraggingOver: boolean }) => React.ReactNode;
  }) => (
    <div data-testid={`droppable-${droppableId}`}>
      {children({ innerRef: vi.fn(), droppableProps: {}, placeholder: null }, { isDraggingOver: false })}
    </div>
  ),
  Draggable: ({
    draggableId,
    children,
  }: {
    draggableId: string;
    children: (provided: unknown, snapshot: { isDragging: boolean }) => React.ReactNode;
  }) => (
    <div data-testid={`draggable-${draggableId}`}>
      {children({ innerRef: vi.fn(), draggableProps: { style: {} }, dragHandleProps: {} }, { isDragging: false })}
    </div>
  ),
}));

import { KanbanBoard } from "../kanban-board";
import { TaskViewToggle } from "../task-view-toggle";

const defaultWorkflow: EffectiveWorkflowSnapshot = {
  mode: "inherit",
  provenance: "template",
  scopeUuid: "tpl-1",
  templateUuid: "tpl-1",
  templateRevisionAtOverride: 1,
  automationMode: "manual_gates",
  automationMaxConsecutive: 8,
  statuses: [
    { uuid: "st-todo", key: "todo", label: "To Do", color: "#6B7280", sortOrder: 0, lifecycleCategory: "todo", enterCoreStatus: null, isInitial: true, isTerminal: false, isSystemSeeded: true },
    { uuid: "st-prog", key: "in_progress", label: "In Progress", color: "#2563EB", sortOrder: 1, lifecycleCategory: "in_progress", enterCoreStatus: null, isInitial: false, isTerminal: false, isSystemSeeded: true },
    { uuid: "st-review", key: "qa_review", label: "QA Review", color: "#7C3AED", sortOrder: 2, lifecycleCategory: "verification", enterCoreStatus: null, isInitial: false, isTerminal: false, isSystemSeeded: false },
    { uuid: "st-done", key: "done", label: "Done", color: "#16A34A", sortOrder: 3, lifecycleCategory: "done", enterCoreStatus: null, isInitial: false, isTerminal: true, isSystemSeeded: true },
  ],
  transitions: [
    { uuid: "tr-1", key: "start", label: "Start", fromStatusUuid: "st-todo", toStatusUuid: "st-prog", sortOrder: 0, automationPolicy: "inherit" },
    { uuid: "tr-2", key: "submit", label: "Submit", fromStatusUuid: "st-prog", toStatusUuid: "st-review", sortOrder: 0, automationPolicy: "inherit" },
  ],
  adjacency: {
    "st-todo": [{ uuid: "tr-1", key: "start", label: "Start", fromStatusUuid: "st-todo", toStatusUuid: "st-prog", sortOrder: 0, automationPolicy: "inherit" }],
    "st-prog": [{ uuid: "tr-2", key: "submit", label: "Submit", fromStatusUuid: "st-prog", toStatusUuid: "st-review", sortOrder: 0, automationPolicy: "inherit" }],
  },
  bindings: [],
};

const bindings: Record<string, WorkflowBindingSummary> = {
  "st-review": {
    statusUuid: "st-review",
    enabled: true,
    instructions: "Run QA checks",
    primary: { kind: "agent", agentUuid: "ag-1", instanceUuid: null, name: "QA-Bot", host: null, cwd: null, online: false },
    backup: { kind: "agent", agentUuid: "ag-2", instanceUuid: null, name: "Backup-Bot", host: null, cwd: null, online: true },
  },
};

const sampleTasks = [
  {
    uuid: "task-1",
    title: "Build workflow board",
    description: null,
    status: "open",
    workflowStatusUuid: "st-todo",
    priority: "medium",
    storyPoints: 2,
    proposalUuid: null,
    assignee: null,
    workflowAutomation: { consecutiveAutomatedCount: 8, pausedAt: "2026-12-21T10:00:00.000Z" },
  },
  {
    uuid: "task-2",
    title: "Verify QA flow",
    description: null,
    status: "to_verify",
    workflowStatusUuid: null,
    priority: "high",
    storyPoints: null,
    proposalUuid: null,
    assignee: null,
  },
];

beforeEach(() => {
  mocks.isMobile = false;
  mocks.lastOnDragEnd = null;
  mocks.transitionTaskWorkflowAction.mockReset();
  mocks.fetchTasksAction.mockReset().mockResolvedValue({ success: true, data: sampleTasks });
  mocks.getProjectWorkflowAction.mockReset().mockResolvedValue({ success: true, data: { workflow: defaultWorkflow, bindingSummaries: bindings } });
  mocks.getBatchWorkerCountsAction.mockReset().mockResolvedValue({ success: true, data: {} });
  mocks.toastError.mockReset();
});

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove("dark");
});

describe("Dynamic KanbanBoard & TaskViewToggle", () => {
  it("renders dynamic columns by sortOrder, uses status UUID droppables, groups tasks, and shows column bindings + paused badge", () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <KanbanBoard
          projectUuid="project-1"
          initialTasks={sampleTasks}
          initialWorkflow={defaultWorkflow}
          initialBindingSummaries={bindings}
          currentUserUuid="user-1"
          onTaskSelect={vi.fn()}
          onPanelClose={vi.fn()}
        />
      </NextIntlClientProvider>,
    );

    expect(screen.getByTestId("droppable-st-todo")).toHaveTextContent("Build workflow board");
    expect(screen.getByTestId("droppable-st-review")).toHaveTextContent("Verify QA flow");
    expect(screen.getByText("QA Review")).toBeInTheDocument();
    expect(screen.getByText("Automation paused")).toBeInTheDocument();
    // Primary offline -> both primary and backup avatars shown in column header
    const bindingHeader = screen.getByTestId("column-binding-qa_review");
    expect(bindingHeader).toHaveTextContent("QA-Bot");
    expect(bindingHeader).toHaveTextContent("Backup-Bot");
  });

  it("rejects invalid drag/drop transitions client-side before calling the server", async () => {
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <KanbanBoard
          projectUuid="project-1"
          initialTasks={sampleTasks}
          initialWorkflow={defaultWorkflow}
          initialBindingSummaries={bindings}
          currentUserUuid="user-1"
          onTaskSelect={vi.fn()}
          onPanelClose={vi.fn()}
        />
      </NextIntlClientProvider>,
    );

    await act(async () => {
      await mocks.lastOnDragEnd?.({
        draggableId: "task-1",
        source: { droppableId: "st-todo", index: 0 },
        destination: { droppableId: "st-done", index: 0 },
      });
    });

    expect(mocks.transitionTaskWorkflowAction).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith('Cannot move directly from "To Do" to "Done".');
    expect(screen.getByRole("alert")).toHaveTextContent('Cannot move directly from "To Do" to "Done".');
  });

  it("routes valid drops with expectedWorkflowStatusUuid and handles dependency/gate/stale errors", async () => {
    mocks.transitionTaskWorkflowAction.mockResolvedValueOnce({
      success: false,
      error: "Dependencies not resolved",
      rejectionCode: "blocked_by_dependencies",
      blocked: true,
      blockers: [{ uuid: "dep-1", title: "Prerequisite task", status: "in_progress", assignee: null, sessionCheckin: null }],
    });

    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <KanbanBoard
          projectUuid="project-1"
          initialTasks={sampleTasks}
          initialWorkflow={defaultWorkflow}
          initialBindingSummaries={bindings}
          currentUserUuid="user-1"
          onTaskSelect={vi.fn()}
          onPanelClose={vi.fn()}
        />
      </NextIntlClientProvider>,
    );

    await act(async () => {
      await mocks.lastOnDragEnd?.({
        draggableId: "task-1",
        source: { droppableId: "st-todo", index: 0 },
        destination: { droppableId: "st-prog", index: 0 },
      });
    });

    expect(mocks.transitionTaskWorkflowAction).toHaveBeenCalledWith({
      taskUuid: "task-1",
      targetStatusUuid: "st-prog",
      expectedWorkflowStatusUuid: "st-todo",
      projectUuid: "project-1",
    });
    expect(await screen.findByText("Prerequisite task")).toBeInTheDocument();

    // Force move routes through transitionTaskWorkflowAction with force=true
    mocks.transitionTaskWorkflowAction.mockResolvedValueOnce({ success: true });
    await userEvent.setup().click(screen.getByRole("button", { name: en.tasks.forceMove }));
    await waitFor(() =>
      expect(mocks.transitionTaskWorkflowAction).toHaveBeenLastCalledWith({
        taskUuid: "task-1",
        targetStatusUuid: "st-prog",
        expectedWorkflowStatusUuid: "st-todo",
        projectUuid: "project-1",
        force: true,
      }),
    );
  });

  it("renders mobile/list fallback dynamically in zh locale and dark theme", async () => {
    mocks.isMobile = true;
    document.documentElement.classList.add("dark");

    render(
      <NextIntlClientProvider locale="zh" messages={zh}>
        <TaskViewToggle
          projectUuid="project-1"
          initialTasks={sampleTasks}
          initialWorkflow={defaultWorkflow}
          initialBindingSummaries={bindings}
          currentUserUuid="user-1"
        />
      </NextIntlClientProvider>,
    );

    expect(await screen.findByRole("button", { name: /QA Review/ })).toBeInTheDocument();
    expect(screen.getByText("自动化已暂停")).toBeInTheDocument();
    expect(screen.getByText("Build workflow board")).toBeInTheDocument();

    // Filter by QA Review column in list view
    await userEvent.setup().click(screen.getByRole("button", { name: /QA Review/ }));
    expect(screen.queryByText("Build workflow board")).not.toBeInTheDocument();
    expect(screen.getByText("Verify QA flow")).toBeInTheDocument();
  });
});
