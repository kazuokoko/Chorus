// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDocumentType } from "@/lib/document-types";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const refresh = vi.fn();
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ refresh }),
}));
vi.mock("@/hooks/use-presence", () => ({
  usePresence: () => ({ getPresence: () => [] }),
  injectPresence: vi.fn(),
}));
vi.mock("@/hooks/use-dark-class", () => ({ useDarkClass: () => false }));
vi.mock("@/contexts/realtime-context", () => ({
  useRealtimeEntityEvent: () => undefined,
}));
vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/export-dropdown", () => ({
  ExportDropdown: () => <div data-testid="export-dropdown" />,
}));
vi.mock("../actions", () => ({
  getProposalDraftsAction: vi.fn(),
  addDocumentDraftAction: vi.fn(),
  updateDocumentDraftAction: vi.fn(),
  removeDocumentDraftAction: vi.fn(),
  updateTaskDraftAction: vi.fn(),
}));
vi.mock("../task-draft-detail-panel", () => ({
  TaskDraftDetailPanel: () => null,
}));
vi.mock("reactflow", () => ({}));
vi.mock("@xyflow/react", () => ({
  ReactFlow: () => <div data-testid="react-flow" />,
  Background: () => null,
  Controls: () => null,
  Handle: () => null,
  Position: { Top: "top", Bottom: "bottom" },
  useNodesState: () => [[], () => undefined, () => undefined],
  useEdgesState: () => [[], () => undefined, () => undefined],
}));
vi.mock("dagre", () => ({ default: { graphlib: { Graph: class {} }, layout: vi.fn() } }));

import { ProposalEditor } from "../proposal-editor";

const customEnabled: ProjectDocumentType = {
  uuid: "type-integration",
  key: "integration_req",
  label: "Integration requirements",
  purpose: "External integration contracts",
  color: "#1976D2",
  icon: "ClipboardList",
  sortOrder: 0,
  enabled: true,
};

const customDisabled: ProjectDocumentType = {
  uuid: "type-legacy",
  key: "legacy_type",
  label: "Legacy type",
  purpose: "Retired type kept for history",
  color: "#AD1457",
  icon: "ScrollText",
  sortOrder: 1,
  enabled: false,
};

describe("ProposalEditor custom document types", () => {
  beforeEach(() => {
    refresh.mockReset();
    Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture ?? vi.fn();
    Element.prototype.scrollIntoView = Element.prototype.scrollIntoView ?? vi.fn();
    Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture ?? vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders custom draft metadata and offers only enabled custom types for new drafts", async () => {
    render(
      <ProposalEditor
        proposalUuid="proposal-1"
        projectUuid="project-1"
        status="draft"
        customTypes={[customEnabled, customDisabled]}
        taskDrafts={[]}
        documentDrafts={[
          {
            uuid: "draft-1",
            type: "integration_req",
            title: "Partner integration draft",
            content: "body",
          },
          {
            uuid: "draft-2",
            type: "legacy_type",
            title: "Legacy draft",
            content: "",
          },
        ]}
      />,
    );

    expect(screen.getByText("Integration requirements · External integration contracts")).toBeInTheDocument();
    expect(screen.getByText("Legacy type · Retired type kept for history")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "proposals.addDocumentDraft" }));
    fireEvent.click(screen.getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "Integration requirements" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Legacy type" })).not.toBeInTheDocument();
  });

  it("keeps a disabled custom type visible when editing an existing draft that uses it", async () => {
    render(
      <ProposalEditor
        proposalUuid="proposal-1"
        projectUuid="project-1"
        status="draft"
        customTypes={[customEnabled, customDisabled]}
        taskDrafts={[]}
        documentDrafts={[
          {
            uuid: "draft-2",
            type: "legacy_type",
            title: "Legacy draft",
            content: "",
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "proposals.editDraft" }));
    fireEvent.click(screen.getByRole("combobox"));
    expect(
      await screen.findByRole("option", {
        name: "Legacy type (projectSettings.documentTypes.disabledBadge)",
      }),
    ).toBeInTheDocument();
  });
});
