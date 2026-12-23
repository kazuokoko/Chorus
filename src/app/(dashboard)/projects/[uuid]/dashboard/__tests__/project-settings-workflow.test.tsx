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

describe("ProjectSettingsModal without workflow settings", () => {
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

  it("does not render workflow controls and omits workflow fields when saving general settings", async () => {
    render(
      <ProjectSettingsModal
        projectUuid="project-1"
        projectName="Project One"
        projectDescription={null}
      />,
    );

    const save = await screen.findByRole("button", { name: "projectSettings.saveChanges" });
    await waitFor(() => expect(save).toBeEnabled());

    expect(screen.queryByRole("switch")).toBeNull();
    expect(document.querySelector("#document-first-enabled")).toBeNull();
    expect(document.querySelector("#default-workflow-type")).toBeNull();
    expect(screen.queryByTestId("workflow-disabled-reset-note")).toBeNull();
    expect(screen.getByRole("tab", { name: "projectSettings.workflow.tab" })).toBeInTheDocument();

    fireEvent.click(save);
    await waitFor(() => expect(updateProjectAction).toHaveBeenCalledTimes(1));
    const [, payload] = updateProjectAction.mock.calls[0];
    expect(payload).toEqual(expect.objectContaining({
      name: "Project One",
      description: null,
    }));
    expect(payload).not.toHaveProperty("documentFirstEnabled");
    expect(payload).not.toHaveProperty("defaultWorkflowType");
  });

  it("surfaces a general save error without closing the dialog", async () => {
    updateProjectAction.mockResolvedValue({
      success: false,
      error: { code: "VALIDATION_ERROR", message: "Cannot update project" },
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
      "Cannot update project",
    );
  });

  it("uses the general save-failed message when the error has no message", async () => {
    updateProjectAction.mockResolvedValue({
      success: false,
      error: { code: "INTERNAL_ERROR", message: "" },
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
      "projectSettings.saveFailed",
    );
  });
});
