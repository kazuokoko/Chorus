#!/usr/bin/env node
// Browser (Playwright) end-to-end verification of the Superadmin unified
// account-management feature: en/zh × light/dark screenshots of every
// required UI surface, with credential fields, invite tokens and raw API
// keys masked or asserted absent from the rendered page.
//
// Kiệm bằng chứng trình duyệt (Playwright) cho tính năng quản lý tài khoản
// Superadmin hợp nhất: ảnh chụp màn hình en/zh × light/dark của mọi bề mặt
// UI bắt buộc, che trường thông tin nhạy cảm và khẳng định không rò rỉ.
//
// Runs against an explicitly isolated disposable stack only (fresh PGlite
// database + app on non-shared ports). Never point this at a live dev
// environment: the guards below refuse shared dev ports.
//
// Required environment:
//   ACCOUNT_MGMT_TEST_ISOLATED=1
//   ACCOUNT_MGMT_TEST_URL               app base URL (localhost only, port != 8637)
//   ACCOUNT_MGMT_TEST_ADMIN_EMAIL       Superadmin email (SUPER_ADMIN_EMAIL)
//   ACCOUNT_MGMT_TEST_ADMIN_PASSWORD    Superadmin password matching the env bcrypt hash
//   ACCOUNT_MGMT_TEST_SCREENSHOT_DIR    directory for the masked screenshots
// Optional:
//   ACCOUNT_MGMT_PLAYWRIGHT_MODULE      playwright module path (fallback:
//                                       CHORUS_SECURITY_PLAYWRIGHT_MODULE, then 'playwright')
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const base = process.env.ACCOUNT_MGMT_TEST_URL;
const screenshotDir = process.env.ACCOUNT_MGMT_TEST_SCREENSHOT_DIR;
if (process.env.ACCOUNT_MGMT_TEST_ISOLATED !== "1" || !base || !screenshotDir) {
  throw new Error("Set ACCOUNT_MGMT_TEST_ISOLATED=1, ACCOUNT_MGMT_TEST_URL and ACCOUNT_MGMT_TEST_SCREENSHOT_DIR for a disposable stack.");
}
const app = new URL(base);
assert(["localhost", "127.0.0.1"].includes(app.hostname) && app.port !== "8637", "Refusing normal application port or nonlocal app");
const adminEmail = process.env.ACCOUNT_MGMT_TEST_ADMIN_EMAIL;
const adminPassword = process.env.ACCOUNT_MGMT_TEST_ADMIN_PASSWORD;
assert(adminEmail && adminPassword, "Explicit test administrator credentials required");
mkdirSync(screenshotDir, { recursive: true });

// This script is a CLI verification harness: its console PASS/SHOT/summary
// output IS its evidence stream, so no-console is intentionally disabled file-wide.
/* eslint-disable no-console */
const require = createRequire(import.meta.url);
const playwrightModule = process.env.ACCOUNT_MGMT_PLAYWRIGHT_MODULE || process.env.CHORUS_SECURITY_PLAYWRIGHT_MODULE || "playwright";
let playwright;
try {
  playwright = require(playwrightModule);
} catch (error) {
  throw new Error(`Cannot load playwright from '${playwrightModule}': ${error.message}`);
}

const fixturePassword = "ui-e2e-fixture-123";
const finalPassword = "final-e2e-password-789";
const rootSuffix = Date.now().toString(36);

let checks = 0;
let shotCount = 0;
const secrets = [];
function check(label, condition) { assert(condition, label); checks++; console.log(`PASS ${label}`); }

// --- HTTP fixture helpers (same contract as the HTTP suite) ---------------
async function api(path, { method = "GET", body, cookie } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, (Number(response.headers.get("retry-after")) || 60) * 1000 + 100));
    return api(path, { method, body, cookie });
  }
  const json = await response.json();
  const cookies = response.headers.getSetCookie?.() ?? [];
  return { status: response.status, json, cookie: cookies.map((value) => value.split(";")[0]).join("; ") };
}
function token(link) { return new URL(link.url, base).searchParams.get("token"); }
function sessionValue(cookieString, name) {
  for (const part of cookieString.split("; ")) {
    if (part.startsWith(`${name}=`)) return part.slice(name.length + 1);
  }
  return null;
}

