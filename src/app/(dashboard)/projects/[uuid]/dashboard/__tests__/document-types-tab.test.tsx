// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ refresh }),
}));

vi.mock("next-intl", async () => {
  const en = (await import("../../../../../../../messages/en.json")).default as Record<
    string,
    unknown
  >;
  function resolveKey(ns: string, key: string): string {
    const path = ns ? `${ns}.${key}`.split(".") : key.split(".");
    let node: unknown = en;
    for (const p of path) {
      if (node && typeof node === "object" && p in (node as Record<string, unknown>)) {
        node = (node as Record<string, unknown>)[p];
      } else {
        return `${ns ? ns + "." : ""}${key}`;
      }
    }
    return typeof node === "string" ? node : `${ns ? ns + "." : ""}${key}`;
  }
  function format(template: string, values?: Record<string, unknown>): string {
    if (!values) return template;
    return template.replace(/\{(\w+)\}/g, (_, name) =>
      name in values ? String(values[name]) : `{${name}}`,
    );
  }
  return {
    useTranslations: (ns?: string) => {
      const k = ns ?? "";
      return (key: string, values?: Record<string, unknown>) =>
        format(resolveKey(k, key), values);
    },
  };
});

import { DocumentTypesTab } from "../document-types-tab";
import { DocumentTypesProvider } from "@/contexts/document-types-context";
import type { ProjectDocumentType } from "@/lib/document-types";

const runbook: ProjectDocumentType = {
  uuid: "type-runbook",
  key: "runbook",
  label: "Runbook",
  purpose: "Operational runbooks",
  color: "#00796B",
  icon: "BookOpen",
  sortOrder: 0,
  enabled: true,
};

