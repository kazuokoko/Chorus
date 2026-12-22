#!/usr/bin/env node
// Browser verification for the custom Jira-like workflow feature (task d53415c3 AC1/AC7).
//
// Destructive fixtures are restricted to an explicitly isolated local test stack:
//   WORKFLOW_BROWSER_TEST_ISOLATED=1 \
//   WORKFLOW_BROWSER_TEST_URL=http://localhost:8641 \
//   WORKFLOW_BROWSER_TEST_ADMIN_EMAIL=... WORKFLOW_BROWSER_TEST_ADMIN_PASSWORD=... \
//   node scripts/verify-workflow-browser.mjs
//
// The harness intentionally uses a real browser and real HTTP/API boundaries. It
// covers, in English/Chinese x light/dark themes plus a mobile viewport:
//   - the dynamic Kanban board rendering the migrated default workflow as the
//     same four localized columns as the pre-feature fixed board;
//   - workflow editor add/reorder/connect operations through the UI;
//   - high-fidelity pointer drag/drop (mouse.down/move/up) along valid edges,
//     including dragging a task into Reopened, the offline-primary/online-backup
//     wake, and the backup agent moving the task onward through the graph;
//   - invalid-drag localized errors and visual/state reversion in en and zh;
//   - column binding + online/offline display;
//   - automation-paused visibility and editor recovery;
//   - the mobile/list fallback.
// Screenshots are written outside the watched source tree (default /tmp) so each capture cannot trigger a dev-server Fast Refresh reload mid-assertion.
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

const screenshotDir = process.env.WORKFLOW_BROWSER_SCREENSHOT_DIR ?? "/tmp/chorus-workflow-browser-screenshots";
await mkdir(screenshotDir, { recursive: true });
let checks = 0;
function check(label, condition) {
  assert(condition, label);
  checks++;
  console.log(`PASS ${label}`);
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function poll(label, fn, timeoutMs = 10000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() > deadline) {
      throw new Error(`${label} timed out${lastError ? `: ${lastError.message}` : ""}`);
    }
    await sleep(intervalMs);
  }
}

async function api(path, { method = "GET", body, cookie, bearer } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json().catch(() => ({}));
  const cookies = response.headers.getSetCookie?.() ?? [];
  return { status: response.status, json, cookie: cookies.map((v) => v.split(";")[0]).join("; ") };
}

function apiData(label, result, allowed = [200, 201]) {
  check(label, allowed.includes(result.status) && result.json?.success === true);
  return result.json.data;
}

// ===== Fixture setup through the REST API (fast, deterministic) =====
const id = `wf-${Date.now().toString(36)}`;
const password = "workflow-browser-password-1";
const zhMessages = JSON.parse(await readFile("messages/zh.json", "utf8"));
const enMessages = JSON.parse(await readFile("messages/en.json", "utf8"));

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

const validDragTitle = "Drag through Reopened";
const invalidEnTitle = "Invalid drop EN";
const invalidZhTitle = "Invalid drop ZH";
const pausedTitle = "Paused automation recovery";
const taskTitles = [validDragTitle, invalidEnTitle, invalidZhTitle, pausedTitle];
const taskUuidByTitle = new Map();
for (const [index, title] of taskTitles.entries()) {
  const created = await api(`/api/projects/${projectUuid}/tasks`, {
    method: "POST",
    cookie: login.cookie,
    body: { title, priority: ["low", "medium", "high", "medium"][index], description: `browser fixture ${index + 1}` },
  });
  const task = apiData(`task '${title}' created`, created);
  taskUuidByTitle.set(title, task.uuid);
}

async function createAgentWithKey(name) {
  const agentResult = await api("/api/agents", {
    method: "POST",
    cookie: login.cookie,
    body: { name, roles: ["developer_agent"] },
  });
  const agent = apiData(`agent '${name}' created`, agentResult);
  const keyResult = await api("/api/api-keys", {
    method: "POST",
    cookie: login.cookie,
    body: { agentUuid: agent.uuid, name: `${name} verification key` },
  });
  const key = apiData(`API key for '${name}' created`, keyResult);
  return { uuid: agent.uuid, name, apiKey: key.key };
}

