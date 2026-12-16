// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../../messages/en.json";
import viMessages from "../../../../messages/vi.json";
import type { AgentTeamDto } from "@/types/agent-team";
import type { ProjectAssignedAgentTeamDto } from "@/types/project-assigned-agent-team";

const { authFetch, toastSuccess } = vi.hoisted(() => ({ authFetch: vi.fn(), toastSuccess: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("sonner", () => ({ toast: { success: toastSuccess } }));

import { ProjectAssignedTeamsSection } from "../project-assigned-teams";

function ok(data: unknown) {
  return new Response(JSON.stringify({ success: true, data }));
}

const template: AgentTeamDto = {
  uuid: "team-one",
  companyUuid: "company-one",
  ownerUuid: "user-one",
  name: "Deploy team",
  description: "Owned template",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  members: [],
};

const assignment: ProjectAssignedAgentTeamDto = {
  uuid: "assignment-one",
  projectUuid: "project-one",
  teamUuid: "team-assigned",
  name: "Build team",
  description: "Can process this project",
  ownerUuid: "user-one",
  assignedByUuid: "user-one",
  createdAt: "2026-01-01T00:00:00.000Z",
  members: [
    { agentUuid: "agent-one", agentName: "Builder", role: "development" },
    { agentUuid: "agent-two", agentName: "Reviewer", role: "review" },
  ],
};

function setupFetch(initialAssignments: ProjectAssignedAgentTeamDto[] = [assignment]) {
  let assignments = initialAssignments;
  authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url === "/api/agent-teams") return ok([template]);
    if (url === "/api/projects/project-one/agent-team-assignments" && init?.method === "POST") {
      const body = JSON.parse(init.body as string) as { teamUuid: string };
      assignments = [...assignments, {
        ...assignment,
        uuid: "assignment-new",
        teamUuid: body.teamUuid,
        name: template.name,
        description: template.description,
        members: [],
      }];
      return ok({ assignment: assignments[assignments.length - 1] });
    }
    if (url.startsWith("/api/projects/project-one/agent-team-assignments/") && init?.method === "DELETE") {
      const teamUuid = url.split("/").pop();
      assignments = assignments.filter((item) => item.teamUuid !== teamUuid);
      return ok({ removed: true, teamUuid });
    }
    if (url === "/api/projects/project-one/agent-team-assignments") return ok({ assignments });
    throw new Error(`Unexpected request ${init?.method ?? "GET"} ${url}`);
  });
  return userEvent.setup();
}

function mount(isAdmin = true, locale: "en" | "vi" = "en", onChanged = vi.fn()) {
  render(
    <NextIntlClientProvider locale={locale} messages={{ en, vi: viMessages }[locale]}>
      <ProjectAssignedTeamsSection projectUuid="project-one" isAdmin={isAdmin} onChanged={onChanged} />
    </NextIntlClientProvider>,
  );
  return onChanged;
}

beforeEach(() => {
  authFetch.mockReset();
  toastSuccess.mockReset();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn().mockReturnValue(false);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ProjectAssignedTeamsSection", () => {
  it("renders assigned teams, member names and the restriction hint", async () => {
    setupFetch();
    mount();
    expect(await screen.findByText("Build team")).toBeInTheDocument();
    expect(screen.getByText("Only agents in the assigned teams can process project items.")).toBeInTheDocument();
    expect(screen.getByText("Builder")).toBeInTheDocument();
    expect(screen.getByText("Reviewer")).toBeInTheDocument();
    expect(screen.getByText("2 agents")).toBeInTheDocument();
  });

  it("counts each agent once when one agent holds multiple team roles", async () => {
    setupFetch([{
      ...assignment,
      members: [
        { agentUuid: "agent-one", agentName: "Builder", role: "development" },
        { agentUuid: "agent-one", agentName: "Builder", role: "review" },
      ],
    }]);
    mount();
    expect(await screen.findByText("Build team")).toBeInTheDocument();
    expect(screen.getByText("1 agent")).toBeInTheDocument();
    expect(screen.getAllByText("Builder")).toHaveLength(1);
  });

  it("is read-only for non-admin project members", async () => {
    setupFetch();
    mount(false);
    expect(await screen.findByText("Build team")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Assign team" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Unassign Build team" })).not.toBeInTheDocument();
  });

  it("assigns an owned template and reloads the list", async () => {
    const user = setupFetch([]);
    const onChanged = mount(true);
    expect(await screen.findByText("No agent teams assigned.")).toBeInTheDocument();
    const select = screen.getByRole("combobox", { name: "Select an agent team" });
    select.focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("option", { name: "Deploy team" }));
    await user.click(screen.getByRole("button", { name: "Assign team" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Agent team assigned."));
    const post = authFetch.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post?.[0]).toBe("/api/projects/project-one/agent-team-assignments");
    expect(JSON.parse(post?.[1]?.body as string)).toEqual({ teamUuid: template.uuid });
    expect(await screen.findByText("Deploy team")).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("unassigns a team through the scoped DELETE route", async () => {
    const user = setupFetch();
    const onChanged = mount(true);
    await user.click(await screen.findByRole("button", { name: "Unassign Build team" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Agent team unassigned."));
    const deletion = authFetch.mock.calls.find(([, init]) => init?.method === "DELETE");
    expect(deletion?.[0]).toBe("/api/projects/project-one/agent-team-assignments/team-assigned");
    expect(await screen.findByText("No agent teams assigned.")).toBeInTheDocument();
    expect(screen.getByText(/No team is assigned/)).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("uses localized strings", async () => {
    setupFetch();
    mount(true, "vi");
    expect(await screen.findByText("Nhóm agent được gán")).toBeInTheDocument();
    expect(screen.getByText("Chỉ các agent thuộc nhóm được gán mới có thể xử lý item trong project.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Bỏ gán Build team" })).toBeInTheDocument();
  });
});
