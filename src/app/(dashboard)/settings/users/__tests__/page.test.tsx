// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

// The deprecated page is a static informational placeholder: the translate
// mock passes keys through so the test can assert which localized keys the
// page renders, and authFetch is tracked to prove the page never fetches.
const { authFetch, translate } = vi.hoisted(() => ({
  authFetch: vi.fn(),
  translate: (key: string) => key,
}));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("next-intl", () => ({ useTranslations: () => translate, useLocale: () => "en" }));
// next/link renders a real anchor so the back-to-settings href is assertable.
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
import WorkspaceUsersPage from "../page";

describe("deprecated workspace users page", () => {
  beforeEach(() => {
    authFetch.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("renders the deprecated informational copy with localized keys", () => {
    render(<WorkspaceUsersPage />);
    expect(screen.getByRole("heading", { name: "title" })).toBeInTheDocument();
    expect(screen.getByText("deprecatedDescription")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("deprecatedTitle");
    expect(screen.getByText("deprecatedNotice")).toBeInTheDocument();
  });

  it("offers a back-to-settings navigation link", () => {
    render(<WorkspaceUsersPage />);
    const link = screen.getByRole("link", { name: "backToSettings" });
    expect(link).toHaveAttribute("href", "/settings");
  });

  it("exposes no mutation controls, tables or dialogs", () => {
    render(<WorkspaceUsersPage />);
    expect(screen.queryByRole("button", { name: "actions.invite" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /actionsFor/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Only the back-to-settings link exists as an interactive control.
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("performs no network requests at all", () => {
    render(<WorkspaceUsersPage />);
    expect(authFetch).not.toHaveBeenCalled();
  });
});