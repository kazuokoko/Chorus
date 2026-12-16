// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { forwardRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("settings=agent-cwds"),
}));
const refresh = vi.fn();
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ refresh }),
}));
const updateProjectAction = vi.fn();
vi.mock("../../actions", () => ({
  updateProjectAction: (...args: unknown[]) => updateProjectAction(...args),
  deleteProjectAction: vi.fn(),
}));
vi.mock("@/components/project-agent-cwd-settings", () => ({
  ProjectAgentCwdSettings: forwardRef(function MockCwdSettings(_props, ref) {
    if (typeof ref === "object" && ref) {
      ref.current = { validate: vi.fn().mockResolvedValue({ upserts: [], clears: [] }) };
    }
    return <div data-testid="cwd-settings" />;
  }),
}));
vi.mock("../project-access-tab", () => ({
  ProjectAccessTab: () => <div data-testid="access-tab" />,
}));

import { ProjectSettingsModal } from "../project-settings-modal";

describe("ProjectSettingsModal workflow settings", () => {
  beforeEach(() => {
    refresh.mockReset();
    updateProjectAction.mockReset();
    updateProjectAction.mockResolvedValue({ success: true });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            data: { uuid: "project-1", name: "Project One", visibility: "public", accessLevel: "editor" },
          }),
        ),
      ),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("atomically resets the default workflow to idea_first when document-first is disabled", async () => {
    render(
      <ProjectSettingsModal
        projectUuid="project-1"
        projectName="Project One"
        projectDescription={null}
        documentFirstEnabled
        defaultWorkflowType="document_first"
      />,
    );

    const enabledSwitch = await screen.findByRole("switch", {
      name: "projectSettings.workflow.enableLabel",
    });
    expect(enabledSwitch).toBeChecked();
    expect(screen.queryByTestId("workflow-disabled-reset-note")).toBeNull();

    fireEvent.click(enabledSwitch);
    expect(enabledSwitch).not.toBeChecked();
    expect(screen.getByTestId("workflow-disabled-reset-note")).toHaveTextContent(
      "projectSettings.workflow.disabledResetNote",
    );

    const save = screen.getByRole("button", { name: "projectSettings.saveChanges" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);

    await waitFor(() => expect(updateProjectAction).toHaveBeenCalledTimes(1));
    expect(updateProjectAction).toHaveBeenCalledWith(
      "project-1",
      expect.objectContaining({
        documentFirstEnabled: false,
        defaultWorkflowType: "idea_first",
      }),
    );
  });

  it("resets unsaved workflow changes when the dialog is closed and reopened", async () => {
    render(
      <ProjectSettingsModal
        projectUuid="project-1"
        projectName="Project One"
        projectDescription={null}
        documentFirstEnabled
        defaultWorkflowType="document_first"
      />,
    );
    const enabledSwitch = await screen.findByRole("switch", {
      name: "projectSettings.workflow.enableLabel",
    });
    expect(enabledSwitch).toBeChecked();
    fireEvent.click(enabledSwitch);
    expect(enabledSwitch).not.toBeChecked();
    expect(screen.getByTestId("workflow-disabled-reset-note")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("switch", { name: "projectSettings.workflow.enableLabel" })).toBeNull(),
    );

    fireEvent.click(screen.getByRole("button", { name: "dashboard.settings" }));
    const reopenedSwitch = await screen.findByRole("switch", {
      name: "projectSettings.workflow.enableLabel",
    });
    expect(reopenedSwitch).toBeChecked();
    expect(screen.queryByTestId("workflow-disabled-reset-note")).toBeNull();
  });

  it("surfaces a general save error without closing the dialog", async () => {
    updateProjectAction.mockResolvedValue({
      success: false,
      error: { code: "VALIDATION_ERROR", message: "Cannot enable invalid state" },
    });
    render(
      <ProjectSettingsModal
        projectUuid="project-1"
        projectName="Project One"
        projectDescription={null}
      />,
    );
    const save = await screen.findByRole("button", { name: "projectSettings.saveChanges" });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    expect(await screen.findByTestId("settings-general-error")).toHaveTextContent(
      "Cannot enable invalid state",
    );
  });
});
