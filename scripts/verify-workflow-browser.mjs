#!/usr/bin/env node
// Browser verification for the custom Jira-like workflow feature (task d53415c3 AC7).
//
// Destructive fixtures are restricted to an explicitly isolated local test stack:
//   WORKFLOW_BROWSER_TEST_ISOLATED=1 \
//   WORKFLOW_BROWSER_TEST_URL=http://localhost:8641 \
//   WORKFLOW_BROWSER_TEST_ADMIN_EMAIL=... WORKFLOW_BROWSER_TEST_ADMIN_PASSWORD=... \
//   node scripts/verify-workflow-browser.mjs
//
// Covers, in English/Chinese x light/dark themes plus a mobile viewport:
//   - the dynamic Kanban board renders the migrated default workflow as the
//     same four localized columns as the pre-feature fixed board;
//   - the project Workflow settings tab renders template inheritance,
//     statuses and the directed-edge editor without untranslated keys;
//   - an editor adds a custom column through the UI and it appears on the board;
//   - the mobile/list fallback remains usable.
// Screenshots are written only under the gitignored .playwright-mcp/ directory.
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = process.env.WORKFLOW_BROWSER_PLAYWRIGHT_MODULE
  ? require(process.env.WORKFLOW_BROWSER_PLAYWRIGHT_MODULE)
  : process.env.LOCAL_USERS_PLAYWRIGHT_MODULE
    ? require(process.env.LOCAL_USERS_PLAYWRIGHT_MODULE)
    : await import("playwright");

const base = process.env.WORKFLOW_BROWSER_TEST_URL;
assert(process.env.WORKFLOW_BROWSER_TEST_ISOLATED === "1" && base, "Explicit disposable stack required");
const url = new URL(base);
assert(["localhost", "127.0.0.1"].includes(url.hostname) && url.port !== "8637", "Refusing normal/nonlocal app");
assert(process.env.WORKFLOW_BROWSER_TEST_ADMIN_EMAIL && process.env.WORKFLOW_BROWSER_TEST_ADMIN_PASSWORD, "Test admin credentials required");

await mkdir(".playwright-mcp", { recursive: true });
let checks = 0;
function check(label, condition) {
  assert(condition, label);
  checks++;
  console.log(`PASS ${label}`);
}

async function api(path, { method = "GET", body, cookie } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json().catch(() => ({}));
  const cookies = response.headers.getSetCookie?.() ?? [];
  return { status: response.status, json, cookie: cookies.map((v) => v.split(";")[0]).join("; ") };
}

// ===== Fixture setup through the REST API (fast, deterministic) =====
const id = `wf-${Date.now().toString(36)}`;
const password = "workflow-browser-password-1";

const adminLogin = await api("/api/admin/login", {
  method: "POST",
  body: { email: process.env.WORKFLOW_BROWSER_TEST_ADMIN_EMAIL, password: process.env.WORKFLOW_BROWSER_TEST_ADMIN_PASSWORD },
});
check("superadmin login", adminLogin.status === 200 && adminLogin.cookie.includes("admin_session="));

const bootstrap = await api("/api/admin/companies/local", {
  method: "POST",
  cookie: adminLogin.cookie,
  body: {
    name: `workflow-browser-${id}`,
    initialAdmin: { username: id, email: `${id}@integration.local` },
  },
});
check("local workspace bootstrap", bootstrap.status === 200);
const companyUuid = bootstrap.json.data.company.uuid;
const token = new URL(bootstrap.json.data.credentialLink.url, base).searchParams.get("token");
const accept = await api("/api/auth/local/accept", { method: "POST", body: { token, password } });
check("invitation acceptance", accept.status === 200);
const login = await api("/api/auth/local/login", { method: "POST", body: { companyUuid, identifier: id, password } });
check("workspace user login", login.status === 200 && login.cookie.includes("user_session="));
const sessionCookieValue = login.cookie.match(/user_session=([^;]+)/)[1];

const project = await api("/api/projects", {
  method: "POST",
  cookie: login.cookie,
  body: { name: `workflow-board-${id}`, description: "browser verification", visibility: "public" },
});
check("project created", project.status === 200 || project.status === 201);
const projectUuid = project.json.data.uuid;

const taskTitles = ["Design the board", "Implement transitions", "Verify evidence gates"];
for (const [index, title] of taskTitles.entries()) {
  const created = await api(`/api/projects/${projectUuid}/tasks`, {
    method: "POST",
    cookie: login.cookie,
    body: { title, priority: ["low", "medium", "high"][index], description: `task ${index + 1}` },
  });
  check(`task '${title}' created`, created.status === 200 || created.status === 201);
}

const browser = await chromium.launch({ headless: true });
const failures = [];

async function newSessionContext(language, theme, viewport) {
  const context = await browser.newContext({ viewport, locale: language === "zh" ? "zh-CN" : "en-US" });
  await context.addCookies([
    { name: "chorus-locale", value: language, url: base },
    { name: "user_session", value: sessionCookieValue, url: base },
  ]);
  await context.addInitScript(({ theme, language }) => {
    localStorage.setItem("chorus-theme", theme);
    localStorage.setItem("chorus-locale", language);
    localStorage.setItem("chorus_onboarding_completed", "true");
  }, { theme, language });
  return context;
}

async function shot(page, name) {
  await page.screenshot({ path: `.playwright-mcp/workflow-${name}.png`, fullPage: true });
}