const primaryAgent = await createAgentWithKey(`primary-offline-${id}`);
const backupAgent = await createAgentWithKey(`backup-online-${id}`);
const loopAgent = await createAgentWithKey(`loop-worker-${id}`);

// A real SSE daemon registration makes the backup online through the same
// handshake production daemons use. The primary deliberately has no live
// connection, so the board and trigger path see it as offline.
async function openDaemonConnection(apiKey, host, cwd) {
  const controller = new AbortController();
  const params = new URLSearchParams({
    clientType: "codex",
    clientVersion: "workflow-browser-verification",
    host,
    cwd,
    startedAt: new Date().toISOString(),
  });
  const response = await fetch(`${base}/api/events/notifications?${params}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: controller.signal,
  });
  assert.equal(response.status, 200, "daemon notification SSE registration");
  const reader = response.body.getReader();
  const pump = (async () => {
    try {
      for (;;) {
        const { done } = await reader.read();
        if (done) break;
      }
    } catch {
      // Aborting the verification fixture intentionally ends the stream.
    }
  })();
  return {
    async close() {
      controller.abort();
      try { await reader.cancel(); } catch {}
      await pump.catch(() => {});
    },
  };
}

const backupHost = "browser-backup-host";
const backupCwd = "/tmp/workflow-browser-backup";
const backupStream = await openDaemonConnection(backupAgent.apiKey, backupHost, backupCwd);

async function listConnections() {
  const result = await api("/api/agent-connections", { cookie: login.cookie });
  return apiData("agent connections readable", result).connections;
}

const backupConnection = await poll("online backup daemon connection", async () => {
  const rows = await listConnections();
  return rows.find((row) =>
    row.agentUuid === backupAgent.uuid && row.host === backupHost && row.cwd === backupCwd && row.effectiveStatus === "online",
  ) ?? null;
});
check("backup agent has an online daemon connection", Boolean(backupConnection));
check(
  "primary agent is offline because it has no daemon connection",
  !(await listConnections()).some((row) => row.agentUuid === primaryAgent.uuid && row.effectiveStatus === "online"),
);

async function getWorkflow() {
  const result = await api(`/api/projects/${projectUuid}/workflow`, { cookie: login.cookie });
  return apiData("effective workflow readable", result).workflow;
}

function statusByKey(workflow, key) {
  const status = workflow.statuses.find((item) => item.key === key && !item.archivedAt);
  assert(status, `workflow status ${key} exists`);
  return status;
}

async function transitionAsUser(taskUuid, targetStatusUuid) {
  const result = await api(`/api/tasks/${taskUuid}/workflow-transitions`, {
    method: "POST",
    cookie: login.cookie,
    body: { targetStatusUuid, actorKind: "human", source: "task_api" },
  });
  return apiData(`human workflow transition for ${taskUuid}`, result);
}

async function transitionAsAgent(agent, taskUuid, targetStatusUuid) {
  const result = await api(`/api/tasks/${taskUuid}/workflow-transitions`, {
    method: "POST",
    bearer: agent.apiKey,
    body: { targetStatusUuid, actorKind: "workflow_agent", source: "task_api" },
  });
  return apiData(`agent workflow transition for ${taskUuid}`, result);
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
  await page.screenshot({ path: `${screenshotDir}/workflow-${name}.png`, fullPage: true });
}

const expectedColumns = {
  en: ["To Do", "In Progress", "To Verify", "Done"],
  zh: [zhMessages.status.todo, zhMessages.status.inProgress, zhMessages.status.toVerify, zhMessages.status.done],
};

async function waitTaskInColumn(page, title, columnKey, timeoutMs = 10000) {
  await page.waitForFunction(({ title, columnKey }) => {
    const column = document.querySelector(`[data-testid="kanban-column-${columnKey}"]`);
    return Boolean(column && column.textContent && column.textContent.includes(title));
  }, { title, columnKey }, { timeout: timeoutMs });
}

async function waitTaskNotInColumn(page, title, columnKey, timeoutMs = 5000) {
  await page.waitForFunction(({ title, columnKey }) => {
    const column = document.querySelector(`[data-testid="kanban-column-${columnKey}"]`);
    return Boolean(column && (!column.textContent || !column.textContent.includes(title)));
  }, { title, columnKey }, { timeout: timeoutMs });
}

function visiblePoint(box, viewport) {
  const left = Math.max(box.x, 4);
  const right = Math.min(box.x + box.width, viewport.width - 4);
  const top = Math.max(box.y, 4);
  const bottom = Math.min(box.y + box.height, viewport.height - 4);
  if (right <= left || bottom <= top) return null;
  return {
    x: left + Math.min(80, (right - left) / 2),
    y: top + Math.min(140, (bottom - top) / 2),
  };
}

// High-fidelity pointer drag/drop for @hello-pangea/dnd. This deliberately uses
// real mouse input (not a service shortcut): press on the card, move in several
// pointer steps into the target droppable column, and release there.
async function dragTaskToColumn(page, title, targetColumnKey) {
  const card = page.locator(`[data-rfd-draggable-id]:has-text("${title}")`).first();
  const targetColumn = page.getByTestId(`kanban-column-${targetColumnKey}`);
  await card.scrollIntoViewIfNeeded();
  await targetColumn.scrollIntoViewIfNeeded();
  await card.scrollIntoViewIfNeeded();

  const startBox = await card.boundingBox();
  const targetBox = await targetColumn.boundingBox();
  assert(startBox, `drag source '${title}' has a bounding box`);
  assert(targetBox, `target column '${targetColumnKey}' has a bounding box`);
  const viewport = page.viewportSize();
  const start = visiblePoint(startBox, viewport);
  const target = visiblePoint(targetBox, viewport);
  assert(start, `drag source '${title}' is visible in the viewport`);
  assert(target, `drop target '${targetColumnKey}' is visible in the viewport`);

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y + 8, { steps: 5 });
  await page.mouse.move((start.x + target.x) / 2, (start.y + target.y) / 2, { steps: 10 });
  await page.mouse.move(target.x, target.y, { steps: 12 });
  await sleep(120);
  await page.mouse.up();
  await sleep(300);
}

async function workflowRowKeys(page) {
  return page.locator('[data-testid^="workflow-status-row-"]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("data-testid").replace("workflow-status-row-", "")),
  );
}

async function chooseDialogSelect(dialog, page, triggerIndex, optionName) {
  await dialog.locator('[role="combobox"]').nth(triggerIndex).click();
  await page.getByRole("option", { name: optionName, exact: true }).first().click();
}

async function addTransitionThroughEditor(page, { fromLabel, toLabel, key, label }) {
  await page.getByRole("button", { name: enMessages.projectSettings.workflow.addTransition, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor({ state: "visible", timeout: 8000 });
  await chooseDialogSelect(dialog, page, 0, fromLabel);
  await chooseDialogSelect(dialog, page, 1, toLabel);
  await dialog.getByPlaceholder(enMessages.projectSettings.workflow.transitionKeyPlaceholder, { exact: true }).fill(key);
  await dialog.getByPlaceholder(enMessages.projectSettings.workflow.transitionLabelPlaceholder, { exact: true }).fill(label);
  await dialog.getByRole("button", { name: enMessages.common.save, exact: true }).click();
  await page.waitForFunction((key) => document.body.innerText.includes(key), key, { timeout: 10000 });
}

async function configureStatusBinding(statusUuid, binding) {
  const result = await api(`/api/projects/${projectUuid}/workflow/statuses/${statusUuid}/agent-binding`, {
    method: "PUT",
    cookie: login.cookie,
    body: binding,
  });
  apiData("workflow status binding configured", result);
}

async function notificationsFor(agent) {
  const result = await api("/api/notifications?limit=100", { bearer: agent.apiKey });
  return apiData(`notifications readable for ${agent.name}`, result).notifications;
}

async function pendingTurnsFor(agent, connectionUuid) {
  const result = await api(`/api/daemon/pending-turns?connectionUuid=${encodeURIComponent(connectionUuid)}`, {
    bearer: agent.apiKey,
  });
  return apiData(`pending turns readable for ${agent.name}`, result).turns;
}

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

      // Open and cancel both workflow dialogs once in Chinese to prove the
      // key/label placeholder examples themselves are locale-driven.
      if (language === "zh" && theme === "light") {
        const zhWf = zhMessages.projectSettings.workflow;
        await page.getByRole("button", { name: zhWf.addStatus, exact: true }).click();
        let dialog = page.getByRole("dialog");
        check(
          "zh status key/label placeholders are localized",
          await dialog.getByPlaceholder(zhWf.statusKeyPlaceholder, { exact: true }).count() === 1 &&
            await dialog.getByPlaceholder(zhWf.statusLabelPlaceholder, { exact: true }).count() === 1,
        );
        await dialog.getByRole("button", { name: zhMessages.common.cancel, exact: true }).click();
        await page.getByRole("button", { name: zhWf.addTransition, exact: true }).click();
        dialog = page.getByRole("dialog");
        check(
          "zh transition key/label placeholders are localized",
          await dialog.getByPlaceholder(zhWf.transitionKeyPlaceholder, { exact: true }).count() === 1 &&
            await dialog.getByPlaceholder(zhWf.transitionLabelPlaceholder, { exact: true }).count() === 1,
        );
        await dialog.getByRole("button", { name: zhMessages.common.cancel, exact: true }).click();
      }

      await shot(page, `${language}-${theme}-workflow-tab`);

      await context.close();
    }
  }

  // ===== Editor workflow UX: add, reorder, and connect a custom column =====
  const editorContext = await newSessionContext("en", "light", { width: 1920, height: 1080 });
  const editorPage = await editorContext.newPage();
  editorPage.on("pageerror", (error) => failures.push(`pageerror editor: ${error.message}`));
  await editorPage.goto(`${base}/projects/${projectUuid}/dashboard?settings=workflow`, { waitUntil: "load" });
  await editorPage.waitForFunction(() => /template|inherit/i.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {});

  // Materialize the project override through the editor UI. Cold PGlite-backed
  // dev servers can spend several seconds compiling and then hydrating the tab,
  // so wait for either the inherited-mode customize action or the already-editable
  // add action instead of treating first paint as editor readiness.
  const customize = editorPage.getByRole("button", { name: enMessages.projectSettings.workflow.customizeProject, exact: true });
  const addButton = editorPage.getByRole("button", { name: enMessages.projectSettings.workflow.addStatus, exact: true }).first();
  await poll("workflow editor readiness", async () => {
    if (await customize.isVisible().catch(() => false)) return "customize";
    if (await addButton.isVisible().catch(() => false)) return "add";
    return null;
  }, 30000);
  if (await customize.isVisible().catch(() => false)) {
    await customize.click();
    await editorPage.waitForFunction(
      (needle) => document.body.innerText.includes(needle),
      enMessages.projectSettings.workflow.modeOverride,
      { timeout: 15000 },
    ).catch(() => {});
  }

  // Add the Reopened status through the real dialog (localized placeholders).
  await poll("add-column control readiness", async () => {
    if (!(await addButton.isVisible().catch(() => false))) return null;
    return (await addButton.isEnabled().catch(() => false)) ? true : null;
  }, 15000);
  check("add-column control is visible to the editor", await addButton.isVisible().catch(() => false));
  await addButton.click();
  const statusDialog = editorPage.getByRole("dialog");
  await statusDialog.waitFor({ state: "visible", timeout: 8000 });
  const keyPlaceholder = await statusDialog.getByPlaceholder(enMessages.projectSettings.workflow.statusKeyPlaceholder, { exact: true }).getAttribute("placeholder");
  const labelPlaceholder = await statusDialog.getByPlaceholder(enMessages.projectSettings.workflow.statusLabelPlaceholder, { exact: true }).getAttribute("placeholder");
  check("status key placeholder is localized in English", keyPlaceholder === enMessages.projectSettings.workflow.statusKeyPlaceholder);
  check("status label placeholder is localized in English", labelPlaceholder === enMessages.projectSettings.workflow.statusLabelPlaceholder);
  await statusDialog.getByPlaceholder(enMessages.projectSettings.workflow.statusKeyPlaceholder, { exact: true }).fill("reopened");
  await statusDialog.getByPlaceholder(enMessages.projectSettings.workflow.statusLabelPlaceholder, { exact: true }).fill("Reopened");
  await shot(editorPage, "en-light-add-column-form");
  await statusDialog.getByRole("button", { name: enMessages.common.save, exact: true }).click();
  await editorPage.getByTestId("workflow-status-row-reopened").waitFor({ state: "visible", timeout: 10000 });
  check("editor adds the custom 'Reopened' status row", true);

  // Reorder through the row controls and verify the order really changed.
  const beforeReorder = await workflowRowKeys(editorPage);
  const reopenedIndexBefore = beforeReorder.indexOf("reopened");
  const reopenedRow = editorPage.getByTestId("workflow-status-row-reopened");
  await reopenedRow.getByLabel(enMessages.projectSettings.workflow.moveUp, { exact: true }).click();
  await poll("workflow editor reorder", async () => {
    const keys = await workflowRowKeys(editorPage);
    return keys.indexOf("reopened") < reopenedIndexBefore ? keys : null;
  });
  const afterReorder = await workflowRowKeys(editorPage);
  check(
    `editor reorder moves 'reopened' from index ${reopenedIndexBefore} to ${afterReorder.indexOf("reopened")}`,
    afterReorder.indexOf("reopened") >= 0 && afterReorder.indexOf("reopened") < reopenedIndexBefore,
  );

  // Connect to_verify -> Reopened -> in_progress through the directed-edge editor.
  await addTransitionThroughEditor(editorPage, {
    fromLabel: enMessages.status.toVerify,
    toLabel: "Reopened",
    key: "enter_reopened",
    label: "Reopen",
  });
  check("editor connects to_verify -> Reopened", true);
  await addTransitionThroughEditor(editorPage, {
    fromLabel: "Reopened",
    toLabel: enMessages.status.inProgress,
    key: "resume_work",
    label: "Resume work",
  });
  check("editor connects Reopened -> in_progress", true);
  await shot(editorPage, "en-light-workflow-editor-reordered-connected");

  // Agent-handoff mode makes non-final inherit edges executable by bound agents;
  // configure it through the same project workflow API the UI uses.
  const automationResult = await api(`/api/projects/${projectUuid}/workflow/override`, {
    method: "PUT",
    cookie: login.cookie,
    body: { automationMode: "agent_handoff", automationMaxConsecutive: 8 },
  });
  apiData("project workflow automation set to agent_handoff", automationResult);

  // Bind an offline primary and online backup to the Reopened column. Binding
  // writes are configuration fixtures; the browser assertions below verify the
  // actual user-facing display and the wake behavior they cause.
  let workflow = await getWorkflow();
  const reopenedStatus = statusByKey(workflow, "reopened");
  await configureStatusBinding(reopenedStatus.uuid, {
    primaryAgentUuid: primaryAgent.uuid,
    primaryAgentInstanceUuid: null,
    backupAgentUuid: backupAgent.uuid,
    backupAgentInstanceUuid: null,
    instructions: "Triage the reopened work and resume implementation.",
    enabled: true,
  });

  // ===== Browser drag/drop: valid path into Reopened, wake, and onward agent move =====
  await editorPage.goto(`${base}/projects/${projectUuid}/tasks`, { waitUntil: "load" });
  await editorPage.waitForTimeout(1400);
  const reopenedHeading = editorPage.getByRole("heading", { name: "Reopened", exact: true });
  check("custom 'Reopened' column appears on the board after UI creation", await reopenedHeading.isVisible().catch(() => false));

  const bindingInfo = await editorPage.getByTestId("column-binding-reopened").evaluate((element) => ({
    text: element.textContent ?? "",
    titles: [...element.querySelectorAll("[title]")].map((node) => node.getAttribute("title") ?? ""),
  })).catch(() => ({ text: "", titles: [] }));
  check("Reopened column renders bound-agent indicator", bindingInfo.titles.length > 0);
  check(
    "Reopened column displays primary as offline",
    bindingInfo.titles.some((title) => title.includes(primaryAgent.name) && title.includes(enMessages.workflowBoard.agentOffline)),
  );
  check(
    "Reopened column displays backup as online",
    bindingInfo.titles.some((title) => title.includes(backupAgent.name) && title.includes(enMessages.workflowBoard.agentOnline)),
  );
  await shot(editorPage, "en-light-board-with-binding");

  const validTaskUuid = taskUuidByTitle.get(validDragTitle);
  await dragTaskToColumn(editorPage, validDragTitle, "in_progress");
  await waitTaskInColumn(editorPage, validDragTitle, "in_progress");
  check("pointer drag moves task To Do -> In Progress", true);

  await dragTaskToColumn(editorPage, validDragTitle, "to_verify");
  await waitTaskInColumn(editorPage, validDragTitle, "to_verify");
  check("pointer drag moves task In Progress -> To Verify", true);

  await dragTaskToColumn(editorPage, validDragTitle, "reopened");
  await waitTaskInColumn(editorPage, validDragTitle, "reopened");
  check("pointer drag drops task into custom Reopened column", true);
  await shot(editorPage, "en-light-dragged-into-reopened");

  const backupNotification = await poll("backup workflow-status notification", async () => {
    const rows = await notificationsFor(backupAgent);
    return rows.find((row) => row.action === "workflow_status_entered" && row.entityUuid === validTaskUuid) ?? null;
  }, 12000);
  check("offline-primary fallback notifies the online backup agent", Boolean(backupNotification));
  check("backup wake notification includes column instructions", backupNotification.message.includes("Triage the reopened work"));

  const primaryNotification = await poll("primary workflow-status notification", async () => {
    const rows = await notificationsFor(primaryAgent);
    return rows.find((row) => row.action === "workflow_status_entered" && row.entityUuid === validTaskUuid) ?? null;
  }, 12000);
  check("hard offline primary still receives notify-only notification", Boolean(primaryNotification));

  const backupTurns = await poll("backup pending workflow wake turn", async () => {
    const rows = await pendingTurnsFor(backupAgent, backupConnection.uuid);
    return rows.length > 0 ? rows : null;
  }, 12000);
  check("browser drag into Reopened creates a backup daemon wake turn", backupTurns.length > 0);

  workflow = await getWorkflow();
  const inProgressStatus = statusByKey(workflow, "in_progress");
  const agentMove = await transitionAsAgent(backupAgent, validTaskUuid, inProgressStatus.uuid);
  check("backup agent is authorized to move onward through Reopened -> in_progress", agentMove.toWorkflowStatusUuid === inProgressStatus.uuid);
  await editorPage.goto(`${base}/projects/${projectUuid}/tasks`, { waitUntil: "load" });
  await waitTaskInColumn(editorPage, validDragTitle, "in_progress");
  check("board reflects the backup agent's onward graph transition", true);
  await shot(editorPage, "en-light-backup-agent-onward-transition");

  // ===== Invalid drag: localized error and reversion (English) =====
  await dragTaskToColumn(editorPage, invalidEnTitle, "done");
  const invalidEnText = enMessages.workflowBoard.invalidTransition
    .replace("{from}", enMessages.status.todo)
    .replace("{to}", enMessages.status.done);
  await editorPage.getByText(invalidEnText, { exact: false }).first().waitFor({ state: "visible", timeout: 8000 });
  await waitTaskInColumn(editorPage, invalidEnTitle, "todo");
  await waitTaskNotInColumn(editorPage, invalidEnTitle, "done");
  check("invalid English drag shows localized error and reverts to the source column", true);
  await shot(editorPage, "en-light-invalid-drag-reverted");
  await editorContext.close();

  // Chinese + dark after the customized graph: the same invalid drop must use
  // the localized workflow error and leave the task in the source column.
  {
    const context = await newSessionContext("zh", "dark", { width: 1920, height: 1080 });
    const page = await context.newPage();
    page.on("pageerror", (error) => failures.push(`pageerror zh invalid: ${error.message}`));
    await page.goto(`${base}/projects/${projectUuid}/tasks`, { waitUntil: "load" });
    await page.waitForTimeout(1400);
    await waitTaskInColumn(page, invalidZhTitle, "todo");
    await dragTaskToColumn(page, invalidZhTitle, "done");
    const invalidZhText = zhMessages.workflowBoard.invalidTransition
      .replace("{from}", zhMessages.status.todo)
      .replace("{to}", zhMessages.status.done);
    const invalidZhVisible = await page.getByText(invalidZhText, { exact: false }).first()
      .waitFor({ state: "visible", timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (!invalidZhVisible) {
      await shot(page, "zh-dark-invalid-drag-missing-error");
      const body = await page.locator("body").innerText();
      console.error("zh invalid-drag diagnostic body excerpt:", body.slice(Math.max(0, body.indexOf(invalidZhTitle) - 500), body.indexOf(invalidZhTitle) + 1500));
      console.error("zh invalid-drag expected text:", invalidZhText);
    }
    check("invalid Chinese drag localized error is visible", invalidZhVisible);
    await waitTaskInColumn(page, invalidZhTitle, "todo");
    await waitTaskNotInColumn(page, invalidZhTitle, "done");
    check("invalid Chinese drag shows localized error and reverts to the source column", true);
    await shot(page, "zh-dark-invalid-drag-reverted");
    await context.close();
  }

  // ===== Automation-paused visible/recoverable state =====
  // The loop itself is generated through real workflow APIs; the browser proof is
  // intentionally scoped to the user-visible paused banner and editor recovery.
  for (const [key, label, sortOrder] of [["cycle_a", "Cycle A", 10], ["cycle_b", "Cycle B", 11]]) {
    const created = await api(`/api/projects/${projectUuid}/workflow/statuses`, {
      method: "POST",
      cookie: login.cookie,
      body: {
        key,
        label,
        sortOrder,
        lifecycleCategory: "in_progress",
        enterCoreStatus: "in_progress",
      },
    });
    apiData(`cycle status '${key}' created`, created);
  }
  const cycleGraph = await api(`/api/projects/${projectUuid}/workflow/transitions`, {
    method: "PUT",
    cookie: login.cookie,
    body: {
      transitions: [
        { key: "start", fromStatusKey: "todo", toStatusKey: "in_progress" },
        { key: "submit", fromStatusKey: "in_progress", toStatusKey: "to_verify" },
        { key: "verify", fromStatusKey: "to_verify", toStatusKey: "done" },
        { key: "reopen", fromStatusKey: "to_verify", toStatusKey: "in_progress" },
        { key: "enter_reopened", fromStatusKey: "to_verify", toStatusKey: "reopened" },
        { key: "resume_work", fromStatusKey: "reopened", toStatusKey: "in_progress" },
        { key: "enter_cycle_a", fromStatusKey: "in_progress", toStatusKey: "cycle_a" },
        { key: "cycle_a_to_b", fromStatusKey: "cycle_a", toStatusKey: "cycle_b", automationPolicy: "agent_allowed" },
        { key: "cycle_b_to_a", fromStatusKey: "cycle_b", toStatusKey: "cycle_a", automationPolicy: "agent_allowed" },
      ],
    },
  });
  apiData("cycle transition graph configured", cycleGraph);
  const budgetResult = await api(`/api/projects/${projectUuid}/workflow/override`, {
    method: "PUT",
    cookie: login.cookie,
    body: { automationMode: "agent_handoff", automationMaxConsecutive: 2 },
  });
  apiData("automation loop budget configured", budgetResult);

  workflow = await getWorkflow();
  const cycleA = statusByKey(workflow, "cycle_a");
  const cycleB = statusByKey(workflow, "cycle_b");
  await configureStatusBinding(cycleA.uuid, {
    primaryAgentUuid: loopAgent.uuid,
    primaryAgentInstanceUuid: null,
    backupAgentUuid: null,
    backupAgentInstanceUuid: null,
    instructions: "Cycle A work",
    enabled: true,
  });
  await configureStatusBinding(cycleB.uuid, {
    primaryAgentUuid: loopAgent.uuid,
    primaryAgentInstanceUuid: null,
    backupAgentUuid: null,
    backupAgentInstanceUuid: null,
    instructions: "Cycle B work",
    enabled: true,
  });

  const pausedTaskUuid = taskUuidByTitle.get(pausedTitle);
  await transitionAsUser(pausedTaskUuid, statusByKey(workflow, "in_progress").uuid);
  await transitionAsUser(pausedTaskUuid, cycleA.uuid);
  const firstLoopMove = await transitionAsAgent(loopAgent, pausedTaskUuid, cycleB.uuid);
  check("first automated loop transition succeeds before the budget", firstLoopMove.automation.consecutiveAutomatedCount === 1);
  const pausingLoopMove = await transitionAsAgent(loopAgent, pausedTaskUuid, cycleA.uuid);
  check(
    "second automated loop transition reaches the budget and pauses automation",
    pausingLoopMove.automation.consecutiveAutomatedCount === 2 && pausingLoopMove.automation.paused === true,
  );

  {
    const context = await newSessionContext("en", "light", { width: 1440, height: 1000 });
    const page = await context.newPage();
    page.on("pageerror", (error) => failures.push(`pageerror paused: ${error.message}`));
    await page.goto(`${base}/projects/${projectUuid}/tasks`, { waitUntil: "load" });
    await page.waitForTimeout(1500);
    await waitTaskInColumn(page, pausedTitle, "cycle_a");
    const pausedBadge = page.getByText(enMessages.workflowBoard.automationPausedBadge, { exact: true }).first();
    check("paused automation badge is visible on the board task card", await pausedBadge.isVisible().catch(() => false));

    await page.locator(`[data-rfd-draggable-id]:has-text("${pausedTitle}")`).first().click();
    const banner = page.getByTestId("automation-paused-banner");
    await banner.waitFor({ state: "visible", timeout: 10000 });
    check("task detail shows the automation-paused explanation banner", true);
    await shot(page, "en-light-automation-paused-banner");

    await banner.getByRole("button", { name: enMessages.taskWorkflow.resumeAutomation, exact: true }).click();
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="automation-paused-banner"]'),
      null,
      { timeout: 10000 },
    );
    check("editor resume control recovers the paused automation state", true);
    await shot(page, "en-light-automation-resumed");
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
  await backupStream.close().catch(() => {});
  await browser.close();
}

if (failures.length > 0) {
  console.error("Browser page errors:\n" + failures.join("\n"));
  process.exit(1);
}
console.log(`workflow browser verification: ${checks} checks passed`);