const integration: ProjectDocumentType = {
  uuid: "type-integration",
  key: "integration_req",
  label: "Integration requirements",
  purpose: "External integration contracts",
  color: "#1976D2",
  icon: "ClipboardList",
  sortOrder: 1,
  enabled: true,
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderTab(canManage = true, initialTypes: ProjectDocumentType[] = []) {
  return render(
    <DocumentTypesProvider customTypes={initialTypes}>
      <DocumentTypesTab projectUuid="project-1" canManage={canManage} />
    </DocumentTypesProvider>,
  );
}

describe("DocumentTypesTab", () => {
  beforeEach(() => {
    refresh.mockReset();
    Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture ?? vi.fn();
    Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture ?? vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders built-in locked types and custom rows in order", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        success: true,
        data: { documentTypes: [integration, runbook] },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    renderTab(true, [runbook, integration]);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/project-1/document-types?includeDisabled=true",
      expect.objectContaining({ cache: "no-store" }),
    ));

    expect(screen.getByText("Built-in types")).toBeInTheDocument();
    expect(screen.getByText("PRD")).toBeInTheDocument();
    const runbookRow = screen.getByTestId("document-type-row-runbook");
    const integrationRow = screen.getByTestId("document-type-row-integration_req");
    expect(runbookRow.compareDocumentPosition(integrationRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(runbookRow).getByText("Runbook")).toBeInTheDocument();
    expect(within(runbookRow).getByText("Operational runbooks")).toBeInTheDocument();
    expect(within(integrationRow).getByText("Integration requirements")).toBeInTheDocument();
  });

  it("is read-only for viewers: hides create/edit/delete and disables toggles", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ success: true, data: { documentTypes: [runbook] } })),
    );

    renderTab(false, [runbook]);

    await screen.findByTestId("document-type-row-runbook");
    expect(screen.getByText("You have read-only access to document types.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add type" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Toggle Runbook" })).toBeDisabled();
  });

  it("validates canonical keys and creates a custom type", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonResponse({
          success: true,
          data: {
            documentType: {
              ...runbook,
              uuid: "type-new",
              key: "ops_runbook",
              label: "Ops runbook",
              purpose: "Operational steps",
              sortOrder: 1,
            },
          },
        });
      }
      return jsonResponse({ success: true, data: { documentTypes: [runbook] } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTab(true, [runbook]);
    await screen.findByTestId("document-type-row-runbook");

    await user.click(screen.getByRole("button", { name: "Add type" }));
    fireEvent.change(screen.getByLabelText(/Key/), { target: { value: "PRD" } });
    fireEvent.change(screen.getByLabelText(/Display label/), { target: { value: "Ops runbook" } });
    fireEvent.change(screen.getByLabelText(/Purpose/), { target: { value: "Operational steps" } });
    await user.click(screen.getByRole("button", { name: "Create type" }));

    expect(await screen.findByText(
      "This key is reserved for a built-in or system document type.",
    )).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);

    fireEvent.change(screen.getByLabelText(/Key/), { target: { value: "  OPS_Runbook  " } });
    await user.click(screen.getByRole("button", { name: "Create type" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects/project-1/document-types",
        expect.objectContaining({
          method: "POST",
          body: expect.stringContaining('"key":"ops_runbook"'),
        }),
      ),
    );
    expect(await screen.findByText("Ops runbook")).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  }, 20000);

  it("rejects duplicate keys and edits an existing type", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonResponse(
          {
            success: false,
            error: {
              code: "CONFLICT",
              message: "duplicate",
              details: { field: "key", key: "runbook" },
            },
          },
          409,
        );
      }
      if (init?.method === "PATCH") {
        return jsonResponse({
          success: true,
          data: {
            documentType: {
              ...runbook,
              label: "Updated runbook",
              purpose: "Updated purpose",
              enabled: false,
            },
          },
        });
      }
      return jsonResponse({ success: true, data: { documentTypes: [runbook] } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTab(true, [runbook]);
    await screen.findByTestId("document-type-row-runbook");

    await user.click(screen.getByRole("button", { name: "Add type" }));
    fireEvent.change(screen.getByLabelText(/Key/), { target: { value: "RUNBOOK" } });
    fireEvent.change(screen.getByLabelText(/Display label/), { target: { value: "Another" } });
    fireEvent.change(screen.getByLabelText(/Purpose/), { target: { value: "Another purpose" } });
    await user.click(screen.getByRole("button", { name: "Create type" }));
    expect(await screen.findByText(
      "A document type with this key already exists in the project.",
    )).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/Display label/), { target: { value: "Updated runbook" } });
    fireEvent.change(screen.getByLabelText(/Purpose/), { target: { value: "Updated purpose" } });
    await user.click(screen.getByRole("switch", { name: "Enabled" }));
    await user.click(screen.getByRole("button", { name: "Save type" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects/project-1/document-types/type-runbook",
        expect.objectContaining({ method: "PATCH" }),
      ),
    );
    expect(await screen.findByText("Updated runbook")).toBeInTheDocument();
    expect(screen.getByText("Disabled")).toBeInTheDocument();
  }, 20000);

  it("reorders custom types by persisting sortOrder updates", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { sortOrder: number };
        const target = String(_url).endsWith("type-runbook") ? runbook : integration;
        return jsonResponse({
          success: true,
          data: { documentType: { ...target, sortOrder: body.sortOrder } },
        });
      }
      return jsonResponse({ success: true, data: { documentTypes: [runbook, integration] } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTab(true, [runbook, integration]);
    await screen.findByTestId("document-type-row-runbook");

    await user.click(screen.getByRole("button", { name: "Move Runbook down" }));

    await waitFor(() => {
      const patchCalls = fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
      expect(patchCalls.length).toBeGreaterThanOrEqual(2);
      expect(patchCalls.some(([url]) => String(url).endsWith("type-runbook"))).toBe(true);
    });
    expect(refresh).toHaveBeenCalled();
  });

  it("disables a type via the row switch without requiring delete", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        expect(JSON.parse(String(init.body))).toEqual({ enabled: false });
        return jsonResponse({
          success: true,
          data: { documentType: { ...runbook, enabled: false } },
        });
      }
      return jsonResponse({ success: true, data: { documentTypes: [runbook] } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTab(true, [runbook]);
    await screen.findByTestId("document-type-row-runbook");

    await user.click(screen.getByRole("switch", { name: "Toggle Runbook" }));

    await waitFor(() => expect(screen.getByText("Disabled")).toBeInTheDocument());
    expect(refresh).toHaveBeenCalled();
  });

  it("shows the 409 usageCount and disable hint when deleting a used type", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return jsonResponse(
          {
            success: false,
            error: {
              code: "CONFLICT",
              message: "Document type is used by 3 documents; disable it instead of deleting",
              details: {
                usageCount: 3,
                hint: "Disable this document type instead of deleting it; existing documents keep referencing it.",
              },
            },
          },
          409,
        );
      }
      return jsonResponse({ success: true, data: { documentTypes: [runbook] } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTab(true, [runbook]);
    await screen.findByTestId("document-type-row-runbook");

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));

    const conflictDialog = await screen.findByRole("alertdialog");
    expect(conflictDialog).toHaveTextContent('"Runbook" is still in use');
    expect(conflictDialog).toHaveTextContent("3");
    expect(conflictDialog).toHaveTextContent(
      "Disable this document type instead of deleting it; existing documents keep referencing it.",
    );
    expect(screen.getByTestId("document-type-row-runbook")).toBeInTheDocument();
  });

  it("deletes an unused custom type and removes it from the list", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        return jsonResponse({
          success: true,
          data: { deleted: true, uuid: "type-runbook", key: "runbook" },
        });
      }
      return jsonResponse({ success: true, data: { documentTypes: [runbook] } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTab(true, [runbook]);
    await screen.findByTestId("document-type-row-runbook");

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));

    await waitFor(() =>
      expect(screen.queryByTestId("document-type-row-runbook")).not.toBeInTheDocument(),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it("shows a load error with retry", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({ success: false, error: { code: "INTERNAL_ERROR", message: "boom" } }, 500);
      return jsonResponse({ success: true, data: { documentTypes: [runbook] } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    renderTab(true, []);

    expect(await screen.findByText("Document types could not be loaded.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("document-type-row-runbook")).toBeInTheDocument();
  });
});
