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
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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

describe("mapPasswordChangeErrorKey", () => {
  it("maps HTTP outcomes to localized keys", () => {
    expect(mapPasswordChangeErrorKey(401, undefined)).toBe("sessionExpired");
    expect(mapPasswordChangeErrorKey(409, "No Chorus password is set for this account")).toBe("noLocalCredential");
    expect(mapPasswordChangeErrorKey(400, "Current password is incorrect")).toBe("currentPasswordIncorrect");
    expect(mapPasswordChangeErrorKey(400, "Password must be at least 8 characters")).toBe("passwordPolicy");
    expect(mapPasswordChangeErrorKey(500, "boom")).toBe("unknownError");
  });
});