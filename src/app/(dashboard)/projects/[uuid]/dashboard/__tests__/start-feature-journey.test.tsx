// @vitest-environment jsdom
//
// Integration coverage for the unified "Start A Feature" dialog wiring the real
// outer workflow switcher to the real Document-first pane. The child network
// calls (server actions / idea POST) are mocked; the dialog lifecycle,
// remember-last preference, multi-doc bundle payload, toast links and
// Feature-first creation path are exercised together.

import "@testing-library/jest-dom/vitest";
import type { ReactElement } from "react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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

const mockPresence = vi.fn();
vi.mock("@/contexts/agent-presence-context", () => ({
  useAgentPresenceOptional: () => mockPresence(),
}));

const mockAuth = vi.fn();
vi.mock("@/contexts/auth-context", () => ({
  useOptionalAuth: () => mockAuth(),
}));

const mockAuthFetch = vi.fn();
vi.mock("@/lib/auth-client", () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

vi.mock("@/components/agent-presence", () => ({
  ConversationalEntry: () => <div>conversational-entry-pane</div>,
  ConversationalDispatchError: class extends Error {},
  DaemonConnectCta: () => <div>daemon-connect-cta</div>,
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

import { NewIdeaDialog } from "../new-idea-dialog";

const COMPANY = "company-1";
const USER = "user-1";
const STORAGE_KEY = `chorus:lastWorkflowChoice:${COMPANY}:${USER}`;

function Harness() {
  const [open, setOpen] = useState(true);
  const [created, setCreated] = useState<string | null>(null);
  return (
    <>
      <NewIdeaDialog
        open={open}
        onOpenChange={setOpen}
        projectUuid="proj-1"
        projectName="Chorus"
        onCreated={setCreated}
      />
      <div data-testid="open-state">{open ? "open" : "closed"}</div>
      <div data-testid="created-state">{created ?? "none"}</div>
    </>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mockAuth.mockReturnValue({
    user: { uuid: USER, email: "u@example.com" },
    company: { uuid: COMPANY, name: "Chorus" },
  });
  // Offline daemon keeps the Conversation tab visible but disabled.
  mockPresence.mockReturnValue({
    connections: [],
    setModalOpen: vi.fn(),
    refreshConnections: vi.fn(),
  });
  mockAuthFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, data: { agents: [] } }),
  });
  getCandidates.mockResolvedValue({
    success: true,
    agents: [
      {
        uuid: "agent-1",
        name: "Orchestrator",
        roles: ["pm_agent"],
        effectivePermissions: ["document:write"],
        missingPermissions: [],
        hasProjectAccess: true,
        eligible: true,
      },
    ],
  });
  getTarget.mockResolvedValue({
    success: true,
    instances: [],
    resolvedTarget: {
      actorUserUuid: USER,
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
        uuid: "doc-existing",
        title: "Existing Spec",
        type: "spec",
        updatedAt: "2026-12-18T10:00:00.000Z",
        hasActiveRun: false,
      },
    ],
  });
  startAction.mockResolvedValue({
    success: true,
    documentUuid: "doc-seed",
    runUuid: "run-1",
    status: "surveying",
    createdDocumentUuids: ["doc-seed", "doc-paste"],
    inputDocumentUuids: ["doc-paste", "doc-existing"],
  });
});

describe("Start A Feature journey — dialog → Document-first pane", () => {
  it("switches from Feature-first to Document-first, submits a multi-doc bundle, shows toast links, and closes", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const featureTab = screen.getByRole("tab", { name: "Feature-first" });
    const docTab = screen.getByRole("tab", { name: "Document-first" });
    expect(featureTab.getAttribute("aria-selected")).toBe("true");
    expect((featureTab as HTMLButtonElement).disabled).toBe(false);
    expect((docTab as HTMLButtonElement).disabled).toBe(false);
    // Regression: offline daemon disables Conversation in Feature-first.
    const convTab = screen.getByRole("tab", { name: "Describe to an agent" }) as HTMLButtonElement;
    expect(convTab.disabled).toBe(true);
    expect(screen.getByText("Describing to an agent needs an online daemon.")).toBeTruthy();

    await user.click(docTab);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("document_first");
    expect(screen.getByTestId("document-first-pane")).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Describe to an agent" })).toBeNull();

    await user.type(screen.getByLabelText(/Feature title/), "New checkout");
    await user.type(screen.getByLabelText(/Short description/), "Short scope description");
    await user.type(screen.getByLabelText("Document title"), "Pasted Spec");
    await user.type(screen.getByLabelText("Document content"), "# Pasted");
    await user.click(screen.getByRole("button", { name: "Add pasted document" }));

    await user.click(screen.getByRole("tab", { name: /^Existing$/ }));
    await screen.findByText("Existing Spec");
    await user.click(screen.getByRole("checkbox", { name: /Existing Spec/ }));

    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Orchestrator agent" }),
      "agent-1",
    );
    const submit = screen.getByRole("button", {
      name: "Create documents & start workflow",
    }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    await user.click(submit);

    await waitFor(() =>
      expect(startAction).toHaveBeenCalledWith({
        projectUuid: "proj-1",
        title: "New checkout",
        description: "Short scope description",
        documents: [
          {
            kind: "new",
            title: "Pasted Spec",
            type: "spec",
            content: "# Pasted",
            sourceType: "external_paste",
            originalFileName: null,
          },
          { kind: "existing", documentUuid: "doc-existing" },
        ],
        surveyScope: "document_only",
        assigneeType: "agent",
        assigneeUuid: "agent-1",
        repoScanConfig: null,
      }),
    );

    expect(mockToastSuccess).toHaveBeenCalledTimes(1);
    const action = mockToastSuccess.mock.calls[0][1]?.action as ReactElement;
    const renderedAction = render(action);
    expect(
      renderedAction.getByRole("link", { name: "View document" }).getAttribute("href"),
    ).toBe("/projects/proj-1/documents/doc-seed");
    expect(
      renderedAction.getByRole("link", { name: "View run" }).getAttribute("href"),
    ).toBe("/projects/proj-1/workflow-runs/run-1");
    await waitFor(() => expect(screen.getByTestId("open-state")).toHaveTextContent("closed"));
  });

  it("remembers Document-first on reopen and still creates a Feature via Feature-first", async () => {
    window.localStorage.setItem(STORAGE_KEY, "document_first");
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ json: async () => ({ success: true, data: { uuid: "idea-1" } }) });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Harness />);

    expect(
      screen.getByRole("tab", { name: "Document-first" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByTestId("document-first-pane")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Feature-first" }));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("idea_first");
    await user.type(screen.getByLabelText("Title"), "Feature first entry");
    await user.click(screen.getByRole("button", { name: /^Create$/ }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects/proj-1/ideas",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ title: "Feature first entry" }),
        }),
      ),
    );
    await waitFor(() => expect(screen.getByTestId("created-state")).toHaveTextContent("idea-1"));
    expect(screen.getByTestId("open-state")).toHaveTextContent("closed");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("idea_first");
  });

  it("keeps derive-child mode form-only with no workflow switcher", () => {
    render(
      <NewIdeaDialog
        open
        onOpenChange={vi.fn()}
        projectUuid="proj-1"
        parentUuid="parent-1"
        parentTitle="Parent feature"
      />,
    );
    expect(screen.queryByRole("tab", { name: "Feature-first" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Document-first" })).toBeNull();
    expect(screen.queryByTestId("document-first-pane")).toBeNull();
    expect(screen.getByLabelText("Title")).toBeTruthy();
  });
});
