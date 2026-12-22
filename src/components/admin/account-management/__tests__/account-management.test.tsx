// @vitest-environment jsdom
/**
 * Component tests for the Superadmin account-management panel.
 * Kiểm thử component cho panel quản lý tài khoản Superadmin.
 *
 * Covers: tab composition, user lifecycle actions, credential-link dialog
 * (origin-composed URL + one-time copy feedback), API key issue/edit/revoke,
 * agents tab, auth-mode switches, and error surfacing. All fetch traffic is
 * routed through a stateful fake that mirrors the admin API envelope, so no
 * real backend or secrets are involved.
 * Bao phủ: composition các tab, hành động vòng đời người dùng, hộp thoại
 * liên kết credentials (URL dựng theo origin + phản hồi sao chép một lần),
 * cấp/sửa/thu hồi API key, tab agent, công tắc chế độ xác thực, và hiển thị lỗi.
 * Mọi lưu lượng fetch đi qua một fake stateful mô phỏng envelope API quản trị,
 * nên không có backend thật hay bí mật nào được dùng.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { translate } = vi.hoisted(() => ({
  translate: (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${JSON.stringify(params)}` : key,
}));

vi.mock("next-intl", () => ({
  useTranslations: () => translate,
  useLocale: () => "en",
}));

import { AccountManagementPanel } from "../account-management";
import type {
  AdminAccountUserDto,
  AdminAgentDto,
  AdminApiKeyDto,
  CompanyAuthModeSnapshot,
} from "../types";

// ---------------------------------------------------------------------------
// Fixtures / constants
// ---------------------------------------------------------------------------

const COMPANY_UUID = "co-1";
const BASE = `/api/admin/companies/${COMPANY_UUID}/accounts`;
const AUTH_MODE_URL = `/api/admin/companies/${COMPANY_UUID}/auth-mode`;
/** 43-char token matching the credential-link validator regex. / Token 43 ký tự khớp regex của trình kiểm tra liên kết credentials. */
const TOKEN = "k".repeat(43);
/** Server-relative link shape the backend returns. / Dạng liên kết tương đối server mà backend trả về. */
const SERVER_LINK_PATH = `/login/local/accept?token=${TOKEN}`;
/** One-time raw API key revealed after issue. / Khóa thô một lần hiển thị sau khi cấp. */
const RAW_KEY = "raw-secret-key-value";
const CREATED_AT = "2026-01-01T00:00:00.000Z";

/** Build a human-user fixture with lifecycle overrides. / Xây fixture người dùng với ghi đè vòng đời. */
function userFixture(overrides: Partial<AdminAccountUserDto>): AdminAccountUserDto {
  return {
    uuid: "u-base",
    companyUuid: COMPANY_UUID,
    username: "base-user",
    email: "base@example.com",
    name: "Base User",
    workspaceAdmin: false,
    status: "active",
    createdAt: CREATED_AT,
    kind: "local",
    authType: "local",
    preprovisioned: false,
    localCredentialEnabled: true,
    passwordSet: true,
    passwordChangeRequired: false,
    ...overrides,
  };
}

/** Build the default user roster covering every lifecycle branch. / Xây danh sách người dùng mặc định phủ mọi nhánh vòng đời. */
function defaultUsers(): AdminAccountUserDto[] {
  return [
    userFixture({
      uuid: "u-invited",
      username: "invited-guy",
      email: "invited@example.com",
      name: "",
      status: "invited",
      passwordChangeRequired: true,
    }),
    userFixture({ uuid: "u-active", username: "alice", email: "alice@example.com", name: "Alice" }),
    userFixture({
      uuid: "u-oidc",
      username: "",
      email: "oidc-guy@example.com",
      name: "OIDC Guy",
      kind: "oidc",
      authType: "oidc",
      localCredentialEnabled: false,
    }),
    userFixture({ uuid: "u-disabled", username: "bob", email: "bob@example.com", name: "Bob", status: "disabled" }),
  ];
}

/** Build an agent fixture. / Xây fixture agent. */
function defaultAgents(): AdminAgentDto[] {
  return [
    {
      uuid: "agent-1",
      name: "Agent One",
      roles: ["developer_agent"],
      permissions: [],
      effectivePermissions: ["agent:read"],
      persona: null,
      ownerUuid: "u-active",
      lastActiveAt: null,
      createdAt: CREATED_AT,
    },
  ];
}

/** Build an API-key summary fixture. / Xây fixture tóm tắt API key. */
function defaultKeys(): AdminApiKeyDto[] {
  return [
    {
      uuid: "key-1",
      prefix: "ck_live",
      name: "prod key",
      agent: { uuid: "agent-1", name: "Agent One", roles: ["developer_agent"] },
      lastUsed: null,
      expiresAt: null,
      createdAt: CREATED_AT,
    },
  ];
}

/** Build an auth-mode snapshot fixture. / Xây fixture snapshot chế độ xác thực. */
function defaultAuthMode(): CompanyAuthModeSnapshot {
  return {
    companyUuid: COMPANY_UUID,
    companyName: "Company One",
    authMode: "hybrid",
    localAuthEnabled: true,
    oidcEnabled: true,
    oidcIssuer: "https://idp.example.com",
    oidcClientId: "client-1",
    emailDomains: [],
    updatedAt: CREATED_AT,
  };
}

