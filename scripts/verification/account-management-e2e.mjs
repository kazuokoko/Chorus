#!/usr/bin/env node
// End-to-end verification of the Superadmin unified account-management feature.
//
// Destructive fixtures are restricted to an explicitly isolated disposable
// stack (fresh PGlite database + app on non-shared ports). Never point this at
// a live dev environment: the guards below refuse shared dev ports.
//
// Required environment:
//   ACCOUNT_MGMT_TEST_ISOLATED=1
//   ACCOUNT_MGMT_TEST_URL              app base URL (localhost only, port != 8637)
//   ACCOUNT_MGMT_TEST_DATABASE_URL     disposable DB URL (localhost, port not 5433/5435)
//   ACCOUNT_MGMT_TEST_ADMIN_EMAIL      Superadmin email (SUPER_ADMIN_EMAIL)
//   ACCOUNT_MGMT_TEST_ADMIN_PASSWORD   Superadmin password matching the env bcrypt hash
// This script is a CLI verification harness: its console PASS/summary output
// IS its evidence stream, so no-console is intentionally disabled file-wide.
/* eslint-disable no-console */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import pg from "pg";

const base = process.env.ACCOUNT_MGMT_TEST_URL;
const database = process.env.ACCOUNT_MGMT_TEST_DATABASE_URL;
if (process.env.ACCOUNT_MGMT_TEST_ISOLATED !== "1" || !base || !database) {
  throw new Error("Set ACCOUNT_MGMT_TEST_ISOLATED=1, ACCOUNT_MGMT_TEST_URL and ACCOUNT_MGMT_TEST_DATABASE_URL for a disposable stack.");
}
const app = new URL(base), dbUrl = new URL(database);
assert(["localhost", "127.0.0.1"].includes(app.hostname) && app.port !== "8637", "Refusing normal application port or nonlocal app");
assert(["localhost", "127.0.0.1"].includes(dbUrl.hostname) && !["5433", "5435"].includes(dbUrl.port), "Refusing shared dev database port");
assert(process.env.ACCOUNT_MGMT_TEST_ADMIN_EMAIL && process.env.ACCOUNT_MGMT_TEST_ADMIN_PASSWORD, "Explicit test administrator credentials required");

const db = new pg.Client({ connectionString: database });
const password = "e2e-acm-password-123";
const newActivePassword = "e2e-acm-rotated-456";
const suffix = Date.now().toString(36);
let checks = 0;
function check(label, condition) { assert(condition, label); checks++; console.log(`PASS ${label}`); }

async function api(path, { method = "GET", body, cookie, key, headers: extraHeaders } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...extraHeaders,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, (Number(response.headers.get("retry-after")) || 60) * 1000 + 100));
    return api(path, { method, body, cookie, key, headers: extraHeaders });
  }
  const json = await response.json();
  const cookies = response.headers.getSetCookie?.() ?? [];
  return {
    status: response.status,
    json,
    cookie: cookies.map((value) => value.split(";")[0]).join("; "),
    noStore: response.headers.get("cache-control") === "no-store",
    noReferrer: response.headers.get("referrer-policy") === "no-referrer",
  };
}
function token(link) { return new URL(link.url, base).searchParams.get("token"); }
async function accept(link) { return api("/api/auth/local/accept", { method: "POST", body: { token: token(link), password } }); }
async function acceptWith(link, pw) { return api("/api/auth/local/accept", { method: "POST", body: { token: token(link), password: pw } }); }
async function login(companyUuid, identifier) {
  const result = await api("/api/auth/local/login", { method: "POST", body: { companyUuid, identifier, password } });
  check("tenant-bound local login", result.status === 200 && result.cookie.includes("user_session="));
  return result;
}
async function loginExpect(companyUuid, identifier, pw) {
  const result = await api("/api/auth/local/login", { method: "POST", body: { companyUuid, identifier, password: pw } });
  check("tenant-bound local login (rotated password)", result.status === 200 && result.cookie.includes("user_session="));
  return result;
}
async function loginRaw(companyUuid, identifier, pw) {
  return api("/api/auth/local/login", { method: "POST", body: { companyUuid, identifier, password: pw } });
}

