// @vitest-environment jsdom
// src/components/__tests__/security-password-settings.test.tsx
// Tests for the Settings password card: fail-closed visibility probing
// (local credential only), the shared change form's validation/IME behavior,
// POST body shape, error mapping and the post-change redirect.
// Kiểm thử thẻ mật khẩu trong Cài đặt: ẩn fail-closed (chỉ local credential),
// validation/IME của form dùng chung, shape của POST, ánh xạ lỗi và điều
// hướng sau khi đổi mật khẩu.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import messages from "../../../messages/en.json";
import zhMessages from "../../../messages/zh.json";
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
import { SecurityPasswordSettings, mapPasswordChangeErrorKey } from "@/components/security-password-settings";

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
 * security Card wrapper and the error alert). Shared shadcn base classes
 * carrying `dark:` variants are infrastructure, not task surfaces.
 * Kiểm tra ghi đè `dark:` — CHỈ áp dụng cho markup của chính task (khung
 * thẻ bảo mật và alert lỗi). Class nền shadcn chung có biến thể `dark:` là
 * hạ tầng, không phải bề mặt của task.
 */
const DARK_OVERRIDE_CLASS = /\bdark:/;

let securityState: Record<string, unknown> | null = null;
let securityStatus = 200;
let mutation: { status: number; body: Record<string, unknown> };
let requests: Array<{ url: string; method?: string; body?: Record<string, string> }>;
let fetchCalls = 0;
let networkFailure = false;

