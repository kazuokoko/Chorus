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

vi.mock("@/components/agent-select", () => ({
  AgentSelect: ({
    agents,
    value,
    onValueChange,
    ariaLabel,
  }: {
    agents: Array<{ uuid: string; name: string }>;
    value: string;
    onValueChange: (value: string) => void;
    ariaLabel?: string;
  }) => (
    <select aria-label={ariaLabel} value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="">choose</option>
      {agents.map((agent) => (
        <option key={agent.uuid} value={agent.uuid}>{agent.name}</option>
      ))}
    </select>
  ),
}));

const getDocumentWorkflowCandidatesAction = vi.fn();
const getDocumentWorkflowAgentTargetAction = vi.fn();
const startDocumentWorkflowAction = vi.fn();
vi.mock("../../document-workflow-actions", () => ({
  getDocumentWorkflowCandidatesAction: (...args: unknown[]) => getDocumentWorkflowCandidatesAction(...args),
  getDocumentWorkflowAgentTargetAction: (...args: unknown[]) => getDocumentWorkflowAgentTargetAction(...args),
  startDocumentWorkflowAction: (...args: unknown[]) => startDocumentWorkflowAction(...args),
}));

import { ImplementDocumentDialog } from "../implement-document-dialog";

const eligibleAgent = {
  uuid: "agent-1",
  name: "Orchestrator",
  roles: ["pm_agent"],
  effectivePermissions: ["document:write"],
  missingPermissions: [],
  hasProjectAccess: true,
  eligible: true,
};

const target = (overrides: Record<string, unknown> = {}) => ({
  success: true,
  instances: [],
  resolvedTarget: {
    actorUserUuid: "user-1",
    source: "unconfigured",
    agentUuid: "agent-1",
    host: null,
    cwd: null,
    availability: "offline",
    promptPolicy: "select",
    connectionUuid: null,
    agentInstanceUuid: null,
    ...overrides,
  },
});

function renderDialog(props: Partial<React.ComponentProps<typeof ImplementDocumentDialog>> = {}) {
  return render(
    <ImplementDocumentDialog
      projectUuid="project-1"
      documentUuid="doc-1"
      documentTitle="Design doc"
      hasActiveRun={false}
      {...props}
    />,
  );
}

async function openAndSelectAgent() {
  fireEvent.click(screen.getByRole("button", { name: "documentWorkflow.implementDocument" }));
  const select = await screen.findByLabelText("documentWorkflow.implementDialog.agentLabel");
  fireEvent.change(select, { target: { value: "agent-1" } });
}

