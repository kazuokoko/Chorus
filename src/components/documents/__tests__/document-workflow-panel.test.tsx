// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const refresh = vi.fn();
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ refresh }),
}));

vi.mock("@/components/markdown-content", () => ({
  MarkdownContent: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div>,
}));

const approveDocumentSurveyAction = vi.fn();
const requestDocumentSurveyChangesAction = vi.fn();
const cancelDocumentWorkflowRunAction = vi.fn();
const answerDocumentWorkflowElaborationAction = vi.fn();
vi.mock("@/app/(dashboard)/projects/[uuid]/documents/document-workflow-actions", () => ({
  approveDocumentSurveyAction: (...args: unknown[]) => approveDocumentSurveyAction(...args),
  requestDocumentSurveyChangesAction: (...args: unknown[]) => requestDocumentSurveyChangesAction(...args),
  cancelDocumentWorkflowRunAction: (...args: unknown[]) => cancelDocumentWorkflowRunAction(...args),
  answerDocumentWorkflowElaborationAction: (...args: unknown[]) => answerDocumentWorkflowElaborationAction(...args),
}));

import { DocumentWorkflowPanel } from "../document-workflow-panel";
import type {
  WorkflowAssigneeView,
  WorkflowElaborationView,
  WorkflowRunView,
} from "../document-workflow-types";

const snapshot = (version: number, reason: string) => ({
  uuid: `snapshot-${version}`,
  documentUuid: "doc-1",
  documentTitle: "Design doc",
  documentType: "spec",
  version,
  content: `# Version ${version}`,
  contentHash: `hash-${version}`,
  snapshotReason: reason,
  createdByType: "user",
  createdByUuid: "user-1",
  createdAt: "2026-12-16T10:00:00.000Z",
});

function makeRun(overrides: Partial<WorkflowRunView> = {}): WorkflowRunView {
  return {
    uuid: "run-1",
    companyUuid: "company-1",
    projectUuid: "project-1",
    documentUuid: "doc-1",
    workflowType: "document_first",
    status: "survey_review",
    surveyScope: "document_and_code",
    repoScanConfig: { include: ["src"], depth: 3 },
    assigneeType: "agent",
    assigneeUuid: "agent-1",
    cwdSource: "project_fixed",
    cwdHost: "host-a",
    runtimeCwd: "/repo",
    inputDocumentVersion: 1,
    inputDocumentVersionUuid: "snapshot-1",
    inputContentHash: "hash-1",
    normalizedDocumentVersion: 2,
    normalizedDocumentVersionUuid: "snapshot-2",
    surveyFindings: {
      contradictions: ["Conflict A"],
      risks: ["Risk B"],
    },
    surveyReport: "# Survey report\n\nAll good",
    repoSnapshot: { host: "host-a", cwd: "/repo", commit: "abc123", branch: "main" },
    proposalUuid: "proposal-1",
    surveyReviewedByUuid: null,
    surveyReviewedAt: null,
    surveyReviewNote: null,
    revisionCount: 0,
    failureReason: null,
    cancelledByUuid: null,
    cancelledAt: null,
    createdByType: "user",
    createdByUuid: "user-1",
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T11:00:00.000Z",
    inputSnapshot: snapshot(1, "survey_input"),
    normalizedSnapshot: snapshot(2, "normalized_output"),
    currentDocument: {
      uuid: "doc-1",
      title: "Design doc",
      type: "spec",
      version: 3,
      contentHash: "hash-3",
      divergedFromNormalized: true,
    },
    ...overrides,
  };
}

const assignee: WorkflowAssigneeView = {
  assigneeType: "agent",
  assigneeUuid: "agent-1",
  agentUuid: "agent-1",
  agentName: "Orchestrator",
  displayName: "Orchestrator",
  host: null,
  cwd: null,
  online: true,
};

const emptyElaboration: WorkflowElaborationView = {
  runUuid: "run-1",
  targetType: "document_workflow_run",
  targetUuid: "run-1",
  status: null,
  ideaUuid: null,
  depth: null,
  rounds: [],
  summary: { totalQuestions: 0, answeredQuestions: 0, validatedRounds: 0, pendingRound: null },
};

function renderPanel(props: Partial<React.ComponentProps<typeof DocumentWorkflowPanel>> = {}) {
  return render(
    <DocumentWorkflowPanel
      projectUuid="project-1"
      run={makeRun()}
      elaboration={emptyElaboration}
      assignee={assignee}
      canEdit
      {...props}
    />,
  );
}