// --- i18n label loader ----------------------------------------------------
const messageCache = new Map();
function t(lang, key, params) {
  if (!messageCache.has(lang)) {
    messageCache.set(lang, JSON.parse(readFileSync(new URL(`../../messages/${lang}.json`, import.meta.url), "utf8")));
  }
  let value = key.split(".").reduce((node, part) => node?.[part], messageCache.get(lang));
  assert(typeof value === "string", `Missing i18n key '${key}' in messages/${lang}.json`);
  if (params) {
    for (const [name, replacement] of Object.entries(params)) value = value.replaceAll(`{${name}}`, String(replacement));
  }
  return value;
}

// --- Per-combo fixture seeding (fresh state: forced flow consumes it) -----
async function seedCombo(lang, theme) {
  const suffix = `${rootSuffix}${lang}${theme}`;
  const admin = await api("/api/admin/login", { method: "POST", body: { email: adminEmail, password: adminPassword } });
  assert.equal(admin.status, 200, `Superadmin login failed for ${lang}/${theme}`);
  const adminCookie = admin.cookie;

  async function bootstrap(name) {
    const username = `root-${name}-${suffix}`;
    const result = await api("/api/admin/companies/local", {
      method: "POST",
      cookie: adminCookie,
      body: { name: `acm-ui-${suffix}-${name}`, initialAdmin: { username, email: `${username}@e2e.local` } },
    });
    assert.equal(result.status, 200, `Bootstrap ${name} failed: ${JSON.stringify(result.json)}`);
    return result.json.data;
  }

  // Company A: local-auth workspace with root admin, invited user, member
  // (accepted + logged in for the self-service session) and forced user.
  const a = await bootstrap("a");
  const acceptRoot = await api("/api/auth/local/accept", { method: "POST", body: { token: token(a.credentialLink), password: fixturePassword } });
  assert.equal(acceptRoot.status, 200, "Root admin acceptance failed");

  const invited = await api(`/api/admin/companies/${a.company.uuid}/accounts/users`, {
    method: "POST", cookie: adminCookie,
    body: { authType: "local", username: `ui-invite-${suffix}`, email: `ui-invite-${suffix}@e2e.local`, name: "UI Invite" },
  });
  assert.equal(invited.status, 200, `Invite provisioning failed: ${JSON.stringify(invited.json)}`);
  assert(invited.json.data?.credentialLink, "Invite credential link missing");
  secrets.push(token(invited.json.data.credentialLink));

  const memberEmail = `ui-member-${suffix}@e2e.local`;
  const member = await api(`/api/admin/companies/${a.company.uuid}/accounts/users`, {
    method: "POST", cookie: adminCookie,
    body: { authType: "local", username: `ui-member-${suffix}`, email: memberEmail, name: "UI Member" },
  });
  assert.equal(member.status, 200, `Member provisioning failed: ${JSON.stringify(member.json)}`);
  assert(member.json.data?.credentialLink, "Member credential link missing");
  const acceptMember = await api("/api/auth/local/accept", { method: "POST", body: { token: token(member.json.data.credentialLink), password: fixturePassword } });
  assert.equal(acceptMember.status, 200, "Member acceptance failed");
  const memberLogin = await api("/api/auth/local/login", { method: "POST", body: { companyUuid: a.company.uuid, identifier: `ui-member-${suffix}`, password: fixturePassword } });
  assert.equal(memberLogin.status, 200, `Member login failed: ${JSON.stringify(memberLogin.json)}`);
  assert(memberLogin.cookie.includes("user_session="), "Member login session cookie missing");
  const memberSession = sessionValue(memberLogin.cookie, "user_session");
  assert(memberSession, "Member session cookie missing");

  const forced = await api(`/api/admin/companies/${a.company.uuid}/accounts/users`, {
    method: "POST", cookie: adminCookie,
    body: { authType: "local", username: `ui-forced-${suffix}`, email: `ui-forced-${suffix}@e2e.local`, name: "UI Forced" },
  });
  assert.equal(forced.status, 200, `Forced-user provisioning failed: ${JSON.stringify(forced.json)}`);
  assert(forced.json.data?.credentialLink, "Forced-user credential link missing");
  const acceptForced = await api("/api/auth/local/accept", { method: "POST", body: { token: token(forced.json.data.credentialLink), password: fixturePassword } });
  assert.equal(acceptForced.status, 200, "Forced-user acceptance failed");
  const forceFlag = await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${forced.json.data.user.uuid}/force-password-change`, { method: "POST", cookie: adminCookie });
  assert.equal(forceFlag.status, 200, "Force-password-change flagging failed");

  // Company B: OIDC-enabled workspace with a pre-provisioned OIDC account
  // sharing the member email, so /api/auth/identify resolves multi_role.
  const b = await bootstrap("b");
  const authPatch = await api(`/api/admin/companies/${b.company.uuid}/auth-mode`, {
    method: "PATCH", cookie: adminCookie,
    body: { oidcEnabled: true, oidcIssuer: "https://oidc.ui-e2e.example", oidcClientId: "chorus-ui-e2e-client" },
  });
  assert.equal(authPatch.status, 200, "Company B auth-mode PATCH failed");
  const oidcUser = await api(`/api/admin/companies/${b.company.uuid}/accounts/users`, {
    method: "POST", cookie: adminCookie,
    body: { authType: "oidc", email: memberEmail },
  });
  assert.equal(oidcUser.status, 200, `Cross-company OIDC provisioning failed: ${JSON.stringify(oidcUser.json)}`);

  // Agent + API key so the agents/api-keys tabs have real rows.
  const agent = await api(`/api/admin/companies/${a.company.uuid}/accounts/agents`, {
    method: "POST", cookie: adminCookie,
    body: { name: `ui-agent-${suffix}`, ownerUuid: a.user.uuid },
  });
  assert.equal(agent.status, 200, "Agent provisioning failed");
  const key = await api(`/api/admin/companies/${a.company.uuid}/accounts/api-keys`, {
    method: "POST", cookie: adminCookie,
    body: { agentUuid: agent.json.data.uuid, name: `ui-key-${suffix}` },
  });
  assert.equal(key.status, 200, `API key issuance failed: ${JSON.stringify(key.json)}`);
  assert(key.json.data?.key, "API key raw value missing");
  secrets.push(key.json.data.key);

  return { suffix, adminCookie, companyA: a, memberSession, memberEmail, forcedUsername: `ui-forced-${suffix}` };
}

// --- Browser run -----------------------------------------------------------
// Optional executable override: some environments have only newer/older chromium
// builds in ~/.cache/ms-playwright than the bundled playwright-core revision expects.
const chromiumExecutable = process.env.ACCOUNT_MGMT_CHROMIUM_EXECUTABLE || undefined;
if (chromiumExecutable) {
  console.log(`[browser] Using chromium executable override: ${chromiumExecutable}`);
}
const browser = await playwright.chromium.launch({
  headless: true,
  ...(chromiumExecutable ? { executablePath: chromiumExecutable } : {}),
});
try {
  for (const lang of ["en", "zh"]) {
    for (const theme of ["light", "dark"]) {
      const fixture = await seedCombo(lang, theme);
      console.log(`[browser] Seeded fixtures for ${lang}/${theme} (suffix ${fixture.suffix})`);

      async function newContext({ session } = {}) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
        await context.addCookies([
          { name: "chorus-locale", value: lang, url: base },
          ...(session ? [{ name: "user_session", value: session, url: base }] : []),
        ]);
        await context.addInitScript(({ locale, mode }) => {
          localStorage.setItem("chorus-theme", mode);
          localStorage.setItem("chorus-locale", locale);
          localStorage.setItem("chorus_onboarding_completed", "true");
        }, { locale: lang, mode: theme });
        return context;
      }
      async function settleTheme(page) {
        await page.waitForFunction(
          (dark) => document.documentElement.classList.contains("dark") === dark,
          theme === "dark",
          { timeout: 10000 },
        );
      }
      async function assertNoSecrets(page, label) {
        const text = await page.evaluate(() => document.body.innerText);
        const html = await page.content();
        for (const secret of secrets) {
          assert(!text.includes(secret) && !html.includes(secret), `Secret leaked on ${label} (${lang}/${theme})`);
        }
        assert(!/[A-Za-z0-9_-]{43}/.test(text), `Unmasked 43-char credential token visible on ${label} (${lang}/${theme})`);
      }
      async function shot(page, label, mask = []) {
        await settleTheme(page);
        // Leak-check BEFORE writing the file so a secret never lands on disk.
        await assertNoSecrets(page, label);
        await page.screenshot({ path: join(screenshotDir, `acm-${label}-${lang}-${theme}.png`), fullPage: true, mask });
        shotCount++;
        console.log(`SHOT acm-${label}-${lang}-${theme}.png`);
      }
      async function submitWait(page, pathFragment, trigger) {
        const responsePromise = page.waitForResponse(
          (response) => response.url().includes(pathFragment) && response.request().method() === "POST",
          { timeout: 15000 },
        );
        const [response] = await Promise.all([responsePromise, trigger()]);
        if (response.status() === 429) {
          await new Promise((resolve) => setTimeout(resolve, (Number(response.headers()["retry-after"]) || 60) * 1000 + 100));
          return submitWait(page, pathFragment, trigger);
        }
        return response;
      }

      // 1-5: Superadmin login + company account-management tabs + credential dialog.
      const adminContext = await newContext();
      const page = await adminContext.newPage();
      await page.goto(`${base}/login/admin`);
      await page.fill("#email", adminEmail);
      await page.fill("#password", adminPassword);
      await shot(page, "admin-login", [page.locator("#password")]);
      await page.click("form button[type='submit']");
      await page.waitForURL("**/admin", { timeout: 15000 });

      await page.goto(`${base}/admin/companies/${fixture.companyA.company.uuid}`);
      await page.locator("[data-testid='account-management-panel']").waitFor({ state: "visible", timeout: 15000 });
      await shot(page, "users-tab");
      await page.click("[data-testid='tab-agents']");
      await shot(page, "agents-tab");
      await page.click("[data-testid='tab-api-keys']");
      await shot(page, "api-keys-tab");

      await page.click("[data-testid='tab-users']");
      const inviteLabel = t(lang, "admin.accountManagement.users.actions.invite");
      const inviteButton = page.getByRole("button", { name: inviteLabel, exact: true }).first();
      await inviteButton.click();
      const linkLabel = t(lang, "admin.accountManagement.credentialLink.inputLabel");
      const linkInput = page.locator(`input[aria-label="${linkLabel}"]`);
      await linkInput.waitFor({ state: "visible", timeout: 10000 });
      await shot(page, "credential-link-dialog", [linkInput]);
      // The dialog blocks Escape/outside-click by design; close via its X trigger
      // (the only exposed close control — there is no Cancel button in this dialog).
      await page.locator("[data-slot='dialog-close']").first().click();
      await linkInput.waitFor({ state: "detached", timeout: 10000 });
      check(`credential dialog closed via close trigger (${lang}/${theme})`, true);
      await adminContext.close();

      // 6: Self-service security card with an accepted member session.
      const memberContext = await newContext({ session: fixture.memberSession });
      const settingsPage = await memberContext.newPage();
      await settingsPage.goto(`${base}/settings`);
      await settingsPage.locator("#settings-pw-current").waitFor({ state: "visible", timeout: 15000 });
      await shot(settingsPage, "self-service-settings", [
        settingsPage.locator("#settings-pw-current"),
        settingsPage.locator("#settings-pw-new"),
        settingsPage.locator("#settings-pw-confirm"),
      ]);
      await memberContext.close();

      // 7-8: Forced rotation — restricted UI sign-in, non-dismissable change
      // page, then the post-change banner on /login?passwordChanged=1.
      const forcedContext = await newContext();
      const forcedPage = await forcedContext.newPage();
      await forcedPage.goto(`${base}/login`);
      await forcedPage.fill("#email", fixture.forcedUsername);
      await submitWait(forcedPage, "/api/auth/identify", () =>
        forcedPage.getByRole("button", { name: t(lang, "login.continue"), exact: true }).click());
      await forcedPage.locator("#local-password").waitFor({ state: "visible", timeout: 10000 });
      await forcedPage.fill("#local-password", fixturePassword);
      await submitWait(forcedPage, "/api/auth/local/login", () =>
        forcedPage.getByRole("button", { name: t(lang, "login.defaultAuth.submit"), exact: true }).click());
      await forcedPage.waitForURL("**/change-password", { timeout: 15000 });
      // The change-password page mounts PasswordChangeForm with idPrefix
      // "forced-pw" (see src/app/change-password/page.tsx), so the fields
      // are #forced-pw-current / -new / -confirm, not the default #pw-* ids.
      await forcedPage.locator("#forced-pw-current").waitFor({ state: "visible", timeout: 10000 });
      await shot(forcedPage, "forced-change-page", [
        forcedPage.locator("#forced-pw-current"),
        forcedPage.locator("#forced-pw-new"),
        forcedPage.locator("#forced-pw-confirm"),
      ]);
      await forcedPage.fill("#forced-pw-current", fixturePassword);
      await forcedPage.fill("#forced-pw-new", finalPassword);
      await forcedPage.fill("#forced-pw-confirm", finalPassword);
      await submitWait(forcedPage, "/api/users/me/password", () =>
        forcedPage.getByRole("button", { name: t(lang, "forcedPassword.submit"), exact: true }).click());
      await forcedPage.waitForURL(
        (url) => url.pathname === "/login" && url.searchParams.get("passwordChanged") === "1",
        { timeout: 15000 },
      );
      const banner = forcedPage.locator("[role='status']", { hasText: t(lang, "forcedPassword.changedMessage") });
      await banner.waitFor({ state: "visible", timeout: 10000 });
      await shot(forcedPage, "password-changed-banner");
      await forcedContext.close();

      // 9-10: Mixed local/OIDC discovery — role picker, then the local
      // password form. NEVER click the OIDC button (external redirect).
      const mixedContext = await newContext();
      const mixedPage = await mixedContext.newPage();
      await mixedPage.goto(`${base}/login`);
      await mixedPage.fill("#email", fixture.memberEmail);
      await submitWait(mixedPage, "/api/auth/identify", () =>
        mixedPage.getByRole("button", { name: t(lang, "login.continue"), exact: true }).click());
      const localRoleLabel = t(lang, "login.local.workspace", { company: fixture.companyA.company.name });
      const localRoleButton = mixedPage.getByRole("button", { name: localRoleLabel, exact: true });
      await localRoleButton.waitFor({ state: "visible", timeout: 10000 });
      await shot(mixedPage, "mixed-role-picker");
      await localRoleButton.click();
      await mixedPage.locator("#local-password").waitFor({ state: "visible", timeout: 10000 });
      await shot(mixedPage, "mixed-local-password-form", [mixedPage.locator("#local-password")]);
      await mixedContext.close();

      check(`browser combo complete ${lang}/${theme}`, shotCount >= 10);
    }
  }
  check(`masked screenshot evidence captured: ${shotCount} screenshots`, shotCount === 40);
  console.log(`Account-management browser E2E complete: ${checks} checks passed, ${shotCount} masked screenshots in ${screenshotDir}.`);
} finally {
  await browser.close();
}