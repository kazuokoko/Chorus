// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";
import zh from "../../../../../../../messages/zh.json";

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  getDeveloperAgentsAction: vi.fn(),
  getAgentInstancesAction: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/auth-client", () => ({ authFetch: mocks.authFetch }));
vi.mock("../../tasks/[taskUuid]/actions", () => ({
  getDeveloperAgentsAction: mocks.getDeveloperAgentsAction,
  getAgentInstancesAction: mocks.getAgentInstancesAction,
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

import { ProjectWorkflowTab } from "../project-workflow-tab";

const baseWorkflow = {
  mode: "inherit",
  provenance: "template",
  scopeUuid: "tpl-1",
  templateUuid: "tpl-1",
  templateRevisionAtOverride: null,
  automationMode: "manual_gates",
  automationMaxConsecutive: 8,
  statuses: [
    { uuid: "st-todo", key: "todo", label: "To Do", color: "#6B7280", sortOrder: 0, lifecycleCategory: "todo", enterCoreStatus: null, isInitial: true, isTerminal: false, isSystemSeeded: true },
    { uuid: "st-prog", key: "in_progress", label: "In Progress", color: "#2563EB", sortOrder: 1, lifecycleCategory: "in_progress", enterCoreStatus: null, isInitial: false, isTerminal: false, isSystemSeeded: true },
    { uuid: "st-done", key: "done", label: "Done", color: "#16A34A", sortOrder: 2, lifecycleCategory: "done", enterCoreStatus: null, isInitial: false, isTerminal: true, isSystemSeeded: true },
  ],
  transitions: [
    { uuid: "tr-1", key: "start", label: "Start", fromStatusUuid: "st-todo", toStatusUuid: "st-prog", sortOrder: 0, automationPolicy: "inherit" },
  ],
  adjacency: {},
  bindings: [],
};

beforeEach(() => {
  mocks.authFetch.mockReset();
  mocks.getDeveloperAgentsAction.mockReset().mockResolvedValue({
    agents: [{ uuid: "ag-1", name: "Builder-Agent" }],
    users: [],
  });
  mocks.getAgentInstancesAction.mockReset().mockResolvedValue({ instances: [], resolvedTarget: null });
  mocks.toastSuccess.mockReset();
  mocks.toastError.mockReset();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProjectWorkflowTab", () => {
  it("displays inherit state and materializes project override on customize", async () => {
    const overrideWorkflow = { ...baseWorkflow, mode: "override", provenance: "project", templateRevisionAtOverride: 2 };
    mocks.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/workflow")) {
        return new Response(JSON.stringify({ success: true, data: { workflow: baseWorkflow } }));
      }
      if (url.endsWith("/workflow/override") && init?.method === "PUT") {
        return new Response(JSON.stringify({ success: true, data: { workflow: overrideWorkflow } }));
      }
      return new Response(JSON.stringify({ success: true, data: {} }));
    });

    const user = userEvent.setup();
    render(
      <NextIntlClientProvider locale="en" messages={en}>
        <ProjectWorkflowTab projectUuid="project-1" canEdit />
      </NextIntlClientProvider>,
    );

    expect(await screen.findByTestId("workflow-mode-badge")).toHaveTextContent("Inheriting company template");
    await user.click(screen.getByRole("button", { name: "Customize workflow" }));
    await waitFor(() =>
      expect(screen.getByTestId("workflow-mode-badge")).toHaveTextContent("Project override"),
    );
    expect(screen.getByText("Based on template rev 2")).toBeInTheDocument();
  });

  it("supports adding a custom status, binding an agent, and resetting to template in zh locale", async () => {
    const overrideWorkflow = {
      ...baseWorkflow,
      mode: "override",
      provenance: "project",
      templateRevisionAtOverride: 1,
    };
    const withReopened = {
      ...overrideWorkflow,
      statuses: [
        ...overrideWorkflow.statuses,
        { uuid: "st-reopen", key: "reopened", label: "Reopened", color: "#D97706", sortOrder: 3, lifecycleCategory: "in_progress", enterCoreStatus: null, isInitial: false, isTerminal: false, isSystemSeeded: false },
      ],
    };

    mocks.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/workflow")) {
        return new Response(JSON.stringify({ success: true, data: { workflow: overrideWorkflow } }));
      }
      if (url.endsWith("/workflow/statuses") && init?.method === "POST") {
        return new Response(JSON.stringify({ success: true, data: { workflow: withReopened } }));
      }
      if (url.includes("/agent-binding") && init?.method === "PUT") {
        return new Response(JSON.stringify({
          success: true,
          data: {
            workflow: {
              ...withReopened,
              bindings: [{ uuid: "b-1", statusUuid: "st-reopen", primaryAgentUuid: "ag-1", primaryAgentInstanceUuid: null, backupAgentUuid: null, backupAgentInstanceUuid: null, instructions: "Fix it", enabled: true }],
            },
          },
        }));
      }
      if (url.endsWith("/workflow/reset") && init?.method !== "POST") {
        return new Response(JSON.stringify({ success: true, data: { columns: [], templateError: null, canReset: true } }));
      }
      if (url.endsWith("/workflow/reset") && init?.method === "POST") {
        return new Response(JSON.stringify({ success: true, data: { workflow: baseWorkflow } }));
      }
      return new Response(JSON.stringify({ success: true, data: {} }));
    });

    const user = userEvent.setup();
    render(
      <NextIntlClientProvider locale="zh" messages={zh}>
        <ProjectWorkflowTab projectUuid="project-1" canEdit />
      </NextIntlClientProvider>,
    );

    expect(await screen.findByTestId("workflow-mode-badge")).toHaveTextContent("项目自定义");
    await user.click(screen.getByRole("button", { name: "添加列" }));
    const workflowMessages = zh.projectSettings.workflow;
    await user.type(screen.getByPlaceholderText(workflowMessages.statusKeyPlaceholder), "reopened");
    await user.type(screen.getByPlaceholderText(workflowMessages.statusLabelPlaceholder), "Reopened");
    await user.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByTestId("workflow-status-row-reopened")).toBeInTheDocument();

    // Reset to template dialog
    await user.click(screen.getByRole("button", { name: "重置为模板" }));
    expect(await screen.findByText("重置工作流为公司模板？")).toBeInTheDocument();
  });

  describe("reset to template", () => {
    const override = { ...baseWorkflow, mode: "override", provenance: "project" };
    // Same shape as getProjectWorkflowResetPlan.
    const column = (key: string, category: string, taskCount: number, targets: string[]) => ({
      uuid: `st-${key}`, key, label: key, lifecycleCategory: category, archived: false, taskCount,
      targets: targets.map((target) => ({ uuid: `tpl-${target}`, key: target, label: target })),
      defaultTargetUuid: targets[0] ? `tpl-${targets[0]}` : null,
      blocked: taskCount > 0 && targets.length === 0,
    });
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

    async function openReset(plan: Response, reset: Response = json({})) {
      mocks.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/workflow/reset")) return init?.method === "POST" ? reset : plan;
        return json({ success: true, data: { workflow: override } });
      });
      const user = userEvent.setup();
      render(
        <NextIntlClientProvider locale="en" messages={en}>
          <ProjectWorkflowTab projectUuid="project-1" canEdit />
        </NextIntlClientProvider>,
      );
      await user.click(await screen.findByRole("button", { name: en.projectSettings.workflow.resetToTemplate }));
      return user;
    }
    const posts = () => mocks.authFetch.mock.calls.filter(([url, init]) => String(url).endsWith("/workflow/reset") && init?.method === "POST");
    const confirmButton = () => screen.getByRole("button", { name: en.projectSettings.workflow.resetToTemplate });
    const okPlan = { columns: [column("todo", "todo", 2, ["todo"]), column("qa", "verification", 0, ["to_verify"])], templateError: null, canReset: true };

    it("submits the server's default target for every column", async () => {
      const user = await openReset(json({ success: true, data: okPlan }), json({ success: true, data: { workflow: baseWorkflow } }));
      await waitFor(() => expect(confirmButton()).toBeEnabled());
      expect(screen.getByText("(2 tasks)")).toBeInTheDocument();
      await user.click(confirmButton());
      await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
      expect(JSON.parse(posts()[0][1].body)).toEqual({
        confirm: true, migrationMap: { "st-todo": "tpl-todo", "st-qa": "tpl-to_verify" },
      });
    });

    it("warns and blocks the reset while a column has nowhere to send its tasks", async () => {
      await openReset(json({ success: true, data: {
        columns: [column("todo", "todo", 1, ["todo"]), column("QA", "verification", 3, [])], templateError: null, canReset: false,
      } }));
      const alert = await screen.findByText(/"QA" has 3 task\(s\).*no "Verification" column/);
      expect(alert).toBeInTheDocument();
      expect(confirmButton()).toBeDisabled();
      expect(posts()).toHaveLength(0);
    });

    it("explains an invalid company template", async () => {
      await openReset(json({ success: true, data: { columns: [], templateError: "Needs a terminal status", canReset: false } }));
      expect(await screen.findByText(/Needs a terminal status/)).toBeInTheDocument();
      expect(confirmButton()).toBeDisabled();
    });

    it("shows the server's message when the reset is rejected", async () => {
      const user = await openReset(json({ success: true, data: okPlan }), json({ success: false, error: { code: "x", message: "Reset rejected" } }, 400));
      await waitFor(() => expect(confirmButton()).toBeEnabled());
      await user.click(confirmButton());
      await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("Reset rejected"));
    });

    it("does not offer a reset when the preview cannot be loaded", async () => {
      await openReset(json({ success: false, error: { code: "x", message: "No access" } }, 403));
      await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("No access"));
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
  });
});
