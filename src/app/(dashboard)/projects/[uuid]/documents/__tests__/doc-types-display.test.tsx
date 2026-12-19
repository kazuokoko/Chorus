// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

const push = vi.fn();
const refresh = vi.fn();
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ push, refresh }),
}));

const createDocumentAction = vi.fn();
vi.mock("../actions", () => ({
  createDocumentAction: (...args: unknown[]) => createDocumentAction(...args),
}));

const importExternalDocumentAction = vi.fn();
vi.mock("../document-workflow-actions", () => ({
  importExternalDocumentAction: (...args: unknown[]) => importExternalDocumentAction(...args),
}));

vi.mock("@/components/ui/presence-indicator", () => ({
  PresenceIndicator: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/export-dropdown", () => ({
  ExportDropdown: () => <div data-testid="export-dropdown" />,
}));

import { CreateDocumentDialog } from "../create-document-dialog";
import { ImportExternalDocumentDialog } from "../import-external-document-dialog";
import { DocumentGrid } from "../document-grid";
import { ProjectAccessProvider } from "@/contexts/project-access-context";
import type { ProjectDocumentType } from "@/lib/document-types";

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

describe("document type display surfaces", () => {
  beforeEach(() => {
    push.mockReset();
    refresh.mockReset();
    createDocumentAction.mockReset();
    importExternalDocumentAction.mockReset();
    Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture ?? vi.fn();
    Element.prototype.scrollIntoView = Element.prototype.scrollIntoView ?? vi.fn();
    Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture ?? vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  it("DocumentGrid renders custom labels and deterministic fallback for deleted types", () => {
    render(
      <DocumentGrid
        projectUuid="project-1"
        customTypes={[customEnabled, customDisabled]}
        documents={[
          { uuid: "doc-1", title: "Partner contract", type: "integration_req", version: 1, updatedAt: "2026-01-01T00:00:00Z" },
          { uuid: "doc-2", title: "Old manual", type: "legacy_type", version: 2, updatedAt: "2026-01-02T00:00:00Z" },
          { uuid: "doc-3", title: "Unknown legacy", type: "removed_type", version: 1, updatedAt: "2026-01-03T00:00:00Z" },
        ]}
      />,
    );
    expect(screen.getByText("Integration requirements")).toBeInTheDocument();
    expect(screen.getByText("Legacy type")).toBeInTheDocument();
    // Unknown/deleted type renders the deterministic documents.typeOther fallback.
    expect(screen.getByText("documents.typeOther")).toBeInTheDocument();
    expect(screen.getByText("Partner contract")).toBeInTheDocument();
  });

  it("CreateDocumentDialog offers enabled custom types, hides disabled ones, and shows purpose", async () => {
    createDocumentAction.mockResolvedValue({ success: true, documentUuid: "doc-9" });
    render(
      <ProjectAccessProvider accessLevel="editor">
        <CreateDocumentDialog
          projectUuid="project-1"
          customTypes={[customEnabled, customDisabled]}
        />
      </ProjectAccessProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "documents.newDocument" }));
    fireEvent.click(screen.getByRole("combobox"));
    expect(await screen.findByRole("option", { name: "Integration requirements" })).toBeInTheDocument();
    for (const key of ["typePrd", "typeSpec", "typeTechDesign", "typeAdr", "typeGuide", "typeDesign", "typeNote", "typeOther"]) {
      expect(screen.getByRole("option", { name: `documents.${key}` })).toBeInTheDocument();
    }
    expect(screen.queryByRole("option", { name: "documents.typeReport" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Legacy type" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: "Integration requirements" }));
    expect(screen.getByText("External integration contracts")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/documents.titleLabel/), {
      target: { value: "Partner integration" },
    });
    fireEvent.click(screen.getByRole("button", { name: "common.create" }));

    await waitFor(() =>
      expect(createDocumentAction).toHaveBeenCalledWith(
        expect.objectContaining({
          projectUuid: "project-1",
          title: "Partner integration",
          type: "integration_req",
        }),
      ),
    );
  });

  it("ImportExternalDocumentDialog lists custom enabled types after built-ins and submits custom key", async () => {
    importExternalDocumentAction.mockResolvedValue({ success: true, documentUuid: "doc-7" });
    render(
      <ProjectAccessProvider accessLevel="editor">
        <ImportExternalDocumentDialog
          projectUuid="project-1"
          customTypes={[customEnabled, customDisabled]}
        />
      </ProjectAccessProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "documents.importExternal" }));
    fireEvent.change(screen.getByLabelText(/documents.importDialog.titleLabel/), {
      target: { value: "Imported integration" },
    });
    fireEvent.change(screen.getByLabelText(/documents.importDialog.pasteLabel/), {
      target: { value: "content" },
    });
    fireEvent.click(screen.getByLabelText(/documents.importDialog.docTypeLabel/));
    expect(await screen.findByRole("option", { name: "Integration requirements" })).toBeInTheDocument();
    for (const key of ["typePrd", "typeSpec", "typeTechDesign", "typeAdr", "typeGuide", "typeDesign", "typeNote", "typeOther"]) {
      expect(screen.getByRole("option", { name: `documents.${key}` })).toBeInTheDocument();
    }
    expect(screen.queryByRole("option", { name: "documents.typeReport" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Legacy type" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "Integration requirements" }));
    expect(screen.getByText("External integration contracts")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "documents.importDialog.submit" }));
    await waitFor(() =>
      expect(importExternalDocumentAction).toHaveBeenCalledWith(
        expect.objectContaining({ type: "integration_req" }),
      ),
    );
  });
});
