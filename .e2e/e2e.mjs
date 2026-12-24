/**
 * E2E verification for task 3599f971 (AC e1dc98b0) — Pixel Workspace surfaces.
 *
 * E2E kiểm chứng cho task 3599f971 (AC e1dc98b0) — các bề mặt Pixel Workspace.
 * Runs against a self-hosted PGlite (default port 5435) + `next dev`
 * (default port 8638) with a minted legacy user_session JWT cookie.
 * Checklist (round-2 review 7f3731e4 coverage requirements):
 *  - global grid /workspace: TWO populated project tiles (Alpha + Gamma),
 *    empty project omitted, tiles non-interactive, legacy copy absent
 *  - project page /projects/<A>/workspace: h1 + worker badge, canvas render,
 *    PROJECT nav shown (project context resolved, not the global sidebar)
 *  - presence popover OPENED on the project page before asserting the legacy
 *    "Open pixel workspace" action is gone
 *  - polling picks up work start (sessionless flip 2→3) and stop (3→2)
 *  - product-semantics stop: PATCH /api/sessions/<uuid> {status:'closed'} →
 *    checkoutAt set, worker STILL visible (sessionless in_progress task),
 *    then PATCH /api/tasks/<uuid> {status:'to_verify'} → worker drops
 *  - error state: Next-Action POST aborted → error card + Retry
 *  - light AND dark themes for grid, project page, empty project and error
 *    state, with screenshots as evidence
 *  - mobile 390px: grid + project page fit the viewport (no overflow)
 * All ports/paths are env-overridable (E2E_DB_PORT, E2E_WEB_PORT,
 * E2E_PLAYWRIGHT_CORE, E2E_CHROME_PATH) — no machine-specific hardcoding.
 * Screenshots land in .e2e/ as evidence. Exits non-zero on any failure.
 */
/* eslint-disable no-console */
import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const require = createRequire(import.meta.url);
const E2E_DIR = fileURLToPath(new URL(".", import.meta.url));

// ── Portable Playwright-core resolution ────────────────────────────────────
// Order: $E2E_PLAYWRIGHT_CORE → repo node_modules → newest ~/.npm/_npx cache.
function resolvePlaywrightCore() {
  const candidates = [];
  if (process.env.E2E_PLAYWRIGHT_CORE) candidates.push(process.env.E2E_PLAYWRIGHT_CORE);
  candidates.push(join(E2E_DIR, "..", "node_modules", "playwright-core"));
  const npxRoot = join(homedir(), ".npm", "_npx");
  if (existsSync(npxRoot)) {
    for (const entry of readdirSync(npxRoot)) {
      candidates.push(join(npxRoot, entry, "node_modules", "playwright-core"));
    }
  }
  let best = null;
  let bestMtime = -1;
  for (const dir of candidates) {
    const pkg = join(dir, "package.json");
    if (!existsSync(pkg)) continue;
    const mtime = statSync(pkg).mtimeMs;
    if (mtime > bestMtime) {
      bestMtime = mtime;
      best = dir;
    }
  }
  if (!best) {
    throw new Error(
      "playwright-core not found. Set E2E_PLAYWRIGHT_CORE to its directory.",
    );
  }
  return require(best);
}

// ── Portable Chromium resolution ───────────────────────────────────────────
// Order: $E2E_CHROME_PATH → newest chromium-* under ~/.cache/ms-playwright
// (chrome-linux64/chrome, then chrome-linux/chrome; falls back to
// chromium_headless_shell-* which also works headless).
function resolveChromePath() {
  if (process.env.E2E_CHROME_PATH) return process.env.E2E_CHROME_PATH;
  const root = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(root)) {
    throw new Error(
      "No ~/.cache/ms-playwright. Set E2E_CHROME_PATH to a Chromium binary.",
    );
  }
  const dirs = readdirSync(root)
    .filter((d) => /^(chromium|chromium_headless_shell)-/.test(d))
    .sort((a, b) => {
      const na = parseInt(a.split("-")[1], 10) || 0;
      const nb = parseInt(b.split("-")[1], 10) || 0;
      return nb - na; // newest revision first
    });
  for (const d of dirs) {
    for (const rel of ["chrome-linux64/chrome", "chrome-linux/chrome", "chrome-linux64/headless_shell"]) {
      const p = join(root, d, rel);
      if (existsSync(p)) return p;
    }
  }
  throw new Error(`No Chromium binary under ${root}. Set E2E_CHROME_PATH.`);
}

const { chromium } = resolvePlaywrightCore();
const CHROME_PATH = resolveChromePath();

