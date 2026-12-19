// @vitest-environment jsdom
//
// Document-first branch of "Start A Feature": minimal seed form, multi-doc
// sources (paste/upload/existing with active-run lock), run config, submit +
// toast links. Server actions are mocked; service guards are covered in
// document-workflow service/action tests.

import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next-intl", async () => {
  const en = (await import("../../../../../../../messages/en.json")).default as Record<
    string,
    unknown
  >;
  function resolve(namespace: string, key: string): string {
    const fullKey = namespace ? `${namespace}.${key}` : key;
    let node: unknown = en;
    for (const p of fullKey.split(".")) {
      if (node && typeof node === "object" && p in (node as Record<string, unknown>)) {
        node = (node as Record<string, unknown>)[p];
      } else {
        return fullKey;
      }
    }
    return typeof node === "string" ? node : fullKey;
  }
  return {
    useTranslations:
      (namespace = "") =>
      (key: string, params?: Record<string, string | number>) => {
        let s = resolve(namespace, key);
        if (params) {
          for (const [k, v] of Object.entries(params)) {
            s = s.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
          }
        }
        return s;
      },
  };
});

const mockToastSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (...args: unknown[]) => mockToastSuccess(...args) },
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
    <select
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onValueChange(e.target.value)}
    >
      <option value="">choose</option>
      {agents.map((agent) => (
        <option key={agent.uuid} value={agent.uuid}>
          {agent.name}
        </option>
      ))}
    </select>
  ),
}));

vi.mock("@/components/agent-presence/instance-picker", () => ({
  filterOnlineInstances: (instances: unknown[]) => instances,
  InstancePicker: () => <div>instance-picker</div>,
}));

const getCandidates = vi.fn();
const getTarget = vi.fn();
const getPickerDocs = vi.fn();
const startAction = vi.fn();
vi.mock("../../documents/document-workflow-actions", () => ({
  getDocumentWorkflowCandidatesAction: (...args: unknown[]) => getCandidates(...args),
  getDocumentWorkflowAgentTargetAction: (...args: unknown[]) => getTarget(...args),
  getProjectDocumentsForWorkflowPickerAction: (...args: unknown[]) => getPickerDocs(...args),
  startDocumentFirstWorkflowAction: (...args: unknown[]) => startAction(...args),
}));

import { DocumentFirstPane } from "../document-first-pane";

const eligibleAgent = {
  uuid: "agent-1",
  name: "Orchestrator",
  roles: ["pm_agent"],
  effectivePermissions: ["document:write"],
  missingPermissions: [],
  hasProjectAccess: true,
  eligible: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  getCandidates.mockResolvedValue({ success: true, agents: [eligibleAgent] });
  getTarget.mockResolvedValue({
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
    },
  });
  getPickerDocs.mockResolvedValue({
    success: true,
    documents: [
      {
        uuid: "doc-free",
        title: "Existing Free Doc",
        type: "spec",
        updatedAt: "2026-12-18T10:00:00.000Z",
        hasActiveRun: false,
      },
      {
        uuid: "doc-busy",
        title: "Existing Busy Doc",
        type: "prd",
        updatedAt: "2026-12-18T09:00:00.000Z",
        hasActiveRun: true,
      },
    ],
  });
  startAction.mockResolvedValue({
    success: true,
    documentUuid: "doc-seed",
    runUuid: "run-1",
    status: "surveying",
    createdDocumentUuids: ["doc-seed"],
    inputDocumentUuids: ["doc-free"],
  });
});

function renderPane() {
  const onSubmitted = vi.fn();
  const utils = render(
    <DocumentFirstPane projectUuid="proj-1" onSubmitted={onSubmitted} />,
  );
  return { onSubmitted, ...utils };
}