// ---------------------------------------------------------------------------
// Stateful fetch router mirroring the admin API envelope
// ---------------------------------------------------------------------------

/** One recorded fetch call. / Một lời gọi fetch đã ghi nhận. */
interface CallRecord {
  method: string;
  url: string;
  body?: unknown;
}

/** Tunable router options for negative-path tests. / Tùy chọn router cho các test đường âm tính. */
interface RouterOptions {
  failUsers?: boolean;
  forceConflict?: boolean;
  credentialLinkUrl?: string;
  /** Force API-key DELETE to fail (revoke-error path). / Ép DELETE API key thất bại (đường lỗi thu hồi). */
  failRevoke?: boolean;
}

/** Wrap a body into a Response-like object with the given status. / Gói body thành đối tượng Response-like với status cho trước. */
function jsonResponse(body: unknown, status = 200): Response {
  return { status, json: async () => body } as unknown as Response;
}

/** Success envelope. / Envelope thành công. */
function ok(data: unknown, meta?: { page: number; pageSize: number; total: number }): Response {
  return jsonResponse(meta ? { success: true, data, meta } : { success: true, data });
}

/** Error envelope matching the server shape. / Envelope lỗi khớp dạng server. */
function envelopeError(status: number, code: string, message: string): Response {
  return jsonResponse({ success: false, error: { code, message } }, status);
}

/** Page metadata helper. / Helper metadata phân trang. */
function pageMeta(items: unknown[]): { page: number; pageSize: number; total: number } {
  return { page: 1, pageSize: 20, total: items.length };
}

/**
 * Create a stateful fetch router for the account-management APIs.
 * Tạo router fetch stateful cho các API quản lý tài khoản.
 * @param options - Negative-path toggles (list failure, force-change conflict, credential link override). / Các bật tắt đường âm tính (lỗi danh sách, xung đột force-change, ghi đè liên kết credentials).
 * @returns Object exposing the fetch implementation, recorded calls and mutable state. / Đối tượng expon Implementation fetch, các lời gọi đã ghi nhận và trạng thái có thể thay đổi.
 */