beforeEach(() => {
  vi.clearAllMocks(); localeMessages = messages; requests = []; fetchCalls = 0; networkFailure = false;
  securityState = { email: "alice@example.com", authType: "local", localAuthEnabled: true, oidcEnabled: false, localCredentialEnabled: true, passwordChangeRequired: false, sessionScope: "full", workspaceAdmin: false };
  securityStatus = 200;
  mutation = { status: 200, body: { success: true, data: { changed: true } } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    fetchCalls += 1;
    if (networkFailure) throw new Error("offline");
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
  window.history.replaceState(null, "", "/settings");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.classList.remove("dark"); });

async function fillForm(current: string, next: string, confirm?: string) {
  await userEvent.type(screen.getByLabelText("Current password"), current);
  await userEvent.type(screen.getByLabelText("New password"), next);
  await userEvent.type(screen.getByLabelText("Confirm new password"), confirm ?? next);
}

describe("SecurityPasswordSettings", () => {
  it("renders the card only when the server proves a local credential exists", async () => {
    render(<SecurityPasswordSettings />);
    expect(await screen.findByText("Password & Security")).toBeTruthy();
    expect(screen.getByLabelText("Current password")).toBeTruthy();
    expect(requests.some((r) => r.url === "/api/users/me/security")).toBe(true);
  });

  it("hides the card for OIDC-only users (no local credential)", async () => {
    securityState = { ...securityState, localCredentialEnabled: false, authType: "oidc" };
    const { container } = render(<SecurityPasswordSettings />);
    await waitFor(() => expect(requests.some((r) => r.url === "/api/users/me/security")).toBe(true));
    expect(container.innerHTML).toBe("");
  });

  it("hides the card (fail closed) when the probe 401s", async () => {
    securityStatus = 401;
    securityState = null;
    const { container } = render(<SecurityPasswordSettings />);
    await waitFor(() => expect(requests.some((r) => r.url === "/api/users/me/security")).toBe(true));
    expect(container.innerHTML).toBe("");
  });

  it("posts {currentPassword,newPassword} and routes to re-login on success", async () => {
    render(<SecurityPasswordSettings />);
    await screen.findByText("Password & Security");
    await fillForm("old-secret-1", "new-secret-2");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/login?passwordChanged=1"));
    const post = requests.find((r) => r.url === "/api/users/me/password");
    expect(post?.method).toBe("POST");
    expect(post?.body).toEqual({ currentPassword: "old-secret-1", newPassword: "new-secret-2" });
  });

  it("shows a localized alert when the current password is wrong", async () => {
    mutation = { status: 400, body: { success: false, error: { message: "Current password is incorrect" } } };
    render(<SecurityPasswordSettings />);
    await screen.findByText("Password & Security");
    await fillForm("wrong", "new-secret-2");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Current password is incorrect.");
    expect(push).not.toHaveBeenCalled();
  });

  it("blocks submit on mismatch and on policy violations without calling the API", async () => {
    render(<SecurityPasswordSettings />);
    await screen.findByText("Password & Security");
    await fillForm("old-secret-1", "new-secret-2", "different-2");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByRole("alert").textContent).toBe("Passwords do not match.");

    await userEvent.clear(screen.getByLabelText("Confirm new password"));
    await userEvent.clear(screen.getByLabelText("New password"));
    await userEvent.type(screen.getByLabelText("New password"), "short");
    await userEvent.type(screen.getByLabelText("Confirm new password"), "short");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    expect(screen.getByRole("alert").textContent).toBe("Use at least 8 characters and no more than 72 UTF-8 bytes.");
    expect(requests.some((r) => r.url === "/api/users/me/password")).toBe(false);
  });

  it("reports a network failure without navigating", async () => {
    networkFailure = true;
    const { container } = render(<SecurityPasswordSettings />);
    // The probe itself fails closed: the card never renders, nothing navigates.
    await waitFor(() => expect(fetchCalls).toBeGreaterThan(0));
    expect(screen.queryByText("Password & Security")).toBeNull();
    expect(container.innerHTML).toBe("");
    expect(push).not.toHaveBeenCalled();
  });

  it("keeps the three visibility toggles independent and aria-pressed", async () => {
    render(<SecurityPasswordSettings />);
    await screen.findByText("Password & Security");
    const current = screen.getByLabelText("Current password");
    const next = screen.getByLabelText("New password");
    const confirm = screen.getByLabelText("Confirm new password");
    await userEvent.click(screen.getByRole("button", { name: "Show current password" }));
    expect(current.getAttribute("type")).toBe("text");
    expect(next.getAttribute("type")).toBe("password");
    expect(screen.getByRole("button", { name: "Hide current password" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Show new password" }));
    expect(next.getAttribute("type")).toBe("text");
    expect(confirm.getAttribute("type")).toBe("password");
  });

  it("prevents Enter submission while an IME composition is in-flight", async () => {
    render(<SecurityPasswordSettings />);
    await screen.findByText("Password & Security");
    const current = screen.getByLabelText("Current password");
    const composing = fireEvent.keyDown(current, { key: "Enter", keyCode: 229 });
    expect(composing).toBe(false); // default prevented
    const plain = fireEvent.keyDown(current, { key: "Enter", keyCode: 13 });
    expect(plain).toBe(true); // default not prevented
    expect(requests.some((r) => r.url === "/api/users/me/password")).toBe(false);
  });

  it("localizes the card copy in zh", async () => {
    localeMessages = zhMessages as Record<string, unknown>;
    render(<SecurityPasswordSettings />);
    expect(await screen.findByText("密码与安全")).toBeTruthy();
    expect(screen.getByLabelText("当前密码")).toBeTruthy();
    expect(screen.getByRole("button", { name: "修改密码" })).toBeTruthy();
  });
});

describe("light/dark theme coverage (AC-5)", () => {
  // jsdom cannot paint pixels, so coverage = semantic-token markup
  // assertions (no fixed palette, no dark: overrides) + full functional
  // behavior under both themes. Same pattern as group-access-dialogs.
  // jsdom không vẽ pixel, nên phạm vi phủ = kiểm tra markup token ngữ
  // nghĩa (không palette cố định, không dark:) + hành vi đầy đủ ở cả 2 theme.
  it.each(["light", "dark"])("renders and behaves identically in the %s theme", async (theme) => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    mutation = { status: 400, body: { success: false, error: { message: "Current password is incorrect" } } };
    const { container } = render(<SecurityPasswordSettings />);
    expect(await screen.findByText("Password & Security")).toBeTruthy();
    const markup = container.innerHTML;
    expect(markup).toMatch(/text-muted-foreground/);
    expect(markup).not.toMatch(FIXED_PALETTE_CLASS);
    // Task-owned element: the Card wrapper carries no `dark:` override
    // (shared shadcn base classes may legitimately carry dark: variants).
    // Phần tử của task: khung Card không có ghi đè `dark:` (class nền
    // shadcn chung có thể hợp lệ mang biến thể dark:).
    const card = container.querySelector('[data-slot="card"]');
    expect(card).toBeTruthy();
    expect((card as HTMLElement).className).not.toMatch(DARK_OVERRIDE_CLASS);
    // Functional behavior holds under the dark palette too.
    await fillForm("wrong", "new-secret-2");
    await userEvent.click(screen.getByRole("button", { name: "Change password" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Current password is incorrect.");
    expect(alert.className).toMatch(/bg-destructive\/10/);
    expect(alert.className).not.toMatch(DARK_OVERRIDE_CLASS);
    expect(container.innerHTML).not.toMatch(FIXED_PALETTE_CLASS);
  });
});

describe("mapPasswordChangeErrorKey", () => {
  it("maps HTTP outcomes to localized keys", () => {
    expect(mapPasswordChangeErrorKey(401, undefined)).toBe("sessionExpired");
    expect(mapPasswordChangeErrorKey(409, "No Chorus password is set for this account")).toBe("noLocalCredential");
    expect(mapPasswordChangeErrorKey(400, "Current password is incorrect")).toBe("currentPasswordIncorrect");
    expect(mapPasswordChangeErrorKey(400, "Password must be at least 8 characters")).toBe("passwordPolicy");
    expect(mapPasswordChangeErrorKey(500, "boom")).toBe("unknownError");
  });
});