describe("DocumentWorkflowPanel", () => {
  beforeEach(() => {
    refresh.mockReset();
    approveDocumentSurveyAction.mockReset();
    requestDocumentSurveyChangesAction.mockReset();
    cancelDocumentWorkflowRunAction.mockReset();
    answerDocumentWorkflowElaborationAction.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders state, snapshots/divergence, findings, attestation, links, and gates in survey_review", () => {
    renderPanel();
    const panel = screen.getByTestId("document-workflow-panel");
    expect(panel).toHaveAttribute("data-run-status", "survey_review");
    expect(screen.getAllByText("status.survey_review").length).toBeGreaterThan(0);
    expect(screen.getByTestId("snapshot-divergence-alert")).toBeInTheDocument();
    expect(screen.getByText("Conflict A")).toBeInTheDocument();
    expect(screen.getByText("Risk B")).toBeInTheDocument();
    expect(screen.getByText("abc123")).toBeInTheDocument();
    expect(screen.getByTestId("markdown")).toHaveTextContent("All good");
    expect(screen.getByRole("button", { name: "gates.approveSurvey" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "gates.requestChanges" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "links.viewProposal" })).toHaveAttribute(
      "href",
      "/projects/project-1/proposals/proposal-1",
    );
    expect(screen.getByRole("link", { name: "links.viewTasks" })).toHaveAttribute(
      "href",
      "/projects/project-1/tasks?proposalUuids=proposal-1",
    );
  });

  it("renders unmapped repo attestation keys instead of an empty definition list", () => {
    renderPanel({
      run: makeRun({ repoSnapshot: { unavailableReason: "scan tool missing" } }),
    });
    expect(screen.getByText("unavailableReason")).toBeInTheDocument();
    expect(screen.getByText("scan tool missing")).toBeInTheDocument();
  });

  it("requires a note for request changes and reflects the returned state/revision count", async () => {
    requestDocumentSurveyChangesAction.mockResolvedValue({
      success: true,
      run: makeRun({ status: "surveying", revisionCount: 1, surveyReviewNote: "Please add rollback steps" }),
    });
    renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "gates.requestChanges" }));
    const confirm = screen.getByRole("button", { name: "gates.confirmRequestChanges" });
    expect(confirm).toBeDisabled();

    fireEvent.change(document.getElementById("changes-note") as HTMLTextAreaElement, {
      target: { value: "Please add rollback steps" },
    });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(requestDocumentSurveyChangesAction).toHaveBeenCalledWith(
        "run-1",
        "Please add rollback steps",
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("document-workflow-panel")).toHaveAttribute(
        "data-run-status",
        "surveying",
      ),
    );
    expect(screen.getByText("panel.revisionCount")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "gates.approveSurvey" })).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it("hides gate actions outside survey_review or for non-editors", () => {
    renderPanel({ run: makeRun({ status: "planning" }) });
    expect(screen.queryByRole("button", { name: "gates.approveSurvey" })).toBeNull();
    expect(screen.queryByRole("button", { name: "gates.requestChanges" })).toBeNull();
    cleanup();

    renderPanel({ canEdit: false });
    expect(screen.queryByRole("button", { name: "gates.approveSurvey" })).toBeNull();
    expect(screen.getByText("gates.onlyReviewers")).toBeInTheDocument();
  });

  it("uses explicit cancel copy in implementing/verifying and confirms cancel with confirm=true", async () => {
    cancelDocumentWorkflowRunAction.mockResolvedValue({
      success: true,
      run: makeRun({ status: "cancelled", failureReason: "stop" }),
    });
    renderPanel({ run: makeRun({ status: "implementing" }) });
    fireEvent.click(screen.getByRole("button", { name: "panel.cancelRun" }));
    expect(
      screen.getByText("panel.cancelImplementingWarning"),
    ).toBeInTheDocument();
    fireEvent.change(document.getElementById("cancel-reason") as HTMLTextAreaElement, {
      target: { value: "stop" },
    });
    fireEvent.click(screen.getByRole("button", { name: "panel.confirmCancel" }));

    await waitFor(() =>
      expect(cancelDocumentWorkflowRunAction).toHaveBeenCalledWith("run-1", {
        reason: "stop",
        confirm: true,
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("document-workflow-panel")).toHaveAttribute(
        "data-run-status",
        "cancelled",
      ),
    );
  });

  it("renders pending elaboration questions read-only for viewers", () => {
    renderPanel({
      canEdit: false,
      run: makeRun({ status: "clarifying" }),
      elaboration: {
        ...emptyElaboration,
        status: "pending_answers",
        summary: { totalQuestions: 1, answeredQuestions: 0, validatedRounds: 0, pendingRound: 1 },
        rounds: [
          {
            uuid: "round-1",
            roundNumber: 1,
            status: "pending_answers",
            isAppended: false,
            createdBy: { type: "agent", uuid: "agent-1" },
            validatedAt: null,
            createdAt: "2026-12-16T10:00:00.000Z",
            questions: [
              {
                uuid: "q-1",
                questionId: "q1",
                text: "Which database?",
                category: "technical_context",
                options: [
                  { id: "pg", label: "PostgreSQL" },
                  { id: "mysql", label: "MySQL" },
                ],
                required: true,
                answer: null,
                issue: null,
              },
            ],
          },
        ],
      },
    });
    expect(screen.getByText(/Which database\?/)).toBeInTheDocument();
    expect(screen.getByText("elaboration.readOnly")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "elaboration.submit" })).toBeNull();
  });

  it("shows waiting/offline copy and explicit no-code-scan attestation for an offline document_only run", () => {
    renderPanel({
      run: makeRun({
        status: "surveying",
        surveyScope: "document_only",
        repoScanConfig: null,
        repoSnapshot: null,
      }),
      assignee: { ...assignee, online: false },
    });
    expect(screen.getByText("panel.assigneeWaiting")).toBeInTheDocument();
    expect(screen.getByText("panel.offlineQueueNote")).toBeInTheDocument();
    expect(screen.getByText("repoAttestation.noCodeScan")).toBeInTheDocument();
    expect(screen.getByText("repoAttestation.agentAttested")).toBeInTheDocument();
  });

  it("shows the offline execution-target warning for document_and_code runs", () => {
    renderPanel({
      run: makeRun({
        status: "surveying",
        surveyScope: "document_and_code",
        repoSnapshot: null,
      }),
      assignee: { ...assignee, online: false },
    });
    expect(screen.getByText("panel.assigneeOffline")).toBeInTheDocument();
    expect(screen.getByText("panel.offlineDocumentAndCodeNote")).toBeInTheDocument();
  });

  it("states the normalized snapshot binding note when the source document diverges after the gate", () => {
    renderPanel();
    expect(screen.getByTestId("snapshot-divergence-alert")).toHaveTextContent(
      /snapshots\.bindingNote/,
    );
    expect(screen.getByText("snapshots.currentVersion")).toBeInTheDocument();
  });
});