function makeRouter(options: RouterOptions = {}) {
  const state = {
    users: defaultUsers(),
    agents: defaultAgents(),
    keys: defaultKeys(),
    authMode: defaultAuthMode(),
  };
  const calls: CallRecord[] = [];

  /**
   * Credential-link payload honoring the per-test URL override.
   * Mirrors backend semantics: a `first-credential` issuance returns purpose
   * `invite` (the link is the standard local-credential accept link).
   * Payload liên kết credentials tôn trọng ghi đè URL theo test.
   * Khớp ngữ nghĩa backend: cấp `first-credential` trả purpose `invite`
   * (liên kết chính là liên kết chấp nhận credential local tiêu chuẩn).
   */
  const credentialLinkPayload = (purpose: "invite" | "reset" | "first-credential") => ({
    url: options.credentialLinkUrl ?? SERVER_LINK_PATH,
    expiresAt: CREATED_AT,
    purpose: purpose === "first-credential" ? "invite" : purpose,
  });

  /** Route one fetch call against mutable fixture state. / Định tuyến một lời gọi fetch theo trạng thái fixture có thể thay đổi. */
  const fetchMock = async (input: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    const body = init?.body != null ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(input), body });
    const path = String(input).split("?")[0];

    // Auth mode lives outside the /accounts base. / Chế độ xác thực nằm ngoài cơ sở /accounts.
    if (path === AUTH_MODE_URL) {
      if (method === "GET") return ok(state.authMode);
      if (method === "PATCH") {
        Object.assign(state.authMode, body);
        return ok(state.authMode);
      }
      return envelopeError(405, "METHOD_NOT_ALLOWED", `unhandled ${method} ${path}`);
    }

    if (path === `${BASE}/users`) {
      if (method === "GET") {
        if (options.failUsers) return envelopeError(500, "INTERNAL", "boom-list");
        return ok(state.users, pageMeta(state.users));
      }
      if (method === "POST") {
        const created = userFixture({
          uuid: `u-new-${state.users.length + 1}`,
          username: typeof body?.username === "string" ? body.username : "",
          email: body?.email ?? "",
          name: body?.name ?? "",
          workspaceAdmin: body?.workspaceAdmin ?? false,
          status: "invited",
          kind: "local",
          authType: body?.authType ?? "local",
          localCredentialEnabled: true,
          passwordChangeRequired: true,
        });
        state.users.push(created);
        return ok({ user: created, credentialLink: credentialLinkPayload("invite") });
      }
    }

    if (path.startsWith(`${BASE}/users/`)) {
      const rest = path.slice(`${BASE}/users/`.length);
      if (rest.endsWith("/credentials") && method === "POST") {
        const uuid = rest.slice(0, -"/credentials".length);
        const user = state.users.find((u) => u.uuid === uuid);
        if (!user) return envelopeError(404, "NOT_FOUND", "user not found");
        return ok({ user, credentialLink: credentialLinkPayload((body?.purpose ?? "invite") as "invite" | "reset" | "first-credential") });
      }
      if (rest.endsWith("/force-password-change") && method === "POST") {
        if (options.forceConflict) return envelopeError(409, "CONFLICT", "Force change conflict");
        return ok(null);
      }
      const uuid = rest;
      const user = state.users.find((u) => u.uuid === uuid);
      if (!user) return envelopeError(404, "NOT_FOUND", "user not found");
      if (method === "PATCH") {
        Object.assign(user, body);
        return ok(user);
      }
      if (method === "DELETE") {
        state.users = state.users.filter((u) => u.uuid !== uuid);
        return ok(null);
      }
    }

    if (path === `${BASE}/agents`) {
      if (method === "GET") return ok(state.agents, pageMeta(state.agents));
      if (method === "POST") {
        const created: AdminAgentDto = {
          uuid: "agent-new",
          name: body?.name ?? "",
          roles: body?.roles ?? [],
          permissions: body?.permissions ?? [],
          effectivePermissions: [],
          persona: body?.persona ?? null,
          ownerUuid: body?.ownerUuid ?? null,
          lastActiveAt: null,
          createdAt: CREATED_AT,
        };
        state.agents.push(created);
        return ok(created);
      }
    }

    if (path.startsWith(`${BASE}/agents/`)) {
      const uuid = path.slice(`${BASE}/agents/`.length);
      const agent = state.agents.find((a) => a.uuid === uuid);
      if (!agent) return envelopeError(404, "NOT_FOUND", "agent not found");
      if (method === "GET") return ok({ ...agent, systemPrompt: "Be helpful.", apiKeys: [] });
      if (method === "PATCH") {
        Object.assign(agent, body);
        return ok(agent);
      }
      if (method === "DELETE") {
        state.agents = state.agents.filter((a) => a.uuid !== uuid);
        return ok(null);
      }
    }

    if (path === `${BASE}/api-keys`) {
      if (method === "GET") return ok(state.keys, pageMeta(state.keys));
      if (method === "POST") {
        const issued = {
          uuid: `key-new-${state.keys.length + 1}`,
          prefix: "ck_new",
          name: body?.name ?? null,
          agent: { uuid: body?.agentUuid ?? "agent-1", name: "Agent One", roles: ["developer_agent"] },
          lastUsed: null,
          expiresAt: body?.expiresAt ?? null,
          createdAt: CREATED_AT,
        };
        state.keys.push(issued);
        return ok({ ...issued, key: RAW_KEY });
      }
    }

    if (path.startsWith(`${BASE}/api-keys/`)) {
      const uuid = path.slice(`${BASE}/api-keys/`.length);
      const key = state.keys.find((k) => k.uuid === uuid);
      if (!key) return envelopeError(404, "NOT_FOUND", "key not found");
      if (method === "PATCH") {
        Object.assign(key, body);
        return ok(key);
      }
      if (method === "DELETE") {
        if (options.failRevoke) return envelopeError(500, "INTERNAL", "revoke-failed");
        state.keys = state.keys.filter((k) => k.uuid !== uuid);
        return ok(null);
      }
    }

    return envelopeError(404, "NOT_FOUND", `unhandled ${method} ${path}`);
  };

  return { fetch: fetchMock, calls, state };
}

// ---------------------------------------------------------------------------
// Test harness
// ---------------------------------------------------------------------------

let router: ReturnType<typeof makeRouter>;
let calls: CallRecord[];
let user: ReturnType<typeof userEvent.setup>;
let writeText: ReturnType<typeof vi.fn>;

/** Expected composed credential URL using the browser origin (never the server origin). / URL liên kết credentials mong đợi dùng origin trình duyệt (không dùng origin server). */
function composedUrl(): string {
  return `${window.location.origin}${SERVER_LINK_PATH}`;
}

/** Find a table row containing the given text. / Tìm hàng bảng chứa văn bản cho trước. */
function rowFor(text: string): HTMLElement {
  const row = screen.getAllByRole("row").find((r) => r.textContent?.includes(text));
  if (!row) throw new Error(`row not found for ${text}`);
  return row;
}

/** Locate a recorded call by method + substring. / Tìm lời gọi đã ghi nhận theo method + chuỗi con. */
function findCall(method: string, urlSubstring: string): CallRecord | undefined {
  return calls.find((c) => c.method === method && c.url.includes(urlSubstring));
}

