// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTIVE_RUN_STATUSES, TERMINAL_RUN_STATUSES } from "@/lib/workflow-run-status";

const { refresh, realtime } = vi.hoisted(() => ({
  refresh: vi.fn(),
  realtime: { types: null as unknown, callback: null as (() => void) | null },
}));

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: {
    href: string;
    children: React.ReactNode;
    [key: string]: unknown;
  }) => <a href={href} {...props}>{children}</a>,
}));
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ refresh }),
}));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityTypeEvent: (types: string | string[], callback: () => void) => {
    realtime.types = types;
    realtime.callback = callback;
  },
}));

import { ActiveWorkflowRuns, type ActiveWorkflowRunItem } from "../active-workflow-runs";
import { WorkflowRunStatusBadge } from "@/components/documents/workflow-run-status-badge";

const PROJECT = "project-1";

function run(over: Partial<ActiveWorkflowRunItem> = {}): ActiveWorkflowRunItem {
  return {
    uuid: "run-1",
    projectUuid: PROJECT,
    documentUuid: "doc-1",
    documentTitle: "Feature spec",
    documentType: "spec",
    status: "surveying",
    surveyScope: "document_only",
    createdAt: "2026-12-18T01:00:00.000Z",
    updatedAt: "2026-12-18T02:00:00.000Z",
    ...over,
  };
}

afterEach(() => {
  cleanup();
  refresh.mockReset();
  realtime.types = null;
  realtime.callback = null;
});

describe("ActiveWorkflowRuns overview section", () => {
  it("renders active runs with document link, title and active status badge", () => {
    render(
      <ActiveWorkflowRuns
        projectUuid={PROJECT}
        runs={[
          run(),
          run({
            uuid: "run-2",
            documentUuid: "doc-2",
            documentTitle: null,
            status: "implementing",
          }),
        ]}
      />,
    );

    const section = screen.getByTestId("active-workflow-runs");
    expect(section).toBeInTheDocument();
    expect(screen.getByText("title")).toBeInTheDocument();

    const link1 = screen.getByRole("link", { name: "openRun: Feature spec" });
    expect(link1).toHaveAttribute("href", "/projects/project-1/workflow-runs/run-1");
    expect(screen.getByText("status.surveying")).toBeInTheDocument();
    expect(screen.getByText("status.implementing")).toBeInTheDocument();

    const link2 = screen.getByRole("link", { name: "openRun: untitledDocument" });
    expect(link2).toHaveAttribute("href", "/projects/project-1/workflow-runs/run-2");

    const badges = screen.getAllByTestId("workflow-run-status-badge");
    expect(badges).toHaveLength(2);
    expect(badges[0]).toHaveAttribute("data-run-state", "active");
    expect(badges[0]).toHaveAttribute("data-run-status", "surveying");
    expect(badges[1]).toHaveAttribute("data-run-state", "active");
  });

  it("renders nothing when there are no active runs", () => {
    render(<ActiveWorkflowRuns projectUuid={PROJECT} runs={[]} />);
    expect(screen.queryByTestId("active-workflow-runs")).toBeNull();
  });

  it("refreshes server data on document_workflow_run realtime events", () => {
    render(<ActiveWorkflowRuns projectUuid={PROJECT} runs={[run()]} />);
    expect(realtime.types).toBe("document_workflow_run");
    expect(realtime.callback).toBeTypeOf("function");
    realtime.callback?.();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("WorkflowRunStatusBadge", () => {
  it.each([...ACTIVE_RUN_STATUSES])("marks active status %s as active", (status) => {
    render(<WorkflowRunStatusBadge status={status} label={status} />);
    const badge = screen.getByTestId("workflow-run-status-badge");
    expect(badge).toHaveAttribute("data-run-state", "active");
    expect(badge).toHaveTextContent(status);
  });

  it.each([...TERMINAL_RUN_STATUSES])("marks terminal status %s as terminal", (status) => {
    render(<WorkflowRunStatusBadge status={status} label={status} />);
    const badge = screen.getByTestId("workflow-run-status-badge");
    expect(badge).toHaveAttribute("data-run-state", "terminal");
    expect(badge).toHaveTextContent(status);
  });

  it("marks an unknown status as unknown", () => {
    render(<WorkflowRunStatusBadge status="mystery" />);
    const badge = screen.getByTestId("workflow-run-status-badge");
    expect(badge).toHaveAttribute("data-run-state", "unknown");
    expect(badge).toHaveTextContent("mystery");
  });
});
