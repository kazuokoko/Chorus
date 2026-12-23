// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";

const mocks = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), authFetch: vi.fn(), logout: vi.fn() }));
vi.mock("@/hooks/use-progress-router", () => {
  const router = { push: mocks.push, replace: mocks.replace };
  return { useRouter: () => router };
});
vi.mock("next/navigation", () => ({ usePathname: () => "/admin" }));
vi.mock("@/lib/auth-client", () => ({
  authFetch: mocks.authFetch, logout: mocks.logout, resyncRefreshTokenFromStore: async () => false,
}));
vi.mock("@/components/sidebar-preferences", () => ({ SidebarPreferences: () => null }));

import { AdminPanelButton } from "../admin-panel-button";
import AdminLayout from "@/app/admin/layout";
import Home from "@/app/page";

function sessions({ admin, workspace }: { admin: boolean; workspace: boolean }) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(
    JSON.stringify(admin ? { success: true, data: { email: "a@b.c" } } : { success: false }), { status: admin ? 200 : 401 })));
  mocks.authFetch.mockImplementation(async () => new Response(
    JSON.stringify({ success: workspace }), { status: workspace ? 200 : 401 }));
}
const show = (node: React.ReactNode) =>
  render(<NextIntlClientProvider locale="en" messages={en}>{node}</NextIntlClientProvider>);

beforeEach(() => { vi.clearAllMocks(); mocks.logout.mockResolvedValue(undefined); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("switching between the workspace and admin panels", () => {
  it.each([[true, "/admin"], [false, "/login/admin?email=a%2Bx%40b.c"]])("opens the panel (admin session: %s)", async (admin, path) => {
    sessions({ admin, workspace: true });
    show(<AdminPanelButton email="a+x@b.c" />);
    await userEvent.click(screen.getByRole("button", { name: "Admin panel" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith(path));
  });

  it.each([true, false])("links back only when a workspace session exists: %s", async (workspace) => {
    sessions({ admin: true, workspace });
    show(<AdminLayout>content</AdminLayout>);
    await screen.findByText("content");
    if (workspace) expect(await screen.findByRole("link", { name: "Back to workspace" })).toHaveAttribute("href", "/projects");
    else expect(screen.queryByRole("link", { name: "Back to workspace" })).not.toBeInTheDocument();
  });

  it("signs out of both panels from admin", async () => {
    sessions({ admin: true, workspace: true });
    show(<AdminLayout>content</AdminLayout>);
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(mocks.logout).toHaveBeenCalled();
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/login"));
  });

  it.each([
    [{ admin: true, workspace: true }, "/projects"],
    [{ admin: true, workspace: false }, "/admin"],
    [{ admin: false, workspace: true }, "/projects"],
    [{ admin: false, workspace: false }, "/login"],
  ])("lands %j on %s", async (state, path) => {
    sessions(state);
    show(<Home />);
    await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(path));
    expect(mocks.replace).toHaveBeenCalledTimes(1);
  });
});
