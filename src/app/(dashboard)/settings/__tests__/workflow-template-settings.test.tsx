// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function makeTranslator(messages: Record<string, unknown>) {
  function resolveKey(ns: string, key: string): string {
    const path = ns ? `${ns}.${key}`.split(".") : key.split(".");
    let node: unknown = messages;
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
  return { resolveKey, format };
}

const localeState = vi.hoisted(() => ({ locale: "en" as "en" | "zh" }));

vi.mock("next-intl", async () => {
  const en = (await import("../../../../../messages/en.json")).default as Record<string, unknown>;
  const zh = (await import("../../../../../messages/zh.json")).default as Record<string, unknown>;
  const catalogs = { en, zh };
  return {
    useTranslations: (ns?: string) => {
      const k = ns ?? "";
      const { resolveKey, format } = makeTranslator(catalogs[localeState.locale]);
      return (key: string, values?: Record<string, unknown>) =>
        format(resolveKey(k, key), values);
    },
  };
});

vi.mock("@/lib/logger-client", () => ({
  clientLogger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { WorkflowTemplateSettings } from "../workflow-template-settings";

const templateDetail = {
  template: { uuid: "tpl-1", name: "Default Workflow", description: "seeded", isDefault: true, revision: 4 },
  statuses: [
    { uuid: "st-todo", key: "todo", label: "To Do", description: null, color: "#6B7280", icon: null, sortOrder: 0, lifecycleCategory: "todo", enterCoreStatus: null, isInitial: true, isTerminal: false, isSystemSeeded: true, archivedAt: null },
    { uuid: "st-inprog", key: "in_progress", label: "In Progress", description: null, color: "#2563EB", icon: null, sortOrder: 1, lifecycleCategory: "in_progress", enterCoreStatus: null, isInitial: false, isTerminal: false, isSystemSeeded: true, archivedAt: null },
    { uuid: "st-verify", key: "to_verify", label: "To Verify", description: null, color: "#D97706", icon: null, sortOrder: 2, lifecycleCategory: "verification", enterCoreStatus: null, isInitial: false, isTerminal: false, isSystemSeeded: true, archivedAt: null },
    { uuid: "st-done", key: "done", label: "Done", description: null, color: "#16A34A", icon: null, sortOrder: 3, lifecycleCategory: "done", enterCoreStatus: null, isInitial: false, isTerminal: true, isSystemSeeded: true, archivedAt: null },
  ],
  transitions: [
    { uuid: "tr-start", key: "start", label: "Start", fromStatusUuid: "st-todo", toStatusUuid: "st-inprog", sortOrder: 0, automationPolicy: "inherit" },
    { uuid: "tr-submit", key: "submit", label: "Submit", fromStatusUuid: "st-inprog", toStatusUuid: "st-verify", sortOrder: 0, automationPolicy: "agent_allowed" },
  ],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock = vi.fn();

describe("WorkflowTemplateSettings", () => {
  beforeEach(() => {
    localeState.locale = "en";
    fetchMock.mockReset();
    global.fetch = fetchMock;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/settings/workflow-template") {
        return jsonResponse({ success: true, data: templateDetail });
      }
      if (url === "/api/auth/me") {
        return jsonResponse({
          success: true,
          data: { user: { workspaceAdmin: true }, company: {} },
        });
      }
      return jsonResponse({ success: true, data: {} });
    });
    Element.prototype.hasPointerCapture = Element.prototype.hasPointerCapture ?? vi.fn();
    Element.prototype.releasePointerCapture = Element.prototype.releasePointerCapture ?? vi.fn();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders statuses, transitions and the revision badge in English", async () => {
    render(<WorkflowTemplateSettings canManage />);
    expect(await screen.findByText("Workflow template")).toBeInTheDocument();
    expect(screen.getByText("Revision 4")).toBeInTheDocument();
    expect(screen.getByText("To Do")).toBeInTheDocument();
    expect(screen.getByText("In Progress")).toBeInTheDocument();
    expect(screen.getByText("Statuses")).toBeInTheDocument();
    expect(screen.getByText("Transitions")).toBeInTheDocument();
    expect(screen.getByText("todo → in_progress")).toBeInTheDocument();
    expect(screen.getByText("Agent allowed")).toBeInTheDocument();
    expect(screen.getByText("Save template")).toBeInTheDocument();
    const swatch = document.querySelector(".wf-status-swatch") as HTMLElement | null;
    expect(swatch).not.toBeNull();
    expect(swatch?.style.getPropertyValue("--swatch")).toBe("#6B7280");
    expect(swatch?.style.getPropertyValue("--swatch-dark")).not.toBe("");
  });

  it("renders localized Chinese copy", async () => {
    localeState.locale = "zh";
    render(<WorkflowTemplateSettings canManage />);
    expect(await screen.findByText("工作流模板")).toBeInTheDocument();
    expect(screen.getByText("版本 4")).toBeInTheDocument();
    expect(screen.getByText("状态")).toBeInTheDocument();
    expect(screen.getByText("流转")).toBeInTheDocument();
    expect(screen.getByText("保存模板")).toBeInTheDocument();
    expect(screen.getByText("添加状态")).toBeInTheDocument();
  });

  it("hides management controls when canManage is false", async () => {
    render(<WorkflowTemplateSettings canManage={false} />);
    expect(await screen.findByText("Workflow template")).toBeInTheDocument();
    expect(screen.queryByText("Save template")).not.toBeInTheDocument();
    expect(screen.queryByText("Add status")).not.toBeInTheDocument();
  });

  it("hides management controls for a non-admin workspace user even when canManage is true", async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/me") {
        return jsonResponse({
          success: true,
          data: { user: { workspaceAdmin: false }, company: {} },
        });
      }
      return jsonResponse({ success: true, data: templateDetail });
    });
    render(<WorkflowTemplateSettings canManage />);
    expect(await screen.findByText("Workflow template")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Save template")).not.toBeInTheDocument());
    expect(screen.queryByText("Add status")).not.toBeInTheDocument();
  });

  it("saves the template through PUT and shows the success notice", async () => {
    render(<WorkflowTemplateSettings canManage />);
    const saveButton = await screen.findByText("Save template");
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/settings/workflow-template" && init?.method === "PUT") {
        return jsonResponse({
          success: true,
          data: { ...templateDetail, template: { ...templateDetail.template, revision: 5 }, migrations: [] },
        });
      }
      return jsonResponse({ success: true, data: templateDetail });
    });
    fireEvent.click(saveButton);
    expect(
      await screen.findByText("Workflow template saved. Inheriting projects now use the new revision."),
    ).toBeInTheDocument();
    expect(await screen.findByText("Revision 5")).toBeInTheDocument();

    const putCall = fetchMock.mock.calls.find(([, init]) => (init as RequestInit)?.method === "PUT");
    expect(putCall).toBeDefined();
    const payload = JSON.parse((putCall![1] as RequestInit).body as string);
    expect(payload.statuses).toHaveLength(4);
    expect(payload.statuses[0].key).toBe("todo");
    expect(payload.transitions).toHaveLength(2);
    expect(payload.transitions[0].fromKey).toBe("todo");
  });

  it("offers the migration target picker when a save hits an in-use status", async () => {
    render(<WorkflowTemplateSettings canManage />);
    const saveButton = await screen.findByText("Save template");
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/settings/workflow-template" && init?.method === "PUT") {
        return jsonResponse(
          {
            success: false,
            error: {
              code: "STATUS_IN_USE",
              message: "in use",
              details: { statusUuid: "st-inprog", statusKey: "in_progress", usageCount: 3, projectCount: 1 },
            },
          },
          409,
        );
      }
      return jsonResponse({ success: true, data: templateDetail });
    });
    fireEvent.click(saveButton);
    expect(await screen.findByText(/still in use/)).toBeInTheDocument();
    expect(screen.getByText("Migration target")).toBeInTheDocument();
  });

  it("deletes an unused status through the delete endpoint after confirmation", async () => {
    render(<WorkflowTemplateSettings canManage />);
    await screen.findByText("Workflow template");
    const deleteButtons = screen.getAllByLabelText(/Delete /);
    fireEvent.click(deleteButtons[1]);
    const confirm = await screen.findByText("Delete", { selector: "[data-slot], button" });
    // The AlertDialog action button shares the label; pick the dialog action.
    const actions = screen.getAllByText("Delete").filter((el) => el.closest("[role='alertdialog']"));
    void confirm;
    fireEvent.click(actions[actions.length - 1]);
    await waitFor(() => {
      const deleteCall = fetchMock.mock.calls.find(([url], ) =>
        String(url).includes("/api/settings/workflow-template/statuses/st-inprog"),
      );
      expect(deleteCall).toBeDefined();
    });
  });
});
