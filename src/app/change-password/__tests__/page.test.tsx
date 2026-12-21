// @vitest-environment jsdom
// src/app/change-password/__tests__/page.test.tsx
// Tests for the forced password rotation page: the guard only renders the
// form for a restricted `password_change` session with a local credential,
// every other answer bounces to /login, the page is non-dismissable (no
// back/cancel affordance), and success/expiry route to the re-login screen.
// Kiểm thử trang ép đổi mật khẩu: guard chỉ render form cho phiên hạn chế
// `password_change` với local credential, mọi câu trả lời khác đẩy về /login,
// trang không thể bỏ qua (không có nút back/cancel), và thành công/hết hạn
// điều hướng về màn đăng nhập lại.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import messages from "../../../../messages/en.json";
import zhMessages from "../../../../messages/zh.json";
let localeMessages: Record<string, unknown> = messages;

const { push, replace } = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push, replace }) }));
vi.mock("@/lib/auth-client", () => ({ authFetch: (...args: Parameters<typeof fetch>) => fetch(...args) }));
vi.mock("next-intl", () => ({ useTranslations: (namespace?: string) => (key: string, values?: Record<string, unknown>) => {
  let value: unknown = localeMessages;
  for (const part of (namespace ? `${namespace}.${key}` : key).split(".")) value = (value as Record<string, unknown>)[part];
  let text = String(value);
  for (const [k, v] of Object.entries(values ?? {})) text = text.replaceAll(`{${k}}`, String(v));
  return text;
} }));
import ChangePasswordPage from "@/app/change-password/page";

/**
 * Fixed-palette classes that would break theme semantics.
 * AC-5: surfaces must style through semantic tokens (bg-background,
 * text-foreground, bg-primary/10, ...) that resolve via CSS variables in
 * both the light palette and the `.dark` palette — never hard-coded colors.
 * Note: shared shadcn/ui base components (Input, Button) legitimately ship
 * `dark:` variants in their own class strings (dark:bg-input/30,
 * dark:aria-invalid:ring-destructive/40, ...), so whole-page HTML is only
 * scanned for fixed palette colors; `dark:` overrides are checked on this
 * task's own elements only (DARK_OVERRIDE_CLASS below).
 * Lớp màu cố định phá vỡ ngữ nghĩa theme. AC-5: các bề mặt phải dùng token
 * ngữ nghĩa (giải qua CSS biến trong cả palette light và `.dark`) — không
 * màu cứng. Lưu ý: các component nền shadcn/ui (Input, Button) hợp lệ khi
 * mang biến thể `dark:` trong class riêng của chúng, nên toàn bộ HTML trang
 * chỉ được quét màu palette cố định; còn `dark:` chỉ kiểm tra trên các phần
 * tử của chính task này (DARK_OVERRIDE_CLASS bên dưới).
 */
const FIXED_PALETTE_CLASS = /\b(?:bg|text)-(?:white|black|(?:gray|slate|zinc|neutral|stone)-\d{2,3})\b/;

/**
 * `dark:` override check — applied ONLY to this task's own markup (the
 * rotation-page wrapper and Card). Shared shadcn base classes carrying
 * `dark:` variants are infrastructure, not task surfaces.
 * Kiểm tra ghi đè `dark:` — CHỈ áp dụng cho markup của chính task (khung
 * trang xoay mật khẩu và Card). Class nền shadcn chung có biến thể `dark:`
 * là hạ tầng, không phải bề mặt của task.
 */
const DARK_OVERRIDE_CLASS = /\bdark:/;

let securityState: Record<string, unknown> | null = null;
let securityStatus = 200;
let mutation: { status: number; body: Record<string, unknown> };
let requests: Array<{ url: string; method?: string; body?: Record<string, string> }>;

/** Restricted rotation session as issued by the login route. */
function restrictedState(): Record<string, unknown> {
  return { email: "alice@example.com", authType: "local", localAuthEnabled: true, oidcEnabled: false, localCredentialEnabled: true, passwordChangeRequired: true, sessionScope: "password_change", workspaceAdmin: false };
}

beforeEach(() => {
  vi.clearAllMocks(); localeMessages = messages; requests = [];
  securityState = restrictedState();
  securityStatus = 200;
  mutation = { status: 200, body: { success: true, data: { changed: true } } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url === "/api/users/me/security") {
      const data = securityState === null ? { success: false, error: { message: "No active session" } } : { success: true, data: securityState };
      return { ok: securityStatus === 200, status: securityStatus, json: async () => data };
    }
    if (url === "/api/users/me/password") {
      return { ok: mutation.status === 200, status: mutation.status, json: async () => mutation.body };
    }
    return { ok: false, status: 404, json: async () => ({ success: false }) };
  }));
  window.history.replaceState(null, "", "/change-password");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.classList.remove("dark"); });