describe("ImplementDocumentDialog", () => {
  beforeEach(() => {
    refresh.mockReset();
    getDocumentWorkflowCandidatesAction.mockReset();
    getDocumentWorkflowAgentTargetAction.mockReset();
    startDocumentWorkflowAction.mockReset();
    getDocumentWorkflowCandidatesAction.mockResolvedValue({ success: true, agents: [eligibleAgent] });
    getDocumentWorkflowAgentTargetAction.mockResolvedValue(target());
    startDocumentWorkflowAction.mockResolvedValue({ success: true, runUuid: "run-1", status: "surveying" });
  });

  afterEach(() => {
    cleanup();
  });

  it("shows capability validation feedback and blocks start for an ineligible agent", async () => {
    getDocumentWorkflowCandidatesAction.mockResolvedValue({
      success: true,
      agents: [
        {
          ...eligibleAgent,
          missingPermissions: ["document:write", "proposal:write"],
          eligible: false,
        },
      ],
    });
    getDocumentWorkflowAgentTargetAction.mockResolvedValue(target({ availability: "ready" }));

    renderDialog();
    await openAndSelectAgent();
    expect(await screen.findByTestId("agent-capability-feedback")).toHaveTextContent(
      "documentWorkflow.implementDialog.missingPermissions",
    );
    expect(
      screen.getByRole("button", { name: "documentWorkflow.implementDialog.start" }),
    ).toBeDisabled();
  });

  it("enforces the document_and_code online host+cwd policy and explains the validation error", async () => {
    renderDialog();
    await openAndSelectAgent();
    await waitFor(() =>
      expect(getDocumentWorkflowAgentTargetAction).toHaveBeenCalledWith("project-1", "agent-1"),
    );

    fireEvent.click(
      screen.getByRole("radio", { name: "documentWorkflow.implementDialog.scopeDocumentAndCode" }),
    );
    expect(
      await screen.findByText("documentWorkflow.implementDialog.cwdRequirementError"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "documentWorkflow.implementDialog.start" }),
    ).toBeDisabled();

    getDocumentWorkflowAgentTargetAction.mockResolvedValue(
      target({
        source: "project_fixed",
        host: "host-a",
        cwd: "/repo",
        availability: "ready",
      }),
    );
    // Changing agent reloads the resolved target with a fixed cwd.
    fireEvent.change(screen.getByLabelText("documentWorkflow.implementDialog.agentLabel"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("documentWorkflow.implementDialog.agentLabel"), {
      target: { value: "agent-1" },
    });
    await waitFor(() =>
      expect(screen.queryByText("documentWorkflow.implementDialog.cwdRequirementError")).toBeNull(),
    );
    fireEvent.click(screen.getByRole("button", { name: "documentWorkflow.implementDialog.start" }));
    await waitFor(() => expect(startDocumentWorkflowAction).toHaveBeenCalledTimes(1));
    expect(startDocumentWorkflowAction).toHaveBeenCalledWith(
      expect.objectContaining({
        projectUuid: "project-1",
        documentUuid: "doc-1",
        surveyScope: "document_and_code",
        assigneeType: "agent",
        assigneeUuid: "agent-1",
      }),
    );
  });

  it("starts with an explicit agent_instance target when an online instance is selected", async () => {
    getDocumentWorkflowAgentTargetAction.mockResolvedValue({
      success: true,
      instances: [
        {
          connectionUuid: "conn-1",
          agentInstanceUuid: "instance-1",
          host: "host-a",
          cwd: "/repo",
          effectiveStatus: "online",
        },
      ],
      resolvedTarget: {
        actorUserUuid: "user-1",
        source: "project_fixed",
        agentUuid: "agent-1",
        host: "host-a",
        cwd: "/repo",
        availability: "ready",
        promptPolicy: "suppress",
        connectionUuid: "conn-1",
        agentInstanceUuid: "instance-1",
      },
    });
    renderDialog();
    await openAndSelectAgent();
    await waitFor(() =>
      expect(getDocumentWorkflowAgentTargetAction).toHaveBeenCalledWith("project-1", "agent-1"),
    );
    fireEvent.click(
      screen.getByRole("radio", { name: "documentWorkflow.implementDialog.instanceTargetLabel" }),
    );
    fireEvent.click(
      screen.getByRole("radio", { name: "documentWorkflow.implementDialog.scopeDocumentAndCode" }),
    );
    // Single online instance is auto-selected by InstancePicker.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "documentWorkflow.implementDialog.start" }),
      ).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "documentWorkflow.implementDialog.start" }));
    await waitFor(() => expect(startDocumentWorkflowAction).toHaveBeenCalledTimes(1));
    expect(startDocumentWorkflowAction).toHaveBeenCalledWith(
      expect.objectContaining({
        assigneeType: "agent_instance",
        assigneeUuid: "instance-1",
      }),
    );
  });

  it("shows the waiting/offline notice for a document_only run with an offline agent and disables duplicate starts", async () => {
    const { rerender } = renderDialog();
    await openAndSelectAgent();
    expect(
      await screen.findByText("documentWorkflow.implementDialog.offlineQueueNotice"),
    ).toBeInTheDocument();

    cleanup();
    renderDialog({ hasActiveRun: true });
    const duplicateTrigger = screen.getByRole("button", { name: "documentWorkflow.implementDocument" });
    expect(duplicateTrigger).toBeDisabled();
    expect(duplicateTrigger).toHaveAttribute(
      "title",
      "documentWorkflow.implementDialog.activeRunExists",
    );
  });
});
