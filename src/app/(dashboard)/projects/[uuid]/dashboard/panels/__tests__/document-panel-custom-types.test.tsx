// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("@/components/markdown-content", () => ({
  MarkdownContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

import { DocumentPanel } from "../document-panel";
import { DocumentTypesProvider } from "@/contexts/document-types-context";
import type { ProjectDocumentType } from "@/lib/document-types";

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

describe("DocumentPanel document type display", () => {
  afterEach(() => cleanup());

  it("renders a disabled custom type label and purpose from the workspace catalog", () => {
    render(
      <DocumentTypesProvider customTypes={[customDisabled]}>
        <DocumentPanel
          title="Old manual"
          type="legacy_type"
          content="# Content"
          onClose={vi.fn()}
        />
      </DocumentTypesProvider>,
    );
    expect(screen.getByText("Legacy type")).toBeInTheDocument();
    expect(screen.getByTitle("Retired type kept for history")).toBeInTheDocument();
  });

  it("renders unknown/deleted types through the deterministic fallback", () => {
    render(
      <DocumentPanel title="Unknown" type="removed_type" content="body" onClose={vi.fn()} />,
    );
    expect(screen.getByText("documents.typeOther")).toBeInTheDocument();
  });
});