const DB_PORT = Number(process.env.E2E_DB_PORT || 5435);
const WEB_PORT = Number(process.env.E2E_WEB_PORT || 8638);
const BASE = process.env.E2E_BASE_URL || `http://localhost:${WEB_PORT}`;

// Seed UUIDs — must match .e2e/seed.sql. All valid hex: the dashboard layout
// extracts the project UUID with /^\/projects\/([a-f0-9-]{36})(\/|$)/, so
// non-hex seeds would render the GLOBAL sidebar instead of project context.
const PROJECT_A = "b0000000-0000-0000-0000-000000000001"; // populated (2 workers)
const PROJECT_EMPTY = "b0000000-0000-0000-0000-000000000002"; // omitted from grid
const TASK_SESSION = "d0000000-0000-0000-0000-000000000001"; // Alpha, session-based
const TASK_TOGGLE = "d0000000-0000-0000-0000-000000000003"; // polling start/stop
const TASK_GAMMA = "d0000000-0000-0000-0000-000000000004"; // Project C worker
const AGENT_GAMMA = "a0000000-0000-0000-0000-000000000003";
const SESSION_ALPHA = "f0000000-0000-0000-0000-000000000001";

const db = new pg.Client({
  host: "127.0.0.1",
  port: DB_PORT,
  user: "postgres",
  password: "postgres",
  database: "postgres",
  connectionTimeoutMillis: 8000,
});

const token = readFileSync(join(E2E_DIR, "jwt.txt"), "utf8").trim();

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

/**
 * Wait for a copy string with transient-failure recovery.
 * Chờ chuỗi copy có khôi phục khi lỗi nhất thời.
 *
 * next-dev occasionally returns 500s on page/server-action loads under heavy
 * concurrent load (compile contention + the PGlite pool serializes queries).
 * usePolledAction then renders the error card instead of the data/empty copy,
 * so a plain text wait can hang forever. Recovery: click Retry (re-polls the
 * action); if no error card is visible, reload the page.
 */
async function waitForCopyWithRecovery(page, copy, timeoutMs = 60_000, attempts = 3) {
  for (let attempt = 0; ; attempt++) {
    try {
      await page.getByText(copy).first().waitFor({ timeout: timeoutMs });
      return;
    } catch (err) {
      if (attempt >= attempts - 1) throw err;
      const errCard = page.getByText("Couldn't load the workspace. Please try again.").first();
      const retryBtn = page.getByRole("button", { name: "Retry" }).first();
      if (await errCard.isVisible().catch(() => false) && (await retryBtn.isVisible().catch(() => false))) {
        await retryBtn.click();
      } else {
        await page.reload({ waitUntil: "domcontentloaded" });
      }
    }
  }
}

/** PATCH a product REST endpoint with the minted JWT cookie. */
async function apiPatch(path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: `user_session=${token}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`PATCH ${path} → HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text;
}

/** Assert the sidebar resolved PROJECT context (project-scoped nav link). */
async function assertProjectNav(page, projectUuid, name) {
  const link = page.locator(`a[href="/projects/${projectUuid}/tasks"]`).first();
  const visible = await link.isVisible().catch(() => false);
  record(name, visible, visible ? "" : "project-scoped nav link not found");
}