async function fillForm(current: string, next: string) {
  await userEvent.type(screen.getByLabelText("Current password"), current);
  await userEvent.type(screen.getByLabelText("New password"), next);
  await userEvent.type(screen.getByLabelText("Confirm new password"), next);
}

describe("ChangePasswordPage guard", () => {
  it("renders the non-dismissable form for a restricted rotation session", async () => {
    render(<ChangePasswordPage />);
    expect(await screen.findByText("Password change required")).toBeTruthy();
    expect(screen.getByText("Your password must be rotated. Enter your current password and choose a new one.")).toBeTruthy();
    expect(screen.getByLabelText("Current password")).toBeTruthy();
    // Non-dismissable: no back/cancel affordance anywhere on the page.
    expect(screen.queryByRole("button", { name: /back|cancel/i })).toBeNull();
    expect(screen.queryByText(/back|cancel/i)).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    expect(requests.some((r) => r.url === "/api/users/me/security")).toBe(true);
  });

  it("bounces a full (non-restricted) session to /login", async () => {
    securityState = { ...restrictedState(), passwordChangeRequired: false, sessionScope: "full" };
    render(<ChangePasswordPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(screen.queryByLabelText("Current password")).toBeNull();
  });

  it("bounces when the security probe 401s (expired restricted cookie)", async () => {
    securityStatus = 401;
    securityState = null;
    render(<ChangePasswordPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
  });

  it("bounces a restricted session without a local credential to /login", async () => {
    securityState = { ...restrictedState(), localCredentialEnabled: false };
    render(<ChangePasswordPage />);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
  });
});

describe("ChangePasswordPage submit", () => {
  it("posts {currentPassword,newPassword} and routes to re-login on success", async () => {
    render(<ChangePasswordPage />);
    await screen.findByText("Password change required");
    await fillForm("old-secret-1", "new-secret-2");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login?passwordChanged=1"));
    const post = requests.find((r) => r.url === "/api/users/me/password");
    expect(post?.method).toBe("POST");
    expect(post?.body).toEqual({ currentPassword: "old-secret-1", newPassword: "new-secret-2" });
  });

  it("routes back to /login when the restricted session expires mid-form (401)", async () => {
    mutation = { status: 401, body: { success: false, error: { message: "Unauthorized" } } };
    render(<ChangePasswordPage />);
    await screen.findByText("Password change required");
    await fillForm("old-secret-1", "new-secret-2");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login"));
    expect(replace).not.toHaveBeenCalledWith("/login?passwordChanged=1");
  });

  it("shows a localized alert when the current password is wrong", async () => {
    mutation = { status: 400, body: { success: false, error: { message: "Current password is incorrect" } } };
    render(<ChangePasswordPage />);
    await screen.findByText("Password change required");
    await fillForm("wrong", "new-secret-2");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Current password is incorrect.");
    expect(replace).not.toHaveBeenCalled();
  });

  it("localizes the page copy in zh", async () => {
    localeMessages = zhMessages as Record<string, unknown>;
    render(<ChangePasswordPage />);
    expect(await screen.findByText("需要修改密码")).toBeTruthy();
    expect(screen.getByLabelText("当前密码")).toBeTruthy();
    expect(screen.getByRole("button", { name: "修改密码" })).toBeTruthy();
  });
});

describe("light/dark theme coverage (AC-5)", () => {
  // jsdom cannot paint pixels, so coverage = semantic-token markup
  // assertions (no fixed palette, no dark: overrides) + full functional
  // completion under both themes. Same pattern as group-access-dialogs.
  // jsdom không vẽ pixel, nên phạm vi phủ = kiểm tra markup token ngữ
  // nghĩa (không palette cố định, không dark:) + hoàn thành luồng ở cả 2 theme.
  it.each(["light", "dark"])("renders theme-semantic markup and completes rotation in the %s theme", async (theme) => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    const { container } = render(<ChangePasswordPage />);
    expect(await screen.findByText("Password change required")).toBeTruthy();
    const markup = container.innerHTML;
    expect(markup).toMatch(/bg-background/);
    expect(markup).toMatch(/text-muted-foreground/);
    expect(markup).toMatch(/bg-primary\/10/);
    expect(markup).not.toMatch(FIXED_PALETTE_CLASS);
    // Task-owned element: the Card wrapper carries no `dark:` override
    // (shared shadcn base classes may legitimately carry dark: variants).
    // Phần tử của task: khung Card không có ghi đè `dark:` (class nền
    // shadcn chung có thể hợp lệ mang biến thể dark:).
    const card = container.querySelector('[data-slot="card"]');
    expect(card).toBeTruthy();
    expect((card as HTMLElement).className).not.toMatch(DARK_OVERRIDE_CLASS);
    // Functional completion holds under the dark palette too.
    await fillForm("old-secret-1", "new-secret-2");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/login?passwordChanged=1"));
    expect(container.innerHTML).not.toMatch(FIXED_PALETTE_CLASS);
  });
});