const expectedColumns = {
  en: ["To Do", "In Progress", "To Verify", "Done"],
  zh: null, // read from zh messages at runtime
};
const zhMessages = JSON.parse(await readFile("messages/zh.json", "utf8"));
const enMessages = JSON.parse(await readFile("messages/en.json", "utf8"));
expectedColumns.zh = [
  zhMessages.status.todo, zhMessages.status.inProgress, zhMessages.status.toVerify, zhMessages.status.done,
];
const wfTab = { en: enMessages.projectSettings.workflow.tab, zh: zhMessages.projectSettings.workflow.tab };

try {
  for (const language of ["en", "zh"]) {
    for (const theme of ["light", "dark"]) {
      const context = await newSessionContext(language, theme, { width: 1440, height: 1000 });
      const page = await context.newPage();
      page.on("pageerror", (error) => failures.push(`pageerror ${language}/${theme}: ${error.message}`));

      // --- Dynamic board: migrated default renders as the same four columns.
      await page.goto(`${base}/projects/${projectUuid}/tasks`, { waitUntil: "load" });
      await page.waitForTimeout(1200);
      for (const label of expectedColumns[language]) {
        const visible = await page.getByText(label, { exact: true }).first().isVisible().catch(() => false);
        check(`board renders '${label}' column (${language}/${theme})`, visible);
      }
      for (const title of taskTitles) {
        const visible = await page.getByText(title, { exact: false }).first().isVisible().catch(() => false);
        check(`board shows task '${title}' (${language}/${theme})`, visible);
      }
      // No untranslated raw i18n keys leak into the UI.
      const bodyText = await page.locator("body").innerText();
      check(`no raw translation keys on board (${language}/${theme})`, !/(projectSettings|workflowTemplate|status)\.[a-zA-Z]+\./.test(bodyText));
      await shot(page, `${language}-${theme}-board`);

      // --- Workflow settings tab via the deep link.
      await page.goto(`${base}/projects/${projectUuid}/dashboard?settings=workflow`, { waitUntil: "load" });
      const inheritNeedle = language === "en" ? /template|inherit/i : /模板|继承/;
      await page.waitForFunction(
        (needle) => new RegExp(needle, "i").test(document.body.innerText),
        inheritNeedle.source,
        { timeout: 20000 },
      ).catch(() => {});
      const tabBody = await page.locator("body").innerText();
      check(`workflow tab shows template inheritance (${language}/${theme})`, inheritNeedle.test(tabBody));
      check(`workflow tab shows directed transitions section (${language}/${theme})`, tabBody.includes(language === "en" ? enMessages.projectSettings.workflow.transitionsTitle : zhMessages.projectSettings.workflow.transitionsTitle));
      check(`no raw translation keys in workflow tab (${language}/${theme})`, !/projectSettings\.workflow\.[a-zA-Z]/.test(tabBody));
      await shot(page, `${language}-${theme}-workflow-tab`);

      await context.close();
    }
  }

  // ===== Editor adds a custom column through the workflow UI (en/light) =====
  {
    const context = await newSessionContext("en", "light", { width: 1440, height: 1000 });
    const page = await context.newPage();
    await page.goto(`${base}/projects/${projectUuid}/dashboard?settings=workflow`, { waitUntil: "load" });
    await page.waitForFunction(() => /template|inherit/i.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {});

    // Materialize the project override first if the UI requires it.
    const customize = page.getByRole("button", { name: enMessages.projectSettings.workflow.customizeProject, exact: true });
    if (await customize.isVisible().catch(() => false)) {
      await customize.click();
      await page.waitForTimeout(1500);
    }
    const addButton = page.getByRole("button", { name: enMessages.projectSettings.workflow.addStatus, exact: true }).first();
    check("add-column control is visible to the editor", await addButton.isVisible().catch(() => false));
    await addButton.click();
    await page.waitForSelector('input[placeholder="reopened"]', { timeout: 8000 });
    // Fill the status form: key + label are the minimum required inputs.
    await page.locator('input[placeholder="reopened"]').fill("reopened");
    await page.locator('input[placeholder="Reopened"]').fill("Reopened");
    await shot(page, "en-light-add-column-form");
    // Submit the dialog form.
    await page.getByRole("button", { name: "Save", exact: true }).last().click();
    await page.waitForFunction(() => document.body.innerText.includes("reopened"), null, { timeout: 10000 }).catch(() => {});
    await shot(page, "en-light-column-added");

    // The new column appears on the board.
    await page.goto(`${base}/projects/${projectUuid}/tasks`, { waitUntil: "load" });
    await page.waitForTimeout(1200);
    const reopenedHeading = page.getByRole("heading", { name: "Reopened", exact: true });
    const columnVisible = await reopenedHeading.isVisible().catch(() => false);
    check("custom 'Reopened' column appears on the board after UI creation", columnVisible);
    await reopenedHeading.scrollIntoViewIfNeeded().catch(() => {});
    await page.waitForTimeout(400);
    await shot(page, "en-light-board-with-reopened");
    await context.close();
  }

  // ===== Mobile / list fallback =====
  {
    const context = await newSessionContext("en", "light", { width: 390, height: 844 });
    const page = await context.newPage();
    await page.goto(`${base}/projects/${projectUuid}/tasks`, { waitUntil: "load" });
    await page.waitForTimeout(1500);
    const bodyText = await page.locator("body").innerText();
    check("mobile fallback still lists task titles", taskTitles.every((title) => bodyText.includes(title)));
    check("mobile fallback has no horizontal page overflow", await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 40));
    await shot(page, "mobile-light-tasks");
    await context.close();
  }
} finally {
  await browser.close();
}

if (failures.length > 0) {
  console.error("Browser page errors:\n" + failures.join("\n"));
  process.exit(1);
}
console.log(`workflow browser verification: ${checks} checks passed`);