beforeEach(() => {
  // Defensive jsdom polyfills used by Radix primitives. / Polyfill jsdom phòng thủ cho các primitive Radix.
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = function scrollIntoView() {};
  }
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  router = makeRouter();
  calls = router.calls;
  vi.stubGlobal("fetch", router.fetch);
  user = userEvent.setup();
  // userEvent.setup() installs its own clipboard patch; install our mock AFTER
  // setup so the component actually calls our controllable writeText.
  // userEvent.setup() cài patch clipboard riêng; cài mock của TA sau setup
  // để component thực sự gọi writeText do ta điều khiển.
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AccountManagementPanel", () => {
  /** Panel dựng đủ auth-mode card + 3 tab, dữ liệu fixture hiển thị. / Panel dựng đủ thẻ auth-mode + 3 tab, dữ liệu fixture hiển thị. */
  it("renders the panel, auth-mode card and the three tabs", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    expect(screen.getByTestId("account-management-panel")).toBeTruthy();
    expect(screen.getByTestId("tab-users")).toBeTruthy();
    expect(screen.getByTestId("tab-agents")).toBeTruthy();
    expect(screen.getByTestId("tab-api-keys")).toBeTruthy();
    await waitFor(() => expect(document.getElementById("auth-local-switch")).toBeTruthy());
    expect((document.getElementById("auth-oidc-issuer") as HTMLInputElement).value).toBe("https://idp.example.com");
    await waitFor(() => expect(screen.getByText("invited-guy")).toBeTruthy());
    // B7: issuer placeholder comes from i18n, not a hardcoded URL.
    // B7: placeholder issuer lấy từ i18n, không phải URL hardcode.
    expect((document.getElementById("auth-oidc-issuer") as HTMLInputElement).placeholder).toBe(
      "authMode.issuerPlaceholder",
    );
  });

  /** Mỗi hàng người dùng chỉ hiện các hành động hợp lệ theo vòng đời. / Mỗi hàng người dùng chỉ hiện các hành động hợp lệ theo vòng đời. */
  it("shows lifecycle-aware actions per user row", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("invited-guy")).toBeTruthy());

    const invitedRow = rowFor("invited-guy");
    expect(within(invitedRow).getByText("users.actions.invite")).toBeTruthy();
    expect(within(invitedRow).queryByText("users.actions.resetPassword")).toBeNull();

    const activeRow = rowFor("alice");
    expect(within(activeRow).getByText("users.actions.resetPassword")).toBeTruthy();
    expect(within(activeRow).getByText("users.actions.forcePasswordChange")).toBeTruthy();
    expect(within(activeRow).queryByText("users.actions.invite")).toBeNull();

    const oidcRow = rowFor("oidc-guy@example.com");
    expect(within(oidcRow).queryByText("users.actions.invite")).toBeNull();
    expect(within(oidcRow).queryByText("users.actions.resetPassword")).toBeNull();
    expect(within(oidcRow).queryByText("users.actions.forcePasswordChange")).toBeNull();

    const disabledRow = rowFor("bob");
    expect(within(disabledRow).getByText("users.actions.enable")).toBeTruthy();
    expect(within(disabledRow).queryByText("users.actions.disable")).toBeNull();
  });

  /** Tạo user local: POST đúng body, hộp thoại liên kết dựng URL theo origin, copy thành công. / Tạo user local: POST đúng body, hộp thoại liên kết dựng URL theo origin, copy thành công. */
  it("creates a local user and copies the origin-composed credential link", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("invited-guy")).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "users.create" }));
    await user.type(screen.getByLabelText("users.usernameLabel"), "newbie");
    await user.type(screen.getByLabelText("users.emailLabel"), "newbie@example.com");
    await user.type(screen.getByLabelText("users.nameLabel"), "New User");
    await user.click(screen.getByRole("button", { name: "common.create" }));

    await waitFor(() => expect(findCall("POST", `${BASE}/users`)).toBeTruthy());
    expect(findCall("POST", `${BASE}/users`)!.body).toMatchObject({
      authType: "local",
      username: "newbie",
      email: "newbie@example.com",
      name: "New User",
      workspaceAdmin: false,
    });

    const input = (await screen.findByLabelText("credentialLink.inputLabel")) as HTMLInputElement;
    expect(input.value).toBe(composedUrl());

    await user.click(screen.getByRole("button", { name: "credentialLink.copy" }));
    await waitFor(() => expect(screen.getByText("credentialLink.copySuccess")).toBeTruthy());
    expect(writeText).toHaveBeenCalledWith(composedUrl());
  });

  /** Liên kết server sai dạng: hiển thị invalidLink, copy báo lỗi mà không chạm clipboard. / Liên kết server sai dạng: hiển thị invalidLink, copy báo lỗi mà không chạm clipboard. */
  it("flags an invalid server credential link and fails copy without clipboard", async () => {
    router = makeRouter({ credentialLinkUrl: "/wrong/path?token=tooshort" });
    calls = router.calls;
    vi.stubGlobal("fetch", router.fetch);

    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("invited-guy")).toBeTruthy());

    await user.click(within(rowFor("invited-guy")).getByText("users.actions.invite"));
    // Invalid link: no input/copy button rendered, only the invalidLink notice.
    // Liên kết sai dạng: không render input/nút copy, chỉ hiện thông báo invalidLink.
    await waitFor(() => expect(screen.getByText("credentialLink.invalidLink")).toBeTruthy());
    expect(screen.queryByLabelText("credentialLink.inputLabel")).toBeNull();
    expect(screen.queryByRole("button", { name: "credentialLink.copy" })).toBeNull();
    expect(writeText).not.toHaveBeenCalled();
  });

  /** Copy thất bại khi clipboard từ chối: hiển thị phản hồi lỗi. / Copy thất bại khi clipboard từ chối: hiển thị phản hồi lỗi. */
  it("shows copy failure feedback when the clipboard rejects", async () => {
    writeText.mockRejectedValue(new Error("clipboard denied"));
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("invited-guy")).toBeTruthy());

    await user.click(within(rowFor("invited-guy")).getByText("users.actions.invite"));
    await screen.findByLabelText("credentialLink.inputLabel");
    await user.click(screen.getByRole("button", { name: "credentialLink.copy" }));
    await waitFor(() => expect(screen.getByText("credentialLink.copyFailed")).toBeTruthy());
  });

  /** Cấp lại liên kết invite: POST credentials với purpose invite. / Cấp lại liên kết invite: POST credentials với purpose invite. */
  it("issues an invite credential link for an invited user", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("invited-guy")).toBeTruthy());

    await user.click(within(rowFor("invited-guy")).getByText("users.actions.invite"));
    await waitFor(() => expect(findCall("POST", "/credentials")).toBeTruthy());
    expect(findCall("POST", "/credentials")!.body).toMatchObject({ purpose: "invite" });

    const input = (await screen.findByLabelText("credentialLink.inputLabel")) as HTMLInputElement;
    expect(input.value).toBe(composedUrl());
  });

  /** Force-password-change thành công: POST được ghi nhận. / Force-password-change thành công: POST được ghi nhận. */
  it("records a force-password-change POST", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("alice")).toBeTruthy());

    await user.click(within(rowFor("alice")).getByText("users.actions.forcePasswordChange"));
    await waitFor(() => expect(findCall("POST", "/force-password-change")).toBeTruthy());
    expect(findCall("POST", "/force-password-change")!.url).toContain("/users/u-active/force-password-change");
  });

  /** Force-password-change trả 409: hiển thị lỗi trên hàng. / Force-password-change trả 409: hiển thị lỗi trên hàng. */
  it("surfaces a 409 conflict as a row error for force-password-change", async () => {
    router = makeRouter({ forceConflict: true });
    calls = router.calls;
    vi.stubGlobal("fetch", router.fetch);

    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("alice")).toBeTruthy());

    await user.click(within(rowFor("alice")).getByText("users.actions.forcePasswordChange"));
    await waitFor(() => expect(screen.getByText("Force change conflict")).toBeTruthy());
  });

  /** Xác nhận xoá gọi tên tài khoản; xác nhận trong alertdialog thì DELETE và hàng biến mất. / Xác nhận xoá gọi tên tài khoản; xác nhận trong alertdialog thì DELETE và hàng biến mất. */
  it("removes a user after an alertdialog confirmation that names the account", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("alice")).toBeTruthy());

    await user.click(within(rowFor("alice")).getByText("users.actions.remove"));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/users\.removeDescription/).textContent).toContain("Alice");

    await user.click(within(dialog).getByRole("button", { name: "users.actions.remove" }));
    await waitFor(() => expect(findCall("DELETE", "/users/u-active")).toBeTruthy());
    await waitFor(() => expect(screen.queryByText("alice@example.com")).toBeNull());
  });

  /** Tab API keys: cấp khóa POST đúng body, reveal hiển thị raw key một lần, copy success rồi failure. / Tab API keys: cấp khóa POST đúng body, reveal hiển thị raw key một lần, copy success rồi failure. */
  it("issues an API key, reveals it once and gives copy success/failure feedback", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await user.click(screen.getByTestId("tab-api-keys"));

    const issueButton = await screen.findByTestId("issue-key-button");
    await waitFor(() => expect((issueButton as HTMLButtonElement).disabled).toBe(false));
    await user.click(issueButton);

    await user.type(screen.getByLabelText("apiKeys.nameLabel"), "prod key 2");
    await user.click(screen.getByTestId("issue-submit"));

    await waitFor(() => expect(findCall("POST", `${BASE}/api-keys`)).toBeTruthy());
    expect(findCall("POST", `${BASE}/api-keys`)!.body).toMatchObject({
      agentUuid: "agent-1",
      name: "prod key 2",
      expiresAt: null,
    });

    const revealInput = (await screen.findByTestId("issued-key-input")) as HTMLInputElement;
    expect(revealInput.value).toBe(RAW_KEY);

    await user.click(screen.getByTestId("copy-key-button"));
    await waitFor(() => expect(screen.getByText("apiKeys.copySuccess")).toBeTruthy());

    writeText.mockRejectedValueOnce(new Error("denied"));
    await user.click(screen.getByTestId("copy-key-button"));
    await waitFor(() => expect(screen.getByText("apiKeys.copyFailed")).toBeTruthy());
  });

  /** Sửa API key: PATCH tên mới. / Sửa API key: PATCH tên mới. */
  it("edits an API key name via PATCH", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await user.click(screen.getByTestId("tab-api-keys"));
    await waitFor(() => expect(screen.getByText("prod key")).toBeTruthy());

    await user.click(screen.getByTestId("edit-key-key-1"));
    const nameInput = (await screen.findByLabelText("apiKeys.nameLabel")) as HTMLInputElement;
    await user.clear(nameInput);
    await user.type(nameInput, "renamed key");
    await user.click(screen.getByTestId("edit-submit"));

    await waitFor(() => expect(findCall("PATCH", "/api-keys/key-1")).toBeTruthy());
    expect(findCall("PATCH", "/api-keys/key-1")!.body).toMatchObject({ name: "renamed key" });
  });

  /** Thu hồi API key: alertdialog gọi tên key + agent; xác nhận thì DELETE và hàng biến mất. / Thu hồi API key: alertdialog gọi tên key + agent; xác nhận thì DELETE và hàng biến mất. */
  it("revokes an API key after confirmation naming the key and agent", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await user.click(screen.getByTestId("tab-api-keys"));
    await waitFor(() => expect(screen.getByText("prod key")).toBeTruthy());

    await user.click(screen.getByTestId("revoke-key-key-1"));
    const dialog = await screen.findByRole("alertdialog");
    const description = within(dialog).getByText(/apiKeys\.revokeDescription/).textContent ?? "";
    expect(description).toContain("prod key");
    expect(description).toContain("Agent One");

    await user.click(within(dialog).getByRole("button", { name: "apiKeys.actions.revoke" }));
    await waitFor(() => expect(findCall("DELETE", "/api-keys/key-1")).toBeTruthy());
    await waitFor(() => expect(screen.queryByText("prod key")).toBeNull());
  });

  /** Tab agents render danh sách và đã tải owners (mọi user active, không lọc kind). / Tab agents render danh sách và đã tải owners (mọi user active, không lọc kind). */
  it("renders the agents tab and loads all active owners without a kind filter", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await user.click(screen.getByTestId("tab-agents"));

    await waitFor(() => expect(screen.getByText("Agent One")).toBeTruthy());
    // B3: owner picker must NOT filter kind=local (backend requireActiveOwner has no kind filter).
    // B3: owner picker không được lọc kind=local (backend requireActiveOwner không lọc kind).
    // The users tab also fetches /users; match the owners call by its status filter.
    // Tab users cũng gọi /users; khớp lời gọi owners theo bộ lọc status của nó.
    const ownersCall = calls.find(
      (c) => c.method === "GET" && c.url.includes("/users?") && c.url.includes("status=active"),
    )!;
    expect(ownersCall.url).toContain("status=active");
    expect(ownersCall.url).not.toContain("kind=local");
  });

  /** Bật/tắt chế độ xác thực local: PATCH auth-mode và hiển thị trạng thái đã lưu. / Bật/tắt chế độ xác thực local: PATCH auth-mode và hiển thị trạng thái đã lưu. */
  it("PATCHes auth mode when toggling the local auth switch", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    const switchEl = await waitFor(() => {
      const el = document.getElementById("auth-local-switch");
      if (!el) throw new Error("switch not mounted yet");
      return el;
    });

    await user.click(switchEl);
    await waitFor(() => expect(findCall("PATCH", AUTH_MODE_URL)).toBeTruthy());
    expect(findCall("PATCH", AUTH_MODE_URL)!.body).toMatchObject({ localAuthEnabled: false });
    await waitFor(() => expect(screen.getByText("authMode.saved")).toBeTruthy());
  });

  /**
   * B1: email domains chỉnh sửa ngay trong thẻ auth-mode ở MỌI chế độ xác thực;
   * PATCH auth-mode gửi emailDomains và hiển thị trạng thái đã lưu.
   * B1: email domains are editable in the auth-mode card in EVERY auth mode;
   * the PATCH auth-mode call sends emailDomains and shows the saved state.
   */
  it("edits email domains from the auth-mode card in every mode (B1)", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    const domainsInput = (await waitFor(() => {
      const el = document.getElementById("auth-email-domains");
      if (!el) throw new Error("domains input not mounted yet");
      return el;
    })) as HTMLInputElement;

    await user.type(domainsInput, "partner.example.com");
    await user.click(screen.getByRole("button", { name: "authMode.saveDomains" }));

    await waitFor(() => expect(findCall("PATCH", AUTH_MODE_URL)).toBeTruthy());
    expect(findCall("PATCH", AUTH_MODE_URL)!.body).toMatchObject({
      emailDomains: ["partner.example.com"],
    });
    await waitFor(() => expect(screen.getByText("authMode.saved")).toBeTruthy());
  });

  /** Lỗi tải danh sách người dùng: hiển thị thông báo lỗi server trong role=alert. / Lỗi tải danh sách người dùng: hiển thị thông báo lỗi server trong role=alert. */
  it("surfaces a users list error via role=alert", async () => {
    router = makeRouter({ failUsers: true });
    calls = router.calls;
    vi.stubGlobal("fetch", router.fetch);

    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("boom-list")).toBeTruthy());
  });

  // -----------------------------------------------------------------------
  // Round-1 review regressions (B1a/B1b/B4/B5/B6)
  // -----------------------------------------------------------------------

  /** B1a: tài khoản mixed (kind=oidc + localCredentialEnabled) vẫn có action credential. / B1a: mixed account (kind=oidc + localCredentialEnabled) still gets credential actions. */
  it("shows credential actions for a mixed OIDC account with local credential enabled (B1a)", async () => {
    router.state.users.push(
      userFixture({
        uuid: "u-mixed",
        username: "",
        email: "mixed@example.com",
        name: "Mixed Guy",
        kind: "oidc",
        authType: "oidc",
        localCredentialEnabled: true,
      }),
    );
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("mixed@example.com")).toBeTruthy());

    const mixedRow = rowFor("mixed@example.com");
    expect(within(mixedRow).getByText("users.actions.resetPassword")).toBeTruthy();
    expect(within(mixedRow).getByText("users.actions.forcePasswordChange")).toBeTruthy();
  });

  /** B1b: hộp thoại sửa có input username + email cho tài khoản local-credential; PATCH gửi cả username và email. / B1b: edit dialog has username + email inputs for local-credential accounts; PATCH sends both. */
  it("edits username and email for a local-credential account (B1b)", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("alice")).toBeTruthy());

    await user.click(within(rowFor("alice")).getByText("users.actions.edit"));
    const usernameInput = (await screen.findByLabelText("users.usernameLabel")) as HTMLInputElement;
    expect(usernameInput.value).toBe("alice");
    const emailInput = screen.getByTestId("edit-email-input") as HTMLInputElement;
    expect(emailInput.value).toBe("alice@example.com");

    await user.clear(usernameInput);
    await user.type(usernameInput, "alice2");
    await user.clear(emailInput);
    await user.type(emailInput, "alice2@example.com");
    await user.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => expect(findCall("PATCH", "/users/u-active")).toBeTruthy());
    expect(findCall("PATCH", "/users/u-active")!.body).toMatchObject({
      username: "alice2",
      email: "alice2@example.com",
    });
  });

  /** B1b: tài khoản OIDC-only không có input identifier; hiện oidcProfileOnlyHint. / B1b: OIDC-only accounts get no identifier inputs; oidcProfileOnlyHint is shown. */
  it("hides identifier inputs for an OIDC-only account in the edit dialog (B1b)", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("OIDC Guy")).toBeTruthy());

    await user.click(within(rowFor("oidc-guy@example.com")).getByText("users.actions.edit"));
    await screen.findByText("users.oidcProfileOnlyHint");
    expect(screen.queryByTestId("edit-email-input")).toBeNull();
  });

  /** B4: tạo agent gửi kèm systemPrompt ngay cả khi tạo mới (không chỉ khi sửa). / B4: agent creation sends systemPrompt on create too (not only edit). */
  it("includes systemPrompt in the agent create POST body (B4)", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await user.click(screen.getByTestId("tab-agents"));
    await user.click(screen.getByRole("button", { name: "agents.create" }));

    await user.type(screen.getByLabelText("agents.nameLabel"), "New Agent");
    await user.type(screen.getByLabelText("agents.systemPromptLabel"), "Be concise.");
    await user.click(screen.getByRole("button", { name: "common.create" }));

    await waitFor(() => expect(findCall("POST", `${BASE}/agents`)).toBeTruthy());
    expect(findCall("POST", `${BASE}/agents`)!.body).toMatchObject({
      name: "New Agent",
      systemPrompt: "Be concise.",
    });
  });

  /** B5: key không tên (name=null) hiển thị "—" và mở hộp thoại sửa với input trống. / B5: unnamed key (name=null) renders "—" and the edit dialog opens with an empty input. */
  it("handles an unnamed API key null-safely in the table and edit dialog (B5)", async () => {
    router.state.keys.push({
      uuid: "key-null",
      prefix: "ck_null",
      name: null,
      agent: { uuid: "agent-1", name: "Agent One", roles: ["developer_agent"] },
      lastUsed: null,
      expiresAt: null,
      createdAt: CREATED_AT,
    });
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await user.click(screen.getByTestId("tab-api-keys"));
    await waitFor(() => expect(screen.getByText("prod key")).toBeTruthy());

    // The name column renders "—" for null names; lastUsed/expiresAt also render "—"
    // when null, so assert the name cell (index 1) specifically.
    // Cột tên hiển thị "—" cho tên null; lastUsed/expiresAt cũng có thể "—" khi null,
    // nên kiểm tra riêng ô cột tên (chỉ số 1).
    const nullRowCells = within(rowFor("ck_null")).getAllByRole("cell");
    expect(nullRowCells[1]!.textContent).toBe("—");

    await user.click(screen.getByTestId("edit-key-key-null"));
    const nameInput = (await screen.findByLabelText("apiKeys.nameLabel")) as HTMLInputElement;
    expect(nameInput.value).toBe("");

    await user.type(nameInput, "named now");
    await user.click(screen.getByTestId("edit-submit"));
    await waitFor(() => expect(findCall("PATCH", "/api-keys/key-null")).toBeTruthy());
    expect(findCall("PATCH", "/api-keys/key-null")!.body).toMatchObject({ name: "named now" });
  });

  /** B6: thu hồi thất bại giữ hộp thoại mở và hiện lỗi trong role=alert bên trong dialog. / B6: revoke failure keeps the dialog open and shows the error in a role=alert inside the dialog. */
  it("keeps the revoke dialog open and surfaces the error when DELETE fails (B6)", async () => {
    router = makeRouter({ failRevoke: true });
    calls = router.calls;
    vi.stubGlobal("fetch", router.fetch);

    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await user.click(screen.getByTestId("tab-api-keys"));
    await waitFor(() => expect(screen.getByText("prod key")).toBeTruthy());

    await user.click(screen.getByTestId("revoke-key-key-1"));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "apiKeys.actions.revoke" }));

    await waitFor(() => expect(within(dialog).getByRole("alert").textContent).toContain("revoke-failed"));
    // Dialog stays open on failure; the key is still listed.
    // Hộp thoại vẫn mở khi thất bại; key vẫn còn trong danh sách.
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText("prod key")).toBeTruthy();
  });

  /**
   * B3: khi công ty bật local auth, tài khoản OIDC active chưa có credential
   * local nhận action cấp credential đầu tiên; POST gửi purpose
   * `first-credential` và hộp thoại hiện liên kết đã compose theo origin.
   * B3: when the company enables local auth, an active OIDC account without a
   * local credential gets the first-credential action; the POST sends purpose
   * `first-credential` and the dialog shows the origin-composed link.
   */
  it("issues the first local credential for an eligible OIDC account (B3)", async () => {
    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    // UsersTab tải users và auth-mode song song; chờ cả hai trước khi kiểm tra nút.
    // UsersTab fetches users and auth-mode concurrently; wait for both first.
    await waitFor(() => expect(screen.getByText("oidc-guy@example.com")).toBeTruthy());
    await waitFor(() => expect(findCall("GET", AUTH_MODE_URL)).toBeTruthy());

    const button = await waitFor(() =>
      within(rowFor("oidc-guy@example.com")).getByText("users.actions.issueFirstCredential"),
    );
    await user.click(button);

    await waitFor(() => expect(findCall("POST", `${BASE}/users/u-oidc/credentials`)).toBeTruthy());
    expect(findCall("POST", `${BASE}/users/u-oidc/credentials`)!.body).toMatchObject({
      purpose: "first-credential",
    });
    const input = (await screen.findByLabelText("credentialLink.inputLabel")) as HTMLInputElement;
    expect(input.value).toBe(composedUrl());
  });

  /**
   * B3 âm tính: công ty tắt local auth thì không hiện action cấp credential
   * đầu tiên cho tài khoản OIDC (predicate bắt buộc localAuthEnabled === true).
   * B3 negative: with local auth disabled the first-credential action is hidden
   * for OIDC accounts (the predicate requires localAuthEnabled === true).
   */
  it("hides the first-credential action when local auth is disabled (B3)", async () => {
    router.state.authMode.localAuthEnabled = false;
    calls = router.calls;
    vi.stubGlobal("fetch", router.fetch);

    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("oidc-guy@example.com")).toBeTruthy());
    await waitFor(() => expect(findCall("GET", AUTH_MODE_URL)).toBeTruthy());
    // Snapshot localAuthEnabled=false không bao giờ bật nút, nên kiểm tra null là ổn định.
    // A localAuthEnabled=false snapshot can never enable the button, so the null check is stable.
    expect(screen.queryByText("users.actions.issueFirstCredential")).toBeNull();
  });

  /**
   * B1-R1: tài khoản đã chuyển đổi nhưng CHƯA chấp nhận mật khẩu
   * (localCredentialEnabled=true, passwordSet=false, active, oidc) phải giữ
   * action phát lại liên kết credential; reset/force ẩn vì backend đòi
   * passwordHash. POST vẫn gửi purpose `first-credential`.
   * B1-R1: a converted-but-not-yet-accepted account (localCredentialEnabled
   * true, passwordSet false, active, oidc) keeps the re-issue action; reset/
   * force stay hidden because the backend requires passwordHash. The POST
   * still sends purpose `first-credential`.
   */
  it("offers the re-issue action for a converted-but-unaccepted OIDC account (B1-R1)", async () => {
    router.state.users.push(
      userFixture({
        uuid: "u-converted",
        username: "",
        email: "converted@example.com",
        name: "Converted Guy",
        kind: "oidc",
        authType: "oidc",
        localCredentialEnabled: true,
        passwordSet: false,
      }),
    );
    calls = router.calls;
    vi.stubGlobal("fetch", router.fetch);

    render(<AccountManagementPanel companyUuid={COMPANY_UUID} />);
    await waitFor(() => expect(screen.getByText("converted@example.com")).toBeTruthy());
    await waitFor(() => expect(findCall("GET", AUTH_MODE_URL)).toBeTruthy());

    const convertedRow = rowFor("converted@example.com");
    const button = await waitFor(() =>
      within(convertedRow).getByText("users.actions.reissueFirstCredential"),
    );
    // Reset/force phải ẩn: hàng chưa có passwordHash. / Reset/force hidden: no passwordHash yet.
    expect(within(convertedRow).queryByText("users.actions.resetPassword")).toBeNull();
    expect(within(convertedRow).queryByText("users.actions.forcePasswordChange")).toBeNull();

    await user.click(button);
    await waitFor(() => expect(findCall("POST", `${BASE}/users/u-converted/credentials`)).toBeTruthy());
    expect(findCall("POST", `${BASE}/users/u-converted/credentials`)!.body).toMatchObject({
      purpose: "first-credential",
    });
  });
});