async function main() {
  await db.connect();

  // --- reset seed state so the run is deterministic -----------------------
  await db.query(
    `UPDATE "Task" SET status = 'open', "assigneeType" = NULL, "assigneeUuid" = NULL, "updatedAt" = now() WHERE uuid = $1`,
    [TASK_TOGGLE],
  );
  await db.query(
    `UPDATE "Task" SET status = 'in_progress', "updatedAt" = now() WHERE uuid IN ($1, $2)`,
    [TASK_SESSION, TASK_GAMMA],
  );
  await db.query(
    `UPDATE "AgentSession" SET status = 'active', "lastActiveAt" = now(), "updatedAt" = now() WHERE uuid = $1`,
    [SESSION_ALPHA],
  );
  await db.query(
    `UPDATE "SessionTaskCheckin" SET "checkoutAt" = NULL WHERE "sessionUuid" = $1`,
    [SESSION_ALPHA],
  );

  const browser = await chromium.launch({ headless: true, executablePath: CHROME_PATH });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies([{ name: "user_session", value: token, url: BASE }]);
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(60_000);

  // Diagnostic instrumentation: capture client-side console/page errors and
  // failed requests so a stuck loading state can be attributed (hydration
  // error, failed chunk fetch, etc.) instead of surfacing as a bare timeout.
  const clientLog = [];
  const logClient = (line) => {
    clientLog.push(line);
    console.error(line);
  };
  page.on("console", (msg) => logClient(`[console.${msg.type()}] ${msg.text()}`));
  page.on("pageerror", (err) =>
    logClient(`[pageerror] ${err.stack || err.message || String(err)}`));
  page.on("requestfailed", (req) =>
    logClient(`[requestfailed] ${req.method()} ${req.url()} :: ${req.failure()?.errorText}`));

  // --- 1. global grid: two populated tiles, empty omitted ------------------
  await page.goto(`${BASE}/workspace`, { waitUntil: "domcontentloaded" });
  try {
    await page.locator('[data-testid="tile"]').first().waitFor({ timeout: 60_000 });
  } catch (err) {
    // Dump the rendered DOM + client log so the failure cause is diagnosable.
    writeFileSync(join(E2E_DIR, "timeout-debug.html"), await page.content());
    writeFileSync(join(E2E_DIR, "timeout-debug.log"), clientLog.join("\n"));
    console.error(`URL at timeout: ${page.url()}`);
    throw err;
  }
  await page.locator("h1", { hasText: "Pixel Workspace" }).first().waitFor();

  const tiles = page.locator('[data-testid="tile"]');
  const tileCount = await tiles.count();
  record("grid shows TWO populated project tiles", tileCount === 2, `tile count = ${tileCount}`);

  const gridText = await page.locator("body").innerText();
  record("grid shows Alpha tile with 2 workers", /E2E Alpha Project[\s\S]*?2 agents?/.test(gridText), "");
  record("grid shows Gamma tile with 1 worker", /E2E Gamma Project[\s\S]*?1 agent\b/.test(gridText), "");
  record("empty project omitted from grid", !gridText.includes("E2E Empty Project"), "");
  record("legacy popup copy absent on /workspace", !gridText.includes("Open pixel workspace"), "");

  // --- 2. tile non-interaction --------------------------------------------
  const alphaTile = tiles.filter({ hasText: "E2E Alpha Project" }).first();
  const tileHtml = await alphaTile.evaluate((el) => el.innerHTML);
  const hasInteractive = /<(a|button)\s|role=|tabindex=/i.test(tileHtml);
  record("tile DOM has no link/button/role/tabindex", !hasInteractive, "");
  const urlBefore = page.url();
  await alphaTile.click({ position: { x: 20, y: 20 } });
  await page.waitForTimeout(1500);
  record(
    "clicking tile does not navigate",
    page.url() === urlBefore && urlBefore.endsWith("/workspace"),
    `url = ${page.url()}`,
  );

  await page.screenshot({ path: ".e2e/evidence-polling-grid.png", fullPage: true });

  // --- 3. project workspace page: content + project nav --------------------
  await page.goto(`${BASE}/projects/${PROJECT_A}/workspace`, { waitUntil: "domcontentloaded" });
  await page.locator("h1", { hasText: "Pixel Workspace" }).first().waitFor({ timeout: 60_000 });
  await page.locator("text=2 agents").first().waitFor({ timeout: 30_000 });
  record("project page shows worker badge (2 agents)", true, "");
  const canvasCount = await page.locator("canvas").count();
  record("project page renders PixelCanvas", canvasCount >= 1, `canvas count = ${canvasCount}`);
  await assertProjectNav(page, PROJECT_A, "project nav shown on project workspace page");

  // --- 4. presence popover: OPEN it, then assert legacy action gone --------
  const trigger = page.getByRole("button", { name: "Online agents — open details" });
  await trigger.waitFor({ timeout: 15_000 });
  await trigger.click();
  // The popover body header is agentPresence.roster.popoverTitle ("Agents");
  // "Online agents" is only the trigger's aria-label, so wait on the popover
  // content slot and the prominent "Open chat" action instead.
  const popover = page.locator('[data-slot="popover-content"]');
  await popover.waitFor({ timeout: 10_000 });
  await page.getByText("Open chat").first().waitFor({ timeout: 10_000 });
  const popoverText = await popover.innerText();
  record("presence popover opens on project page", popoverText.includes("Open chat"), "");
  record(
    "opened popover has NO 'Open pixel workspace' action",
    !popoverText.includes("Open pixel workspace"),
    "",
  );
  await page.screenshot({ path: ".e2e/evidence-popover-project.png", fullPage: true });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);

  // --- 5. polling: work starts (sessionless task flip) --------------------
  await db.query(
    `UPDATE "Task" SET status = 'in_progress', "assigneeType" = 'agent', "assigneeUuid" = $1, "updatedAt" = now() WHERE uuid = $2`,
    [AGENT_GAMMA, TASK_TOGGLE],
  );
  await page.locator("text=3 agents").first().waitFor({ timeout: 15_000 });
  record("polling picks up newly started work (2 → 3 workers)", true, "");
  await page.screenshot({ path: ".e2e/evidence-polling-start.png", fullPage: true });

  // --- 6. polling: work stops (task back to open) -------------------------
  await db.query(
    `UPDATE "Task" SET status = 'open', "assigneeType" = NULL, "assigneeUuid" = NULL, "updatedAt" = now() WHERE uuid = $1`,
    [TASK_TOGGLE],
  );
  await page.locator("text=2 agents").first().waitFor({ timeout: 15_000 });
  record("polling picks up stopped work (3 → 2 workers)", true, "");

  // --- 7. product-semantics stop via the real API --------------------------
  // Close the session through PATCH /api/sessions (batch checkout sets
  // checkoutAt). Semantics (collectActiveWorkers): the session worker drops
  // from the session query, but its in_progress agent-assigned task remains a
  // SESSIONLESS worker → count unchanged. Then transition the task out of
  // in_progress (to_verify) → worker finally drops.
  await apiPatch(`/api/sessions/${SESSION_ALPHA}`, { status: "closed" });
  const checkin = await db.query(
    `SELECT "checkoutAt" FROM "SessionTaskCheckin" WHERE "sessionUuid" = $1 AND "taskUuid" = $2`,
    [SESSION_ALPHA, TASK_SESSION],
  );
  const checkoutSet = checkin.rows.length > 0 && checkin.rows[0].checkoutAt !== null;
  record("session close via API sets checkin checkoutAt", checkoutSet, "");

  // Worker must STILL be visible (sessionless in_progress task). Give the
  // page at least two poll cycles (5s interval) before asserting.
  await page.waitForTimeout(11_000);
  const stillVisible =
    (await page.locator("text=2 agents").count()) > 0 &&
    (await page.locator("text=1 agent").count()) === 0;
  record("worker still visible after session close alone (sessionless)", stillVisible, "");

  await apiPatch(`/api/tasks/${TASK_SESSION}`, { status: "to_verify" });
  await page.locator("text=1 agent").first().waitFor({ timeout: 15_000 });
  record("worker drops after task moves to to_verify (2 → 1)", true, "");
  await page.screenshot({ path: ".e2e/evidence-polling-stop.png", fullPage: true });

  // Restore state for later sections (cleanup, not part of the claims above).
  await apiPatch(`/api/sessions/${SESSION_ALPHA}`, { status: "active" });
  await db.query(
    `UPDATE "SessionTaskCheckin" SET "checkoutAt" = NULL WHERE "sessionUuid" = $1`,
    [SESSION_ALPHA],
  );
  await db.query(
    `UPDATE "Task" SET status = 'in_progress', "updatedAt" = now() WHERE uuid = $1`,
    [TASK_SESSION],
  );

  // --- 8. error state: abort the workers server action ---------------------
  // The project page fetches workers through a Next.js SERVER ACTION (POST
  // with a Next-Action header), not a REST URL — so abort on the header.
  const errCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await errCtx.addCookies([{ name: "user_session", value: token, url: BASE }]);
  const errPage = await errCtx.newPage();
  await errPage.route("**/*", (route) => {
    const req = route.request();
    if (req.method() === "POST" && req.headers()["next-action"]) {
      return route.abort();
    }
    return route.continue();
  });
  await errPage.goto(`${BASE}/projects/${PROJECT_A}/workspace`, { waitUntil: "domcontentloaded" });
  await errPage
    .getByText("Couldn't load the workspace. Please try again.")
    .first()
    .waitFor({ timeout: 30_000 });
  record("error state renders loadError copy when action fails", true, "");
  const retryVisible = await errPage.getByRole("button", { name: "Retry" }).first().isVisible();
  record("error state offers Retry button", retryVisible, "");
  await errPage.screenshot({ path: ".e2e/evidence-error.png", fullPage: true });
  await errCtx.close();

  // --- 9. empty project page ------------------------------------------------
  await page.goto(`${BASE}/projects/${PROJECT_EMPTY}/workspace`, { waitUntil: "domcontentloaded" });
  await waitForCopyWithRecovery(page, "No active workers right now.");
  record("empty project page shows empty-state copy", true, "");

  // NOTE: browser stays open — sections 10 (theme loop) and 11 (mobile)
  // open additional contexts from it; it is closed after section 11.

  // --- 10. themes: grid + project + empty + error, light AND dark ----------
  for (const theme of ["dark", "light"]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addInitScript((t) => {
      try {
        window.localStorage.setItem("chorus-theme", t);
      } catch {}
    }, theme);
    await ctx.addCookies([{ name: "user_session", value: token, url: BASE }]);

    // global grid
    const gPage = await ctx.newPage();
    await gPage.goto(`${BASE}/workspace`, { waitUntil: "domcontentloaded" });
    await gPage.locator('[data-testid="tile"]').first().waitFor({ timeout: 60_000 });
    await gPage.waitForTimeout(1000);
    const gCls = await gPage.evaluate(() => document.documentElement.className);
    record(`theme '${theme}' applied on grid (html class)`, gCls.includes(theme), `class = "${gCls}"`);
    await gPage.screenshot({ path: `.e2e/evidence-grid-${theme}.png`, fullPage: true });

    // project page (populated) — canvas top bar must follow the theme
    const pPage = await ctx.newPage();
    await pPage.goto(`${BASE}/projects/${PROJECT_A}/workspace`, { waitUntil: "domcontentloaded" });
    await pPage.locator("h1", { hasText: "Pixel Workspace" }).first().waitFor({ timeout: 60_000 });
    await pPage.locator("canvas").first().waitFor({ timeout: 30_000 });
    await pPage.waitForTimeout(1500);
    await pPage.screenshot({ path: `.e2e/evidence-project-${theme}.png`, fullPage: true });

    // empty project page
    const ePage = await ctx.newPage();
    await ePage.goto(`${BASE}/projects/${PROJECT_EMPTY}/workspace`, { waitUntil: "domcontentloaded" });
    await waitForCopyWithRecovery(ePage, "No active workers right now.");
    await ePage.screenshot({ path: `.e2e/evidence-empty-${theme}.png`, fullPage: true });

    // error state
    const xPage = await ctx.newPage();
    await xPage.route("**/*", (route) => {
      const req = route.request();
      if (req.method() === "POST" && req.headers()["next-action"]) return route.abort();
      return route.continue();
    });
    await xPage.goto(`${BASE}/projects/${PROJECT_A}/workspace`, { waitUntil: "domcontentloaded" });
    // Error-state copy: recoverable wait — dev-server transients (Fast Refresh
    // churn, aborted POSTs re-dispatched late) can delay the first render. The
    // route stays registered across reloads so POSTs keep aborting.
    const errorCopy = xPage.getByText("Couldn't load the workspace. Please try again.").first();
    for (let attempt = 0; ; attempt++) {
      try {
        await errorCopy.waitFor({ timeout: 60_000 });
        break;
      } catch (err) {
        if (attempt >= 2) throw err;
        await xPage.reload({ waitUntil: "domcontentloaded" });
      }
    }
    await xPage.screenshot({ path: `.e2e/evidence-error-${theme}.png`, fullPage: true });

    await ctx.close();
  }

  // --- 11. mobile 390px: grid + project page fit ---------------------------
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await mobile.addCookies([{ name: "user_session", value: token, url: BASE }]);
  const mPage = await mobile.newPage();
  await mPage.goto(`${BASE}/workspace`, { waitUntil: "domcontentloaded" });
  await mPage.locator('[data-testid="tile"]').first().waitFor({ timeout: 60_000 });
  const mTileBox = await mPage.locator('[data-testid="tile"]').first().boundingBox();
  record(
    "mobile 390px: grid tile rendered within viewport",
    mTileBox !== null && mTileBox.width <= 390,
    mTileBox ? `width = ${Math.round(mTileBox.width)}px` : "no box",
  );
  const gridOverflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  );
  record("mobile 390px: grid does not overflow", gridOverflow, "");
  await mPage.screenshot({ path: ".e2e/evidence-mobile.png", fullPage: true });

  await mPage.goto(`${BASE}/projects/${PROJECT_A}/workspace`, { waitUntil: "domcontentloaded" });
  await mPage.locator("h1", { hasText: "Pixel Workspace" }).first().waitFor({ timeout: 60_000 });
  await mPage.waitForTimeout(1500);
  const projOverflow = await mPage.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  );
  record("mobile 390px: project workspace does not overflow", projOverflow, "");
  await mobile.close();

  await browser.close();
  await db.end();

  const failed = results.filter((r) => !r.ok);
  const summary = {
    total: results.length,
    passed: results.length - failed.length,
    failed: failed.length,
    results,
  };
  writeFileSync(".e2e/e2e-results.json", JSON.stringify(summary, null, 2));
  console.log(`\n${summary.passed}/${summary.total} checks passed`);
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error("E2E crashed:", err);
  process.exit(2);
});