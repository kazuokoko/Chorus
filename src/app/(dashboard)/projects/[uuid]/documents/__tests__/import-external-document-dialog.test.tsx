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

const importExternalDocumentAction = vi.fn();
vi.mock("../document-workflow-actions", () => ({
  importExternalDocumentAction: (...args: unknown[]) => importExternalDocumentAction(...args),
}));

import { ImportExternalDocumentDialog } from "../import-external-document-dialog";
import { ProjectAccessProvider } from "@/contexts/project-access-context";

function renderDialog() {
  return render(
    <ProjectAccessProvider accessLevel="editor">
      <ImportExternalDocumentDialog projectUuid="project-1" />
    </ProjectAccessProvider>,
  );
}

describe("ImportExternalDocumentDialog", () => {
  beforeEach(() => {
    push.mockReset();
    refresh.mockReset();
    importExternalDocumentAction.mockReset();
    importExternalDocumentAction.mockResolvedValue({ success: true, documentUuid: "doc-1" });
  });

  afterEach(() => {
    cleanup();
  });

  it("submits pasted content with source metadata and navigates to the imported document", async () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "documents.importExternal" }));

    fireEvent.change(screen.getByLabelText(/documents.importDialog.titleLabel/), {
      target: { value: "External design" },
    });
    fireEvent.change(screen.getByLabelText(/documents.importDialog.sourceNameLabel/), {
      target: { value: "Wiki" },
    });
    fireEvent.change(screen.getByLabelText(/documents.importDialog.sourceUrlLabel/), {
      target: { value: "https://example.com/design" },
    });
    fireEvent.change(screen.getByLabelText(/documents.importDialog.pasteLabel/), {
      target: { value: "# Design\n\nContent" },
    });

    await waitFor(() => {
      expect(screen.getByText(/SHA-256:/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "documents.importDialog.submit" }));

    await waitFor(() => expect(importExternalDocumentAction).toHaveBeenCalledTimes(1));
    expect(importExternalDocumentAction).toHaveBeenCalledWith(
      expect.objectContaining({
        projectUuid: "project-1",
        title: "External design",
        type: "spec",
        content: "# Design\n\nContent",
        sourceType: "external_paste",
        sourceName: "Wiki",
        sourceUrl: "https://example.com/design",
      }),
    );
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith("/projects/project-1/documents/doc-1"),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it("validates required fields, invalid URLs, and unsupported upload extensions", async () => {
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "documents.importExternal" }));

    fireEvent.click(screen.getByRole("button", { name: "documents.importDialog.submit" }));
    expect(await screen.findByText("documents.importDialog.titleRequired")).toBeInTheDocument();
    expect(importExternalDocumentAction).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/documents.importDialog.titleLabel/), {
      target: { value: "Spec" },
    });
    fireEvent.change(screen.getByLabelText(/documents.importDialog.pasteLabel/), {
      target: { value: "content" },
    });
    fireEvent.change(screen.getByLabelText(/documents.importDialog.sourceUrlLabel/), {
      target: { value: "ftp://example.com/file" },
    });
    fireEvent.click(screen.getByRole("button", { name: "documents.importDialog.submit" }));
    expect(await screen.findByText("documents.importDialog.urlInvalid")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("tab", { name: "documents.importDialog.uploadTab" }));
    const fileInput = (await waitFor(() => {
      const input = document.getElementById("import-file");
      expect(input).not.toBeNull();
      return input as HTMLInputElement;
    }));
    const badFile = new File(["binary"], "design.pdf", { type: "application/pdf" });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    expect(await screen.findByText("documents.importDialog.fileTypeError")).toBeInTheDocument();
    expect(importExternalDocumentAction).not.toHaveBeenCalled();
  });

  it("surfaces server errors and does not navigate", async () => {
    importExternalDocumentAction.mockResolvedValue({ success: false, error: "Import rejected" });
    renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "documents.importExternal" }));
    fireEvent.change(screen.getByLabelText(/documents.importDialog.titleLabel/), {
      target: { value: "Spec" },
    });
    fireEvent.change(screen.getByLabelText(/documents.importDialog.pasteLabel/), {
      target: { value: "content" },
    });
    fireEvent.click(screen.getByRole("button", { name: "documents.importDialog.submit" }));
    expect(await screen.findByText("Import rejected")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  it("renders nothing for viewers", () => {
    render(
      <ProjectAccessProvider accessLevel="viewer">
        <ImportExternalDocumentDialog projectUuid="project-1" />
      </ProjectAccessProvider>,
    );
    expect(screen.queryByRole("button", { name: "documents.importExternal" })).toBeNull();
  });
});