describe("DocumentFirstPane — form + documents + run config", () => {
  it("renders a single form with required title/description and no Conversation tab", async () => {
    renderPane();
    expect(screen.getByText("Start from documents")).toBeTruthy();
    expect(screen.getByLabelText(/Feature title/)).toBeTruthy();
    expect(screen.getByLabelText(/Short description/)).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Describe to an agent" })).toBeNull();
    expect(screen.queryByText("Conversation")).toBeNull();

    const startButton = screen.getByRole("button", {
      name: "Create documents & start workflow",
    }) as HTMLButtonElement;
    expect(startButton.disabled).toBe(true);
    await waitFor(() => expect(getCandidates).toHaveBeenCalledWith("proj-1"));
    await waitFor(() => expect(getPickerDocs).toHaveBeenCalledWith("proj-1"));
  });

  it("locks documents with an active run in the existing picker", async () => {
    const user = userEvent.setup();
    renderPane();
    await user.click(screen.getByRole("tab", { name: "Existing" }));
    await screen.findByText("Existing Free Doc");
    expect(screen.getByText(/Existing Busy Doc/)).toBeTruthy();
    expect(screen.getByText(/Active workflow run — locked/)).toBeTruthy();

    const freeCheckbox = screen.getByRole("checkbox", {
      name: /Existing Free Doc/,
    }) as HTMLButtonElement;
    const busyCheckbox = screen.getByRole("checkbox", {
      name: /Existing Busy Doc/,
    }) as HTMLButtonElement;
    expect(busyCheckbox.disabled).toBe(true);
    await user.click(freeCheckbox);
    expect(freeCheckbox.getAttribute("data-state")).toBe("checked");
  });

  it("supports adding pasted and uploaded documents to the bundle", async () => {
    const user = userEvent.setup();
    renderPane();

    await user.type(screen.getByLabelText("Document title"), "Pasted Spec");
    await user.type(screen.getByLabelText("Document content"), "# Pasted body");
    await user.click(screen.getByRole("button", { name: "Add pasted document" }));
    expect(screen.getByText("Pasted Spec")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Upload" }));
    const file = new File(["# Uploaded body"], "uploaded.md", { type: "text/markdown" });
    fireEvent.change(screen.getByLabelText("Upload document file"), {
      target: { files: [file] },
    });
    await waitFor(() => expect(screen.getByLabelText("Document title")).toHaveValue("uploaded"));
    await user.click(screen.getByRole("button", { name: "Add uploaded document" }));
    expect(screen.getByText("uploaded")).toBeTruthy();
    expect(screen.getByText("Attached documents (2)")).toBeTruthy();
  });

  it("submits seed + bundle + run config, shows toast links, and calls onSubmitted", async () => {
    const user = userEvent.setup();
    const { onSubmitted } = renderPane();

    await user.type(screen.getByLabelText(/Feature title/), "New checkout");
    await user.type(screen.getByLabelText(/Short description/), "Short scope description");

    await user.click(screen.getByRole("tab", { name: "Existing" }));
    await screen.findByText("Existing Free Doc");
    await user.click(
      screen.getByRole("checkbox", { name: /Existing Free Doc/ }),
    );

    const agentSelect = await screen.findByRole("combobox", { name: "Orchestrator agent" });
    await user.selectOptions(agentSelect, "agent-1");

    const startButton = screen.getByRole("button", {
      name: "Create documents & start workflow",
    }) as HTMLButtonElement;
    await waitFor(() => expect(startButton.disabled).toBe(false));
    await user.click(startButton);

    await waitFor(() =>
      expect(startAction).toHaveBeenCalledWith({
        projectUuid: "proj-1",
        title: "New checkout",
        description: "Short scope description",
        documents: [{ kind: "existing", documentUuid: "doc-free" }],
        surveyScope: "document_only",
        assigneeType: "agent",
        assigneeUuid: "agent-1",
        repoScanConfig: null,
      }),
    );
    expect(onSubmitted).toHaveBeenCalledWith(
      expect.objectContaining({ success: true, documentUuid: "doc-seed", runUuid: "run-1" }),
    );
    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
    const toastArgs = mockToastSuccess.mock.calls[0];
    expect(toastArgs[0]).toBe("Documents created and workflow run started");
    const action = toastArgs[1]?.action as ReactElement;
    const renderedAction = render(action);
    expect(
      renderedAction.getByRole("link", { name: "View document" }).getAttribute("href"),
    ).toBe("/projects/proj-1/documents/doc-seed");
    expect(
      renderedAction.getByRole("link", { name: "View run" }).getAttribute("href"),
    ).toBe("/projects/proj-1/workflow-runs/run-1");
  });

  it("submits a multi-document bundle (pasted + uploaded + existing) in one start action", async () => {
    const user = userEvent.setup();
    renderPane();
    await user.type(screen.getByLabelText(/Feature title/), "New checkout");
    await user.type(screen.getByLabelText(/Short description/), "Bundle description");

    await user.type(screen.getByLabelText("Document title"), "Pasted Spec");
    await user.type(screen.getByLabelText("Document content"), "# Pasted body");
    await user.click(screen.getByRole("button", { name: "Add pasted document" }));

    await user.click(screen.getByRole("tab", { name: /^Upload$/ }));
    const file = new File(["# Uploaded body"], "uploaded.md", { type: "text/markdown" });
    fireEvent.change(screen.getByLabelText("Upload document file"), {
      target: { files: [file] },
    });
    await waitFor(() => expect(screen.getByLabelText("Document title")).toHaveValue("uploaded"));
    await user.click(screen.getByRole("button", { name: "Add uploaded document" }));

    await user.click(screen.getByRole("tab", { name: /^Existing$/ }));
    await screen.findByText("Existing Free Doc");
    await user.click(screen.getByRole("checkbox", { name: /Existing Free Doc/ }));

    const agentSelect = await screen.findByRole("combobox", { name: "Orchestrator agent" });
    await user.selectOptions(agentSelect, "agent-1");
    const startButton = screen.getByRole("button", {
      name: "Create documents & start workflow",
    }) as HTMLButtonElement;
    await waitFor(() => expect(startButton.disabled).toBe(false));
    await user.click(startButton);

    await waitFor(() =>
      expect(startAction).toHaveBeenCalledWith({
        projectUuid: "proj-1",
        title: "New checkout",
        description: "Bundle description",
        documents: [
          {
            kind: "new",
            title: "Pasted Spec",
            type: "spec",
            content: "# Pasted body",
            sourceType: "external_paste",
            originalFileName: null,
          },
          expect.objectContaining({
            kind: "new",
            title: "uploaded",
            sourceType: "external_upload",
            originalFileName: "uploaded.md",
          }),
          { kind: "existing", documentUuid: "doc-free" },
        ],
        surveyScope: "document_only",
        assigneeType: "agent",
        assigneeUuid: "agent-1",
        repoScanConfig: null,
      }),
    );
    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
  });

  it("enforces the offline/cwd policy for document_and_code (blocks submit until a ready target exists)", async () => {
    const user = userEvent.setup();
    renderPane();
    await user.type(screen.getByLabelText(/Feature title/), "New checkout");
    await user.type(screen.getByLabelText(/Short description/), "Short scope description");
    const agentSelect = await screen.findByRole("combobox", { name: "Orchestrator agent" });
    await user.selectOptions(agentSelect, "agent-1");

    await user.click(screen.getByLabelText("Document and code"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Document and code survey requires an online execution target/i,
    );
    const startButton = screen.getByRole("button", {
      name: "Create documents & start workflow",
    }) as HTMLButtonElement;
    expect(startButton.disabled).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();

    await user.click(screen.getByLabelText("Document only"));
    await waitFor(() => expect(startButton.disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/agent is offline/i);
  });

  it("surfaces server errors without calling onSubmitted", async () => {
    const user = userEvent.setup();
    startAction.mockResolvedValue({ success: false, error: "An active document workflow run already exists for document \"Busy\" (doc-busy)" });
    const { onSubmitted } = renderPane();
    await user.type(screen.getByLabelText(/Feature title/), "New checkout");
    await user.type(screen.getByLabelText(/Short description/), "Short scope description");
    const agentSelect = await screen.findByRole("combobox", { name: "Orchestrator agent" });
    await user.selectOptions(agentSelect, "agent-1");
    const startButton = screen.getByRole("button", {
      name: "Create documents & start workflow",
    }) as HTMLButtonElement;
    await waitFor(() => expect(startButton.disabled).toBe(false));
    await user.click(startButton);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      'An active document workflow run already exists for document "Busy" (doc-busy)',
    );
    expect(onSubmitted).not.toHaveBeenCalled();
    expect(mockToastSuccess).not.toHaveBeenCalled();
  });
});
