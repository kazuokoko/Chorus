// @vitest-environment jsdom
// src/app/login/__tests__/forced-password-redirect.test.tsx
// Tests for the login page's forced-rotation handoff and the post-change
// banner: when the login route reports passwordChangeRequired the user must
// be sent to the non-dismissable /change-password page (never into the app),
// and landing back on /login?passwordChanged=1 shows the localized
// "sign in with your new password" banner. (Kept separate from
// local-login.test.tsx so existing cases stay untouched.)
// Kiểm thử handoff ép đổi mật khẩu của trang login và banner sau khi đổi
// mật khẩu: khi route login báo passwordChangeRequired, người dùng phải được
// đưa tới trang /change-password không thể bỏ qua (không vào app), và khi
// quay lại /login?passwordChanged=1 hiện banner localize "đăng nhập lại bằng
// mật khẩu mới". (Tách riêng khỏi local-login.test.tsx để các case cũ không
// bị ảnh hưởng.)

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import messages from "../../../../messages/en.json";
import zhMessages from "../../../../messages/zh.json";
let localeMessages: Record<string, unknown> = messages;

const { push, replace, signinRedirect } = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), signinRedirect: vi.fn() }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ push, replace }) }));
vi.mock("@/lib/auth-client", () => ({ authFetch: (...args: Parameters<typeof fetch>) => fetch(...args), resyncRefreshTokenFromStore: vi.fn() }));
vi.mock("@/lib/oidc", () => ({ storeOidcConfig: vi.fn(), createUserManager: () => ({ signinRedirect }) }));
vi.mock("next-intl", () => ({ useTranslations: (namespace?: string) => (key: string, values?: Record<string, unknown>) => {
  let value: unknown = localeMessages;
  for (const part of (namespace ? `${namespace}.${key}` : key).split(".")) value = (value as Record<string, unknown>)[part];
  let text = String(value);
  for (const [k, v] of Object.entries(values ?? {})) text = text.replaceAll(`{${k}}`, String(v));
  return text;
} }));
import LoginPage from "@/app/login/page";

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
 * post-change banner). Shared shadcn base classes carrying `dark:` variants
 * are infrastructure, not task surfaces.
 * Kiểm tra ghi đè `dark:` — CHỈ áp dụng cho markup của chính task (banner
 * sau khi đổi mật khẩu). Class nền shadcn chung có biến thể `dark:` là hạ
 * tầng, không phải bề mặt của task.
 */
const DARK_OVERRIDE_CLASS = /\bdark:/;

let identify: unknown;
let mutation: Record<string, unknown>;
let requests: Array<{ url: string; body?: Record<string, string> }>;

beforeEach(() => {
  vi.clearAllMocks(); localeMessages = messages; requests = [];
  mutation = { success: true };
  identify = { type: "local", company: { uuid: "local-1", name: "Local One" } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    requests.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const data = url === "/api/auth/check-default" ? { success: true, data: { enabled: false } }
      : url === "/api/auth/identify" ? { success: true, data: identify }
      : url === "/api/auth/local/login" || url === "/api/auth/local/accept" ? mutation
      : url === "/api/agents" ? { success: true, data: [ {} ] }
      : { success: false };
    return { ok: data.success, status: 200, json: async () => data };
  }));
  vi.stubGlobal("localStorage", { getItem: () => "true" });
  window.history.replaceState(null, "", "/login");
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.documentElement.classList.remove("dark"); });

async function identifyUser(identifier = "alice") {
  await userEvent.type(await screen.findByLabelText("Username or email"), identifier);
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
}

describe("login → forced rotation handoff", () => {
  it("routes to /change-password when the server flags passwordChangeRequired", async () => {
    // Mirrors the real envelope: success() nests the payload under `data`
    // (json.data.passwordChangeRequired), exactly like the backend route.
    mutation = { success: true, data: { user: { uuid: "u1" }, passwordChangeRequired: true } };
    render(<LoginPage />);
    await identifyUser();
    await userEvent.type(screen.getByLabelText("Password"), "longpassword123");
    await userEvent.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/change-password"));
    // Never sent into the app while rotation is pending.
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalledWith("/projects");
    expect(requests.find((r) => r.url === "/api/auth/local/login")?.body).toEqual({ companyUuid: "local-1", identifier: "alice", password: "longpassword123" });
  });

  it("ignores a passwordChangeRequired flag placed only at the top level (regression: envelope must be nested)", async () => {
    // Guards against re-introducing B1: the login handler must only honor the
    // flag inside the success() envelope (data.data), never a top-level field.
    // Chống tái phạm B1: login handler chỉ được tin cờ nằm trong envelope
    // success() (data.data), không dùng trường ở top level.
    mutation = { success: true, data: { user: { uuid: "u1" } }, passwordChangeRequired: true };
    render(<LoginPage />);
    await identifyUser();
    await userEvent.type(screen.getByLabelText("Password"), "longpassword123");
    await userEvent.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/projects"));
    expect(replace).not.toHaveBeenCalledWith("/change-password");
  });

  it("still routes normally to /projects when passwordChangeRequired is absent", async () => {
    render(<LoginPage />);
    await identifyUser();
    await userEvent.type(screen.getByLabelText("Password"), "longpassword123");
    await userEvent.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/projects"));
    expect(replace).not.toHaveBeenCalledWith("/change-password");
  });
});

describe("login post-change banner", () => {
  it("shows the localized re-login banner for ?passwordChanged=1", async () => {
    window.history.replaceState(null, "", "/login?passwordChanged=1");
    render(<LoginPage />);
    const banner = await screen.findByRole("status");
    expect(banner.textContent).toBe("Password changed. Please sign in with your new password.");
    expect(screen.getByLabelText("Username or email")).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it("localizes the banner in zh", async () => {
    localeMessages = zhMessages as Record<string, unknown>;
    window.history.replaceState(null, "", "/login?passwordChanged=1");
    render(<LoginPage />);
    const banner = await screen.findByRole("status");
    expect(banner.textContent).toBe("密码已修改，请使用新密码登录。");
  });

  it("does not show the banner on a plain /login visit", async () => {
    render(<LoginPage />);
    await identifyUser();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("post-change banner light/dark theme coverage (AC-5)", () => {
  // jsdom cannot paint pixels, so coverage = semantic-token markup
  // assertions (no fixed palette, no dark: overrides) in both themes.
  // jsdom không vẽ pixel, nên phạm vi phủ = kiểm tra markup token ngữ
  // nghĩa (không palette cố định, không dark:) ở cả 2 theme.
  it.each(["light", "dark"])("banner keeps semantic tokens in the %s theme", async (theme) => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    window.history.replaceState(null, "", "/login?passwordChanged=1");
    const { container } = render(<LoginPage />);
    const banner = await screen.findByRole("status");
    expect(banner.className).toMatch(/bg-primary\/10/);
    expect(banner.className).toMatch(/text-foreground/);
    // Task-owned element: no `dark:` override on the banner itself (shared
    // shadcn base classes may legitimately carry dark: variants).
    // Phần tử của task: banner không được có ghi đè `dark:` (class nền
    // shadcn chung có thể hợp lệ mang biến thể dark:).
    expect(banner.className).not.toMatch(DARK_OVERRIDE_CLASS);
    // Whole page: no fixed palette colors anywhere.
    // Toàn trang: không có màu palette cố định ở bất kỳ đâu.
    expect(container.innerHTML).not.toMatch(FIXED_PALETTE_CLASS);
  });
});