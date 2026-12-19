// @vitest-environment jsdom
//
// Unified "Start A Feature" dialog: outer workflow switcher (Feature-first |
// Document-first, both always enabled), Feature-first pane untouched, and the
// remember-last-per-user preselect stored in localStorage.

import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next-intl", async () => {
  const en = (await import("../../../../../../../messages/en.json")).default as Record<
    string,
    unknown
  >;
  function resolve(namespace: string, key: string): string {
    const fullKey = namespace ? `${namespace}.${key}` : key;
    let node: unknown = en;
    for (const p of fullKey.split(".")) {
      if (node && typeof node === "object" && p in (node as Record<string, unknown>)) {
        node = (node as Record<string, unknown>)[p];
      } else {
        return fullKey;
      }
    }
    return typeof node === "string" ? node : fullKey;
  }
  return {
    useTranslations:
      (namespace = "") =>
      (key: string, params?: Record<string, string | number>) => {
        let s = resolve(namespace, key);
        if (params) {
          for (const [k, v] of Object.entries(params)) {
            s = s.replace(new RegExp(`\\{${k}\\}`, "g"), String(v));
          }
        }
        return s;
      },
  };
});

const mockSuccess = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: (...args: unknown[]) => mockSuccess(...args) },
}));

const mockPresence = vi.fn();
vi.mock("@/contexts/agent-presence-context", () => ({
  useAgentPresenceOptional: () => mockPresence(),
}));

const mockAuth = vi.fn();
vi.mock("@/contexts/auth-context", () => ({
  useOptionalAuth: () => mockAuth(),
}));

const mockAuthFetch = vi.fn();
vi.mock("@/lib/auth-client", () => ({
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));

vi.mock("@/components/agent-presence", () => ({
  ConversationalEntry: () => <div>conversational-entry-pane</div>,
  ConversationalDispatchError: class extends Error {},
  DaemonConnectCta: () => <div>daemon-connect-cta</div>,
}));

vi.mock("../document-first-pane", () => ({
  DocumentFirstPane: () => (
    <div>
      <p>Start from documents</p>
    </div>
  ),
}));

import { NewIdeaDialog } from "../new-idea-dialog";

const COMPANY = "company-1";
const USER = "user-1";
const STORAGE_KEY = `chorus:lastWorkflowChoice:${COMPANY}:${USER}`;

function setAuth(over: { company?: string | null; user?: string | null } = {}) {
  const company = over.company === undefined ? COMPANY : over.company;
  const user = over.user === undefined ? USER : over.user;
  mockAuth.mockReturnValue(
    company && user
      ? {
          user: { uuid: user, email: "u@example.com" },
          company: { uuid: company, name: "Chorus" },
        }
      : null,
  );
}

function renderDialog(over: Partial<Parameters<typeof NewIdeaDialog>[0]> = {}) {
  const onOpenChange = vi.fn();
  const onCreated = vi.fn();
  const utils = render(
    <NewIdeaDialog
      open
      onOpenChange={onOpenChange}
      projectUuid="proj-1"
      projectName="Chorus"
      onCreated={onCreated}
      {...over}
    />,
  );
  return { onOpenChange, onCreated, ...utils };
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  setAuth();
  mockPresence.mockReturnValue({
    connections: [
      {
        uuid: "c1",
        agentUuid: "agent-1",
        agentName: "Alpha",
        host: "host",
        cwd: "/project",
        effectiveStatus: "online",
      },
    ],
    setModalOpen: vi.fn(),
    refreshConnections: vi.fn(),
  });
  mockAuthFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, data: { agents: [] } }),
  });
});

describe("Start A Feature dialog — workflow switcher", () => {
  it("renders both branches enabled and defaults to Feature-first for a first-time user", () => {
    renderDialog();
    const ideaFirst = screen.getByRole("tab", { name: "Feature-first" }) as HTMLButtonElement;
    const documentFirst = screen.getByRole("tab", { name: "Document-first" }) as HTMLButtonElement;
    expect(ideaFirst.disabled).toBe(false);
    expect(documentFirst.disabled).toBe(false);
    expect(ideaFirst.getAttribute("aria-selected")).toBe("true");
    expect(documentFirst.getAttribute("aria-selected")).toBe("false");
    // Feature-first pane retains the existing Form/Conversation tabs + form.
    expect(screen.getByRole("tab", { name: "Fill a form" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Describe to an agent" })).toBeTruthy();
    expect(screen.getByLabelText("Title")).toBeTruthy();
  });

  it("switches to Document-first and back, persisting the branch on each change", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.click(screen.getByRole("tab", { name: "Document-first" }));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("document_first");
    expect(screen.queryByLabelText("Title")).toBeNull();
    expect(screen.getByText("Start from documents")).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: "Feature-first" }));
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("idea_first");
    expect(screen.getByLabelText("Title")).toBeTruthy();
  });

  it("preselects the user's last choice on open", () => {
    window.localStorage.setItem(STORAGE_KEY, "document_first");
    renderDialog();
    expect(
      screen.getByRole("tab", { name: "Document-first" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByText("Start from documents")).toBeTruthy();
    expect(screen.queryByLabelText("Title")).toBeNull();
  });

  it("remembers per user across projects and ignores another user's choice", () => {
    window.localStorage.setItem(STORAGE_KEY, "document_first");
    setAuth({ user: "user-2" });
    renderDialog({ projectUuid: "proj-other" });
    expect(
      screen.getByRole("tab", { name: "Feature-first" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByLabelText("Title")).toBeTruthy();
  });

  it("keeps derive-child mode form-only with no workflow switcher", () => {
    renderDialog({ parentUuid: "parent-1", parentTitle: "Parent idea" });
    expect(screen.queryByRole("tab", { name: "Feature-first" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Document-first" })).toBeNull();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByLabelText("Title")).toBeTruthy();
  });
});

describe("Start A Feature dialog — Feature-first submission", () => {
  it("creates the Feature exactly as before and persists idea_first on submit", async () => {
    window.localStorage.setItem(STORAGE_KEY, "document_first");
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ json: async () => ({ success: true, data: { uuid: "idea-1" } }) });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    const { onOpenChange, onCreated } = renderDialog();

    // Preselected Document-first → switch to Feature-first, then submit.
    await user.click(screen.getByRole("tab", { name: "Feature-first" }));
    await user.type(screen.getByLabelText("Title"), "Start feature idea");
    await user.click(screen.getByRole("button", { name: "Create" }));

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/projects/proj-1/ideas",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ title: "Start feature idea" }),
      }),
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onCreated).toHaveBeenCalledExactlyOnceWith("idea-1");
    expect(window.localStorage.getItem(STORAGE_KEY)).toBe("idea_first");
  });

  it("guards Enter submission during IME composition and submits on a plain Enter", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue({ json: async () => ({ success: true, data: { uuid: "idea-2" } }) });
    vi.stubGlobal("fetch", fetchMock);
    renderDialog();
    const input = screen.getByLabelText("Title") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "测试" } });

    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    expect(await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))).toBeTruthy();
  });
});
