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
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function identifyUser(identifier = "alice") {
  await userEvent.type(await screen.findByLabelText("Username or email"), identifier);
  await userEvent.click(screen.getByRole("button", { name: "Continue" }));
}

describe("login → forced rotation handoff", () => {
  it("routes to /change-password when the server flags passwordChangeRequired", async () => {
    mutation = { success: true, data: { user: { uuid: "u1" } }, passwordChangeRequired: true };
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