try {
  await db.connect();

  // --- 1. Superadmin authentication -------------------------------------
  const admin = await api("/api/admin/login", { method: "POST", body: { email: process.env.ACCOUNT_MGMT_TEST_ADMIN_EMAIL, password: process.env.ACCOUNT_MGMT_TEST_ADMIN_PASSWORD } });
  check("Superadmin authentication issues admin_session cookie", admin.status === 200 && admin.cookie.includes("admin_session="));
  const adminCookie = admin.cookie;
  const aUuid = admin.json.data?.redirectTo === "/admin" ? null : null; // redirectTo shape sanity only
  check("Superadmin login redirects to /admin", admin.json.data?.redirectTo === "/admin");
  const badAdmin = await api("/api/admin/login", { method: "POST", body: { email: process.env.ACCOUNT_MGMT_TEST_ADMIN_EMAIL, password: "wrong-password-xyz" } });
  check("Superadmin wrong password rejected 401", badAdmin.status === 401);
  void aUuid;

  // --- 2. Two disposable companies via atomic bootstrap -----------------
  async function bootstrap(name) {
    const username = `root-${name}-${suffix}`;
    const result = await api("/api/admin/companies/local", { method: "POST", cookie: adminCookie, body: { name: `acm-e2e-${suffix}-${name}`, initialAdmin: { username, email: `${username}@e2e.local` } } });
    check("atomic local workspace bootstrap", result.status === 200 && result.json.data.company.localAuthEnabled && !result.json.data.company.oidcEnabled);
    return result.json.data;
  }
  const a = await bootstrap("A"), b = await bootstrap("B");
  check("bootstrap returns copy-only single-use invite link", /^\/login\/local\/accept\?token=[A-Za-z0-9_-]{43}$/.test(a.credentialLink.url));
  check("initial invitation accepted", (await accept(a.credentialLink)).status === 200);
  check("invitation replay denied", (await accept(a.credentialLink)).status >= 400);
  const rootA = a.user, rootACookie = (await login(a.company.uuid, rootA.username)).cookie;
  check("initial admin login is a full (unrestricted) session", (await login(a.company.uuid, rootA.username)).json.data.passwordChangeRequired === false);

  // --- 3. Superadmin human CRUD: create local account in company A ------
  const createdA = await api(`/api/admin/companies/${a.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "local", username: `member-${suffix}`, email: `member-${suffix}@e2e.local`, name: "ACM Member" } });
  check("Superadmin creates local invited account", createdA.status === 200 && createdA.json.data.user.status === "invited" && createdA.json.data.user.kind === "local" && !!createdA.json.data.credentialLink);
  check("credential-issuing POST carries no-store + no-referrer", createdA.noStore && createdA.noReferrer);
  const memberUuid = createdA.json.data.user.uuid;
  const listLocal = await api(`/api/admin/companies/${a.company.uuid}/accounts/users?kind=local&pageSize=50`, { cookie: adminCookie });
  check("list accounts kind=local filter includes new member", listLocal.status === 200 && Array.isArray(listLocal.json.data) && listLocal.json.data.some((u) => u.uuid === memberUuid));
  check("account DTO exposes no secret fields", !JSON.stringify(listLocal.json.data).match(/passwordHash|tokenHash|"password"/i));

  // --- 4. Mixed-auth discovery: same username in second tenant ---------
  const dupB = await api(`/api/admin/companies/${b.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "local", username: `member-${suffix}`, email: `member-${suffix}@e2e-b.local` } });
  check("same username provisioned in second company", dupB.status === 200 && dupB.json.data.user.status === "invited");
  check("second-tenant invitation accepted", (await accept(dupB.json.data.credentialLink)).status === 200);
  const discovery = await api("/api/auth/identify", { method: "POST", body: { identifier: `member-${suffix}` } });
  check("identify discovers both local tenants (multi_role)", discovery.json.data.type === "multi_role" && discovery.json.data.roles.filter((r) => r.kind === "local").length === 2);
  const memberBCookie = (await login(b.company.uuid, `member-${suffix}`)).cookie;
  check("second-tenant member session works", memberBCookie.includes("user_session="));
  check("cross-tenant login denied", (await loginRaw(b.company.uuid, rootA.username, password)).status === 401);

  // --- 5. OIDC provisioning behind auth-mode toggle ---------------------
  const authBefore = await api(`/api/admin/companies/${b.company.uuid}/auth-mode`, { cookie: adminCookie });
  check("auth-mode GET reflects bootstrap default (oidc off)", authBefore.status === 200 && authBefore.json.data.oidcEnabled === false);
  check("OIDC enable without issuer/clientId denied 400", (await api(`/api/admin/companies/${b.company.uuid}/auth-mode`, { method: "PATCH", cookie: adminCookie, body: { oidcEnabled: true } })).status === 400);
  const authPatch = await api(`/api/admin/companies/${b.company.uuid}/auth-mode`, { method: "PATCH", cookie: adminCookie, body: { oidcEnabled: true, oidcIssuer: "https://oidc.corp-e2e.example", oidcClientId: "chorus-e2e-client" } });
  check("auth-mode PATCH enables OIDC with issuer+clientId", authPatch.status === 200 && authPatch.json.data.oidcEnabled === true && authPatch.json.data.localAuthEnabled === true);
  const oidcAccount = await api(`/api/admin/companies/${b.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "oidc", email: `oidc-${suffix}@corp.example` } });
  check("OIDC account pre-provisioned as active placeholder", oidcAccount.status === 200 && oidcAccount.json.data.user.kind === "oidc" && oidcAccount.json.data.user.status === "active" && oidcAccount.json.data.user.preprovisioned === true);
  check("OIDC provisioning returns no credential link", !oidcAccount.json.data.credentialLink);
  check("duplicate OIDC email denied 409", (await api(`/api/admin/companies/${b.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "oidc", email: `oidc-${suffix}@corp.example` } })).status === 409);
  const oidcEdit = await api(`/api/admin/companies/${b.company.uuid}/accounts/users/${oidcAccount.json.data.user.uuid}`, { method: "PATCH", cookie: adminCookie, body: { email: `changed-${suffix}@corp.example` } });
  check("OIDC identifier edit rejected", oidcEdit.status === 400);
  const renameLocal = await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${memberUuid}`, { method: "PATCH", cookie: adminCookie, body: { name: "ACM Member Renamed" } });
  check("local account display name editable", renameLocal.status === 200 && renameLocal.json.data.user.name === "ACM Member Renamed");
  const oidcNoCred = await api(`/api/admin/companies/${b.company.uuid}/accounts/users/${oidcAccount.json.data.user.uuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "reset" } });
  check("OIDC-only account has no Chorus credential (reset denied)", oidcNoCred.status === 400 && /Chorus credential/i.test(oidcNoCred.json.error?.message ?? JSON.stringify(oidcNoCred.json)));

  // --- 5b. Round-1 whole-Idea review blocker probes (B1/B2/B3) ----------
  // B1: the company profile surface must never mutate auth mode; only the
  // auth-mode writer may change it, and email domains stay editable there.
  // B1: bề mặt hồ sơ công ty không được phép thay đổi chế độ xác thực;
  // chỉ writer auth-mode được sửa, và tên miền email chỉnh được ở đó.
  const profileAuthLeak = await api(`/api/admin/companies/${b.company.uuid}`, { method: "PATCH", cookie: adminCookie, body: { emailDomains: ["hijack.example"], oidcIssuer: "https://hijack.example", name: "ignored" } });
  check("B1: profile PATCH rejects auth fields (400)", profileAuthLeak.status === 400);
  const domainsBefore = authPatch.json.data.emailDomains ?? [];
  const authAfterLeak = await api(`/api/admin/companies/${b.company.uuid}/auth-mode`, { cookie: adminCookie });
  check("B1: profile PATCH left auth mode untouched", authAfterLeak.status === 200 && authAfterLeak.json.data.oidcEnabled === true && JSON.stringify(authAfterLeak.json.data.emailDomains ?? []) === JSON.stringify(domainsBefore));
  const domainsPatch = await api(`/api/admin/companies/${b.company.uuid}/auth-mode`, { method: "PATCH", cookie: adminCookie, body: { emailDomains: ["corp-e2e.example"] } });
  check("B1: email domains editable via auth-mode writer while OIDC enabled", domainsPatch.status === 200 && (domainsPatch.json.data.emailDomains ?? []).includes("corp-e2e.example"));
  const profileNameOnly = await api(`/api/admin/companies/${b.company.uuid}`, { method: "PATCH", cookie: adminCookie, body: { name: `acm-e2e-${suffix}-B-renamed` } });
  check("B1: profile PATCH still updates the name only", profileNameOnly.status === 200 && profileNameOnly.json.data.name === `acm-e2e-${suffix}-B-renamed`);

  // B2: creating a local account that reuses a pre-provisioned OIDC email
  // must conflict (409) instead of duplicating the live row (SSO lockout).
  // B2: tạo tài khoản local trùng email của tài khoản OIDC có sẵn phải
  // bị từ chối (409) thay vì tạo hàng đợi trùng làm khoá SSO.
  const b2Dup = await api(`/api/admin/companies/${b.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "local", username: `dup-${suffix}`, email: `oidc-${suffix}@corp.example` } });
  check("B2: local account reusing an OIDC email denied (409)", b2Dup.status === 409);
  const b2Rows = await db.query('SELECT count(*)::int AS n FROM "User" WHERE (email=$1 OR "localEmail"=$1) AND "companyUuid"=$2 AND "deletedAt" IS NULL', [`oidc-${suffix}@corp.example`, b.company.uuid]);
  check("B2: exactly one live row for the OIDC email (no duplicate)", b2Rows.rows[0].n === 1);

  // B3: the approved mixed-account path — Superadmin can issue the first
  // local credential for an eligible pre-provisioned OIDC account while
  // the company has local auth enabled; acceptance yields a mixed account.
  // B3: đường tài khoản hỗn hợp được duyệt — Superadmin cấp credential
  // local đầu tiên cho tài khoản OIDC đủ điều kiện khi công ty bật local
  // auth; chấp nhận link sẽ cho tài khoản hỗn hợp.
  const b3Off = await api(`/api/admin/companies/${b.company.uuid}/auth-mode`, { method: "PATCH", cookie: adminCookie, body: { localAuthEnabled: false } });
  check("B3 fixture: local auth toggled off", b3Off.status === 200 && b3Off.json.data.localAuthEnabled === false);
  const b3Disabled = await api(`/api/admin/companies/${b.company.uuid}/accounts/users/${oidcAccount.json.data.user.uuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "first-credential" } });
  // requireLocalAuth raises FORBIDDEN (403) before any purpose-specific
  // validation — the harness must assert the actual contract, not 400.
  // requireLocalAuth ném FORBIDDEN (403) trước mọi kiểm tra theo purpose.
  check("B3: first credential denied while local auth disabled (403)", b3Disabled.status === 403);
  const b3Back = await api(`/api/admin/companies/${b.company.uuid}/auth-mode`, { method: "PATCH", cookie: adminCookie, body: { localAuthEnabled: true } });
  check("B3 fixture: local auth toggled back on", b3Back.status === 200 && b3Back.json.data.localAuthEnabled === true);
  const b3Issue = await api(`/api/admin/companies/${b.company.uuid}/accounts/users/${oidcAccount.json.data.user.uuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "first-credential" } });
  check("B3: first local credential issued for eligible OIDC account", b3Issue.status === 200 && /^\/login\/local\/accept\?token=[A-Za-z0-9_-]{43}$/.test(b3Issue.json.data.credentialLink.url) && b3Issue.json.data.credentialLink.purpose === "invite" && b3Issue.json.data.user.localCredentialEnabled === true);
  check("B3: credential-issuing POST carries no-store + no-referrer", b3Issue.noStore && b3Issue.noReferrer);
  // BLOCKER-1: issuance must bind the tenant-local identifier (localEmail)
  // on the converted row, otherwise local login cannot find it (401).
  // BLOCKER-1: khi phát credential phải gắn localEmail vào hàng chuyển đổi.
  const b3Bind = await db.query('SELECT "localEmail" FROM "User" WHERE uuid=$1', [oidcAccount.json.data.user.uuid]);
  check("B3: converted row has tenant-bound localEmail after issuance", b3Bind.rows[0]?.localEmail === `oidc-${suffix}@corp.example`);
  check("B3: first credential accepted with password", (await acceptWith(b3Issue.json.data.credentialLink, password)).status === 200);
  const b3Login = await login(b.company.uuid, `oidc-${suffix}@corp.example`);
  check("B3: mixed account logs in with the local credential", b3Login.status === 200 && b3Login.cookie.includes("user_session="));
  const b3Again = await api(`/api/admin/companies/${b.company.uuid}/accounts/users/${oidcAccount.json.data.user.uuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "first-credential" } });
  check("B3: duplicate first credential denied (400)", b3Again.status === 400);
  const b3Audit = await db.query('SELECT action FROM "LocalUserAudit" WHERE "targetUuid"=$1 AND action=$2', [oidcAccount.json.data.user.uuid, "admin_first_credential_issued"]);
  check("B3: first-credential issuance audited", b3Audit.rows.length >= 1);

  // B1-R1 (round-1 review blocker): recovery path when the first credential
  // link expires or is lost for a converted-but-not-yet-accepted account —
  // Superadmin can re-issue; the token stays single-use and generation-bound.
  // B1-R1 (blocker review round 1): đường khôi phục khi link credential đầu
  // tiên hết hạn hoặc thất lạc trên tài khoản đã chuyển đổi chưa chấp nhận —
  // Superadmin cấp lại được; token vẫn single-use và ràng theo sessionVersion.
  const b1r1Account = await api(`/api/admin/companies/${b.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "oidc", email: `reissue-${suffix}@corp.example` } });
  assert.equal(b1r1Account.status, 200, "B1-R1 re-issue OIDC fixture provisioned");
  const b1r1Uuid = b1r1Account.json.data.user.uuid;
  check("B1-R1 DTO exposes passwordSet=false before acceptance", b1r1Account.json.data.user.passwordSet === false);
  const b1r1Issue = await api(`/api/admin/companies/${b.company.uuid}/accounts/users/${b1r1Uuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "first-credential" } });
  check("B1-R1: first credential issued (link not yet accepted)", b1r1Issue.status === 200 && /^\/login\/local\/accept\?token=[A-Za-z0-9_-]{43}$/.test(b1r1Issue.json.data.credentialLink.url));
  const b1r1Before = await db.query('SELECT "passwordHash","localCredentialEnabled","sessionVersion" FROM "User" WHERE uuid=$1', [b1r1Uuid]);
  check("B1-R1 fixture: converted row has no password yet", b1r1Before.rows[0].passwordHash === null && b1r1Before.rows[0].localCredentialEnabled === true);
  const b1r1Expire = await db.query('UPDATE "UserCredentialToken" SET "expiresAt"=$2::timestamp WHERE "tokenHash"=$1', [createHash("sha256").update(token(b1r1Issue.json.data.credentialLink)).digest("hex"), new Date(Date.now() - 60_000).toISOString()]);
  assert.equal(b1r1Expire.rowCount, 1, "B1-R1 expiry fixture updated");
  check("B1-R1: expired link denied", (await accept(b1r1Issue.json.data.credentialLink)).status >= 400);
  const b1r1Reissue = await api(`/api/admin/companies/${b.company.uuid}/accounts/users/${b1r1Uuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "first-credential" } });
  check("B1-R1: Superadmin can re-issue the first credential link", b1r1Reissue.status === 200 && /^\/login\/local\/accept\?token=[A-Za-z0-9_-]{43}$/.test(b1r1Reissue.json.data.credentialLink.url) && b1r1Reissue.json.data.credentialLink.purpose === "invite" && b1r1Reissue.noStore && b1r1Reissue.noReferrer);
  const b1r1After = await db.query('SELECT "sessionVersion","passwordHash" FROM "User" WHERE uuid=$1', [b1r1Uuid]);
  check("B1-R1: re-issue is generation-bound (sessionVersion bumped)", b1r1After.rows[0].sessionVersion === b1r1Before.rows[0].sessionVersion + 1);
  check("B1-R1: stale/expired link still denied after re-issue", (await accept(b1r1Issue.json.data.credentialLink)).status >= 400);
  check("B1-R1: re-issued link accepted", (await accept(b1r1Reissue.json.data.credentialLink)).status === 200);
  check("B1-R1: re-issued link replay denied (single-use)", (await accept(b1r1Reissue.json.data.credentialLink)).status >= 400);
  check("B1-R1: account logs in with the re-issued credential", (await login(b.company.uuid, `reissue-${suffix}@corp.example`)).status === 200);
  const b1r1Audit = await db.query('SELECT count(*)::int AS n FROM "LocalUserAudit" WHERE "targetUuid"=$1 AND action=$2', [b1r1Uuid, "admin_first_credential_issued"]);
  check("B1-R1: both issuances audited", b1r1Audit.rows[0].n >= 2);

  // --- 6. Accept invitation + reset lifecycle ---------------------------
  // The section-4 rename PATCH reissued the invite link (every account edit
  // revokes stale tokens per updateAdminAccount), so accept via that link.
  check("account edit reissues invite link", !!renameLocal.json.data.credentialLink);
  check("stale pre-edit invite link revoked", (await accept(createdA.json.data.credentialLink)).status >= 400);
  const reinvite = await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${memberUuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "invite" } });
  check("invited re-invite reissues link", reinvite.status === 200 && !!reinvite.json.data.credentialLink);
  check("reset on invited (no password) denied 400", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${memberUuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "reset" } })).status === 400);
  check("member accepts invitation", (await accept(reinvite.json.data.credentialLink)).status === 200);
  const memberCookie = (await login(a.company.uuid, `member-${suffix}`)).cookie;
  const reset = await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${memberUuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "reset" } });
  check("reset issued for active password holder", reset.status === 200 && !!reset.json.data.credentialLink);
  check("reset invalidates existing session (sessionVersion bump)", (await api("/api/auth/me", { cookie: memberCookie })).status === 401);
  check("reset accepted with new password", (await acceptWith(reset.json.data.credentialLink, newActivePassword)).status === 200);
  check("reset replay denied", (await acceptWith(reset.json.data.credentialLink, newActivePassword)).status >= 400);
  const expiredReset = await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${memberUuid}/credentials`, { method: "POST", cookie: adminCookie, body: { purpose: "reset" } });
  assert.equal(expiredReset.status, 200, "expiry reset issuance");
  const expiryUpdate = await db.query('UPDATE "UserCredentialToken" SET "expiresAt"=$2::timestamp WHERE "tokenHash"=$1', [createHash("sha256").update(token(expiredReset.json.data.credentialLink)).digest("hex"), new Date(Date.now() - 60_000).toISOString()]);
  assert.equal(expiryUpdate.rowCount, 1, "reset expiry fixture updated");
  check("expired credential token denied", (await acceptWith(expiredReset.json.data.credentialLink, newActivePassword)).status >= 400);
  // login() only takes the seed password; the rotated credential needs loginExpect().
  const memberCookie2 = (await loginExpect(a.company.uuid, `member-${suffix}`, newActivePassword)).cookie;
  check("member logs in after reset", memberCookie2.includes("user_session="));

  // --- 7. Forced password rotation -------------------------------------
  // Section 5b (B3) converted oidcAccount into a mixed account that now holds
  // a password, so the "no Chorus password -> 409" probe needs its own
  // OIDC-only fixture account instead of reusing the converted row.
  // Mục 5b (B3) đã chuyển oidcAccount thành tài khoản hỗn hợp có mật khẩu,
  // nên probe "không có mật khẩu Chorus -> 409" cần tài khoản OIDC riêng.
  const pureOidc = await api(`/api/admin/companies/${b.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "oidc", email: `rotate-${suffix}@corp.example` } });
  assert.equal(pureOidc.status, 200, "forced-rotation OIDC fixture provisioned");
  check("forced rotation requires active password holder (OIDC 409)", (await api(`/api/admin/companies/${b.company.uuid}/accounts/users/${pureOidc.json.data.user.uuid}/force-password-change`, { method: "POST", cookie: adminCookie })).status === 409);
  const forced = await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${memberUuid}/force-password-change`, { method: "POST", cookie: adminCookie });
  check("Superadmin forces password change", forced.status === 200);
  check("forced rotation invalidates existing sessions", (await api("/api/auth/me", { cookie: memberCookie2 })).status === 401);
  const restrictedLogin = await loginRaw(a.company.uuid, `member-${suffix}`, newActivePassword);
  check("post-rotation login flagged passwordChangeRequired", restrictedLogin.status === 200 && restrictedLogin.json.data.passwordChangeRequired === true);
  const restrictedCookie = restrictedLogin.cookie;
  check("restricted session blocked from ordinary APIs", (await api("/api/projects", { cookie: restrictedCookie })).status >= 400);
  const security = await api("/api/users/me/security", { cookie: restrictedCookie });
  check("restricted session can read security posture", security.status === 200 && security.json.data.passwordChangeRequired === true && security.json.data.sessionScope === "password_change");
  check("self change without trusted Origin denied 403", (await api("/api/users/me/password", { method: "POST", cookie: restrictedCookie, body: { currentPassword: newActivePassword, newPassword: "final-e2e-password-789" } })).status === 403);
  check("self change with wrong current password denied", (await api("/api/users/me/password", { method: "POST", cookie: restrictedCookie, headers: { Origin: base }, body: { currentPassword: "totally-wrong", newPassword: "final-e2e-password-789" } })).status === 400);
  check("self change with too-short password denied", (await api("/api/users/me/password", { method: "POST", cookie: restrictedCookie, headers: { Origin: base }, body: { currentPassword: newActivePassword, newPassword: "short" } })).status === 400);
  check("self-service password change completes", (await api("/api/users/me/password", { method: "POST", cookie: restrictedCookie, headers: { Origin: base }, body: { currentPassword: newActivePassword, newPassword: "final-e2e-password-789" } })).status === 200);
  const fullLogin = await loginExpect(a.company.uuid, `member-${suffix}`, "final-e2e-password-789");
  check("post-rotation login is a full session", fullLogin.json.data.passwordChangeRequired === false);
  check("ordinary APIs reachable after rotation completes", (await api("/api/projects", { cookie: fullLogin.cookie })).status === 200);

  // --- 8. Negative paths: authorization + guards ------------------------
  // requireSuperAdmin (src/lib/auth.ts) returns 401 'Super Admin authentication required'
  // when the caller has no Superadmin session — a member's user_session cookie counts as
  // unauthenticated-as-Superadmin. 401 is the documented contract, not a weakening.
  check("non-Superadmin member rejected on admin account routes (401 unauthenticated-as-Superadmin)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users`, { cookie: fullLogin.cookie })).status === 401);
  check("anonymous caller rejected on admin account routes (401)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users`)).status === 401);
  check("cross-company account access denied (404)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${oidcAccount.json.data.user.uuid}`, { method: "PATCH", cookie: adminCookie, body: { name: "nope" } })).status === 404);

  const invCreated = await api(`/api/admin/companies/${a.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "local", username: `inv-${suffix}`, email: `inv-${suffix}@e2e.local` } });
  check("invited account provisioned for direct-activation test", invCreated.status === 200);
  const invitedUuid = (await api(`/api/admin/companies/${a.company.uuid}/accounts/users?kind=local&pageSize=50`, { cookie: adminCookie })).json.data.find((u) => u.username === `inv-${suffix}`).uuid;
  check("direct activation of invited account denied (400)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${invitedUuid}`, { method: "PATCH", cookie: adminCookie, body: { status: "active" } })).status === 400);
  check("last effective admin cannot be disabled (409)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${rootA.uuid}`, { method: "PATCH", cookie: adminCookie, body: { status: "disabled" } })).status === 409);
  check("last effective admin cannot be deleted (409)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${rootA.uuid}`, { method: "DELETE", cookie: adminCookie })).status === 409);

  // --- 8b. Legacy workspace lockout regression ---------------------------
  // Legacy /api/workspace/users mutations must stay retired (403) for any
  // authenticated actor, while the read-only list endpoint keeps working.
  // The legacy GET list is still Workspace-Admin-gated (listLocalUsers →
  // managed() → requireAdmin); only the mutation endpoints are blanket-retired.
  check("legacy local-user list readable for workspace admin (GET 200)", (await api("/api/workspace/users?pageSize=10", { cookie: rootACookie })).status === 200);
  check("legacy local-user list denied for non-admin member (403)", (await api("/api/workspace/users?pageSize=10", { cookie: fullLogin.cookie })).status === 403);
  check("legacy user create retired (POST 403)", (await api("/api/workspace/users", { method: "POST", cookie: fullLogin.cookie, body: { username: `legacy-${suffix}`, email: `legacy-${suffix}@e2e.local` } })).status === 403);
  check("legacy user update retired (PATCH 403)", (await api(`/api/workspace/users/${memberUuid}`, { method: "PATCH", cookie: fullLogin.cookie, body: { name: "legacy edit" } })).status === 403);
  check("legacy user delete retired (DELETE 403)", (await api(`/api/workspace/users/${memberUuid}`, { method: "DELETE", cookie: fullLogin.cookie })).status === 403);
  check("legacy credential issue retired (POST 403)", (await api(`/api/workspace/users/${memberUuid}/credentials`, { method: "POST", cookie: fullLogin.cookie, body: { purpose: "invite" } })).status === 403);

  // --- 9. Tombstone removal + fresh recreation --------------------------
  check("member removal succeeds", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${memberUuid}`, { method: "DELETE", cookie: adminCookie })).status === 200);
  check("removed member session denied", (await api("/api/auth/me", { cookie: fullLogin.cookie })).status === 401);
  const tombstone = await db.query('SELECT uuid,status,"passwordHash",username,"localEmail" FROM "User" WHERE uuid=$1', [memberUuid]);
  check("tombstone keeps UUID, clears identifiers and password", tombstone.rows[0].status === "deleted" && tombstone.rows[0].passwordHash === null && tombstone.rows[0].username === null && tombstone.rows[0].localEmail === null);
  const recreated = await api(`/api/admin/companies/${a.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "local", username: `member-${suffix}`, email: `recreated-${suffix}@e2e.local` } });
  check("identity reuse after tombstone creates fresh UUID", recreated.status === 200 && recreated.json.data.user.uuid !== memberUuid);
  check("pre-tombstone credential links stay invalid", (await acceptWith(createdA.json.data.credentialLink, password)).status >= 400);
  check("pre-tombstone account detail lookup denied (404)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${memberUuid}`, { cookie: adminCookie })).status === 404);
  const audit = await db.query('SELECT action FROM "LocalUserAudit" WHERE "targetUuid"=$1', [memberUuid]);
  check("lifecycle audit rows persisted", audit.rows.length >= 2);

  // --- 10. Agent + API-key lifecycle ------------------------------------
  const invitedOwner = await api(`/api/admin/companies/${a.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "local", username: `agentowner-${suffix}`, email: `agentowner-${suffix}@e2e.local` } });
  check("agent creation with non-active (invited) owner denied (400)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/agents`, { method: "POST", cookie: adminCookie, body: { name: `bad-owner-${suffix}`, ownerUuid: invitedOwner.json.data.user.uuid } })).status === 400);
  const agentOk = await api(`/api/admin/companies/${a.company.uuid}/accounts/agents`, { method: "POST", cookie: adminCookie, body: { name: `acm-agent-${suffix}`, ownerUuid: rootA.uuid } });
  check("Superadmin creates agent with active owner", agentOk.status === 200 && agentOk.json.data.uuid);
  const agentUuid = agentOk.json.data.uuid;
  const foreignAgent = await api(`/api/admin/companies/${b.company.uuid}/accounts/agents`, { method: "POST", cookie: adminCookie, body: { name: `foreign-${suffix}`, ownerUuid: rootA.uuid } });
  check("agent owner from another company denied (400)", foreignAgent.status === 400);
  const keyIssue = await api(`/api/admin/companies/${a.company.uuid}/accounts/api-keys`, { method: "POST", cookie: adminCookie, body: { agentUuid, name: `acm-key-${suffix}` } });
  // Project key format (src/lib/api-key.ts): "cho_" + 43-char base64url body.
  check("Superadmin issues API key (raw shown once, cho_ prefix)", keyIssue.status === 200 && /^cho_[A-Za-z0-9_-]{43}$/.test(keyIssue.json.data.key) && keyIssue.json.data.prefix);
  check("key issuance carries no-store + no-referrer", keyIssue.noStore && keyIssue.noReferrer);
  const rawKey = keyIssue.json.data.key;
  const keyList = await api(`/api/admin/companies/${a.company.uuid}/accounts/api-keys?agentUuid=${agentUuid}`, { cookie: adminCookie });
  check("key list exposes prefix but never the raw key", keyList.status === 200 && keyList.json.data.length === 1 && !JSON.stringify(keyList.json.data).includes(rawKey));
  check("issued key authenticates REST", (await api("/api/projects", { key: rawKey })).status === 200);
  check("revoked key replay denied", (await api(`/api/admin/companies/${a.company.uuid}/accounts/api-keys/${keyList.json.data[0].uuid}`, { method: "DELETE", cookie: adminCookie })).status === 200);
  check("double revoke denied (400)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/api-keys/${keyList.json.data[0].uuid}`, { method: "DELETE", cookie: adminCookie })).status === 400);
  check("revoked key denied on REST", (await api("/api/projects", { key: rawKey })).status === 401);
  const foreignKey = await api(`/api/admin/companies/${b.company.uuid}/accounts/api-keys`, { method: "POST", cookie: adminCookie, body: { agentUuid, name: `foreign-key-${suffix}` } });
  check("API key for foreign agent denied (404)", foreignKey.status === 404);

  // --- 11. Agent lifecycle + owner-disabled API-key denial ---------------
  const agentPatch = await api(`/api/admin/companies/${a.company.uuid}/accounts/agents/${agentUuid}`, { method: "PATCH", cookie: adminCookie, body: { name: `acm-agent-renamed-${suffix}`, roles: ["developer_agent"] } });
  check("agent PATCH updates name and roles", agentPatch.status === 200 && agentPatch.json.data.name === `acm-agent-renamed-${suffix}` && Array.isArray(agentPatch.json.data.roles));
  check("agent PATCH on unknown target denied (404)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/agents/00000000-0000-4000-8000-000000000000`, { method: "PATCH", cookie: adminCookie, body: { name: "ghost" } })).status === 404);
  check("agent PATCH across companies denied (404)", (await api(`/api/admin/companies/${b.company.uuid}/accounts/agents/${agentUuid}`, { method: "PATCH", cookie: adminCookie, body: { name: "cross" } })).status === 404);

  const ownerAccount = await api(`/api/admin/companies/${a.company.uuid}/accounts/users`, { method: "POST", cookie: adminCookie, body: { authType: "local", username: `owner-${suffix}`, email: `owner-${suffix}@e2e.local` } });
  check("agent-owner account provisioned", ownerAccount.status === 200 && ownerAccount.json.data.user.status === "invited");
  check("agent-owner invitation accepted (account active)", (await accept(ownerAccount.json.data.credentialLink)).status === 200);
  const ownerUuid = ownerAccount.json.data.user.uuid;
  const ownerAgent = await api(`/api/admin/companies/${a.company.uuid}/accounts/agents`, { method: "POST", cookie: adminCookie, body: { name: `owner-agent-${suffix}`, ownerUuid } });
  check("agent created under ordinary (non-admin) owner", ownerAgent.status === 200);
  const ownerAgentUuid = ownerAgent.json.data.uuid;
  const ownerKey = await api(`/api/admin/companies/${a.company.uuid}/accounts/api-keys`, { method: "POST", cookie: adminCookie, body: { agentUuid: ownerAgentUuid, name: `owner-key-${suffix}` } });
  check("API key issued for owner agent", ownerKey.status === 200 && /^cho_[A-Za-z0-9_-]{43}$/.test(ownerKey.json.data.key));
  check("owner-agent key authenticates while owner is active", (await api("/api/projects", { key: ownerKey.json.data.key })).status === 200);
  check("agent owner disabled via account PATCH", (await api(`/api/admin/companies/${a.company.uuid}/accounts/users/${ownerUuid}`, { method: "PATCH", cookie: adminCookie, body: { status: "disabled" } })).status === 200);
  check("owner-disabled agent key denied on REST (401)", (await api("/api/projects", { key: ownerKey.json.data.key })).status === 401);
  check("agent delete succeeds", (await api(`/api/admin/companies/${a.company.uuid}/accounts/agents/${ownerAgentUuid}`, { method: "DELETE", cookie: adminCookie })).status === 200);
  check("deleted agent detail lookup denied (404)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/agents/${ownerAgentUuid}`, { cookie: adminCookie })).status === 404);
  check("agent delete for unknown target denied (404)", (await api(`/api/admin/companies/${a.company.uuid}/accounts/agents/00000000-0000-4000-8000-000000000000`, { method: "DELETE", cookie: adminCookie })).status === 404);

  console.log(`Account-management E2E complete: ${checks} checks passed. Disposable fixtures retained for inspection.`);
} finally { await db.end(); }