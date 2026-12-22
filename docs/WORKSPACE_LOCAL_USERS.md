# Local workspace accounts and unified account administration

Chorus supports tenant-local username/password credentials alongside OIDC single sign-on. Accounts and credentials belong to one workspace; a username or email may repeat across workspaces. Existing non-OIDC workspaces and the deployment-level `DEFAULT_USER` development fallback are **not** automatically converted to managed local workspaces.

The current authority model is **Superadmin-only unified account administration**. Workspace Admin remains a legacy workspace flag, but it no longer authorizes account-management mutations.

## Authority and administration surfaces

1. Sign in to the Superadmin console and open the target company. The account-management panel has **Users**, **Agents**, and **API keys** tabs plus independent authentication-mode controls.
2. To create a local workspace, choose **Create company → Local username and password**, enter the workspace name and first administrator's username/email, then copy the invitation path before leaving. Share it only with the intended recipient through a trusted channel. Chorus does not send email or require SMTP for this flow.
3. The recipient opens the single-use link, sets and confirms a password, then returns to the normal login page; accepting the link does not automatically sign them in.
4. Before the first administrator activates, the Superadmin workspace detail page still supports confirmed reissue, revocation, or atomic replacement of that bootstrap invitation. Reissue invalidates the old link. Revocation removes the pending account and leaves setup awaiting a replacement. Replacement uses a new UUID even when the same username/email is reused. Once initial setup is activated, the panel is read-only; deleting that account later does not reopen bootstrap recovery.
5. After activation, all human-account lifecycle operations are performed by the Superadmin from the company account-management panel. The legacy **Settings → Workspace users** page is a deprecated informational placeholder. Its direct mutation APIs (`POST/PATCH/DELETE` under `/api/workspace/users`) are retired server-side and return the standard forbidden error for every actor, including Workspace Admins. The legacy GET list remains only for compatibility and is still Workspace-Admin-gated.
6. Credential acceptance, login discovery, local login, and user self-service password change are not administrative mutations and remain available to the intended end user.

The first release has one fixed administrative capability, **Workspace Admin**, not configurable RBAC. Ordinary accounts retain Chorus's existing project/business access model. Workspace Admin does not bypass private project or project-group access, and it no longer grants account-management mutation authority.

## Authentication modes and mixed accounts

`Company.localAuthEnabled` and `Company.oidcEnabled` are independent Superadmin-controlled toggles. Enabling OIDC requires an issuer and client ID. Disabling either mode blocks that authentication path but never deletes identities, credentials, session-version state, or historical audit rows.

Authentication mode has exactly one writer: `updateCompanyAuthMode` (the auth-mode card / `PATCH /api/admin/companies/:uuid/auth-mode`), audited as `company_auth_mode_updated`. The company profile edit surface changes the workspace name only and rejects any auth field (`localAuthEnabled`, `oidcEnabled`, `oidcIssuer`, `oidcClientId`, `emailDomains`) with a `BAD_REQUEST` that points to the auth-mode endpoint. A disabled login method therefore stays disabled until the Superadmin explicitly re-enables it on the auth-mode surface; ordinary profile edits never mutate authentication state. Allowed email domains remain editable in every authentication mode from the auth-mode card.

| Company state | Meaning |
|---|---|
| `localAuthEnabled=true`, `oidcEnabled=false` | Local-only interactive authentication |
| `localAuthEnabled=false`, `oidcEnabled=true` | OIDC-only interactive authentication |
| both true | Mixed workspace: SSO and Chorus-local credential paths may coexist |
| both false | No interactive local/OIDC authentication configured |

A mixed-capable human row has a trusted OIDC subject and `localCredentialEnabled=true` with tenant-bound local identifiers. Pure local users carry a synthetic `local_<uuid>` subject in the required `oidcSub` column. Pre-provisioned OIDC users carry a `preprovision_<uuid>` placeholder until the first trusted IdP login links the real subject.

The Superadmin create flow can create a pure local invited account or pre-provision an OIDC-only profile, and it recognizes and manages existing mixed rows. Credential actions are driven by `localCredentialEnabled` rather than `authType`.

**First local credential issuance (2026-12-22, whole-Idea review round 1):** in local-enabled companies, the Superadmin can explicitly attach the first Chorus-local credential to an eligible OIDC account via `POST …/accounts/users/:uuid/credentials` with `purpose:"first-credential"` or the **Issue first local credential** action on the Users tab. Eligibility requires an active OIDC account that does not already hold a Chorus credential, carrying a trusted or pre-provisioned subject (never a synthetic `local_`/`default_` subject), with company local auth enabled at issuance time. Issuance increments the session generation, sets `localCredentialEnabled=true`, issues a single-use invitation link (returned with purpose normalized to `invite`), and audits as `admin_first_credential_issued`. The account keeps its external OIDC subject — SSO continues to work and the IdP password is never touched. Once the credential exists, ordinary invite/reset/forced-rotation actions apply.

Ordinary login starts with a username or email, including deployments with `DEFAULT_USER` enabled. If it identifies multiple workspaces/roles, the user selects the intended candidate; a single match skips selection. Only then does the user enter a local password or continue through the selected workspace's SSO redirect. Discovery intentionally exposes only applicable workspace names/UUIDs and OIDC configuration needed for the redirect, not member profiles or administrator status. SSO identity and password ownership remain with the IdP. To change identity, the user returns to discovery and any entered password is cleared.

## Human account lifecycle

From the Superadmin **Users** tab:

- Local-credential users can be created in companies with local auth enabled. They start as `invited`; the server returns a controlled relative invitation path and never stores plaintext passwords.
- OIDC users can be pre-provisioned in companies with OIDC enabled. This creates non-secret profile data only: no Chorus password, local credential, or credential link.
- Duplicate live email addresses in the same company are rejected at creation time with `409 CONFLICT`: both local account creation and OIDC pre-provisioning check the requested email against existing live rows' `email` and `localEmail` columns. This prevents duplicate live rows that would silently break OIDC email-based identity linking (a local row shadowing a pre-provisioned OIDC account caused repeated `401` logins in review probing). The OIDC login-link guards remain in place as defense-in-depth; the create-time conflict is the primary guarantee.
- Local and mixed-credential account identifiers can be edited subject to normalized per-company uniqueness. OIDC-only login identifiers belong to the IdP and are rejected as edits in Chorus; safe profile fields such as display name remain editable.
- Disable/enable and account edits increment the session generation and revoke stale credential links. Re-enabling a passwordless local invitation returns it to `invited` and issues a fresh invitation link; it does not create an active passwordless account. Re-enabling an established account permits a new login but does not revive old sessions. Direct activation of an invited local account is rejected.
- Removal is a tombstone: the UUID remains for historical assignment/activity attribution, secrets and normalized login identifiers are cleared, authentication is denied, and the identifiers can be reused by a fresh non-inheriting account. A re-created account receives a new UUID and does not inherit Workspace Admin status, memberships, Agent ownership, keys, sessions, links, or history.
- Lifecycle transactions lock the company row, reload current target state, and protect the last effective Workspace Admin. The server-side guard is authoritative; hiding UI controls is not authorization.

OIDC-only users cannot receive a Chorus reset or forced rotation unless they already hold a Chorus-local credential; the Superadmin can first attach one via the first-credential issuance flow above, after which standard credential actions apply. Chorus never resets or changes a password inside an external IdP.

## Passwords, self-service change, and forced rotation

Passwords use bcrypt with work factor 12, at least 8 Unicode characters and at most 72 UTF-8 bytes, with no uppercase, digit, or symbol requirement. Password and confirmation inputs provide independent show/hide controls and live requirement feedback. Password hashes never appear in user DTOs, logs, audit rows, or copy interfaces.

A signed-in user with a Chorus-local credential can change their own password from the Settings security/password card. `POST /api/users/me/password` requires a trusted `Origin`, verifies the current password with bcrypt, validates the new password, clears any forced-rotation marker, increments `sessionVersion`, and revokes older sessions and outstanding credential links. `GET /api/users/me/security` exposes only secret-free posture needed by the client: auth mode, company toggles, local-credential presence, forced-rotation state, session scope, and Workspace Admin state.

When the Superadmin forces rotation:

1. The server sets `passwordChangeRequiredAt`, increments `sessionVersion`, revokes outstanding credential links, audits the action, and publishes an account-access change.
2. Existing normal sessions immediately fail ordinary application authorization.
3. The user can still log in with the current local password, but the server issues only a 15-minute `password_change`-scoped session, not a full session.
4. Ordinary APIs reject that restricted session. Only the security bootstrap and password-change endpoints accept it; the dedicated `/change-password` page is non-dismissable and does not provide a path into ordinary app usage.
5. Successful completion validates the current password, applies the bcrypt policy, clears `passwordChangeRequiredAt`, increments `sessionVersion` again, revokes stale links, invalidates the restricted session, and requires a fresh full login with the new password.

There is no self-service registration or forgotten-password email flow in this iteration.

## Credential-link handling

Invitation and reset links expire after 24 hours. Links contain random opaque credentials; only SHA-256 hashes are stored. Issuing a replacement invalidates older links. Links bind to the account/workspace and credential generation; expired, consumed, superseded, or generation-mismatched links fail generically. Reset issuance and acceptance revoke existing local sessions. A password-only reset does not permanently destroy Agent API keys; active-owner keys remain subject to current owner eligibility and project access.

Credential issuance returns only the controlled `/login/local/accept?token=…` path. All invitation/reset copy interfaces build the full link with `window.location.origin`, preserving the domain/CNAME, scheme, and port currently open in the browser. Issuance does not depend on `APP_URL` or trust incoming Host/forwarded headers. The UI validates the path and token before attaching the current origin; no server-provided external origin is copied. API-only callers must resolve the relative path against their chosen public frontend origin. Acceptance pages use no-referrer metadata and remove the token query from the address bar after loading.

Do not copy credential URLs into public tickets, screenshots, logs, or work reports. Next development request logging excludes the acceptance URL. Configure production reverse-proxy/access logs to omit or redact its `token` query parameter; frontend no-referrer does not redact infrastructure logs.

## Agent and API-key administration

From the Superadmin **Agents** and **API keys** tabs:

- Agents can be listed, created, edited, and deleted in the selected company. Metadata includes name, persona/prompt fields, role presets, custom permission bits, and owner assignment. Effective permissions remain the union of preset expansion and custom bits.
- Owner assignment and reassignment accept only active, undeleted users in the same company. Agent deletion reuses the existing assignment-release behavior so unfinished assignments are not left owned by a deleted Agent.
- API keys can be issued, given non-secret descriptive names, assigned expiration, updated in those non-secret fields, and revoked. The raw `cho_` key is returned exactly once at creation. Later DTOs expose only metadata such as prefix, expiration, revocation, and usage timestamps—never the raw key or stored hash.
- Revocation is immediate. Double revocation, cross-company agents/keys, inactive owners, and unknown targets are rejected.

Owned Agent/API-key authentication checks the owner's existence, workspace, and active eligibility centrally in REST and MCP paths. Disabled or removed owners cannot continue through their keys. Keys do not acquire human Workspace Admin privileges; ordinary active owners retain allowed preset/custom business permissions. Private project/group access continues to be bounded by the owner through the existing authorization model. Unowned agents are unchanged. Owner disabling is state-based revocation, so enabling an established owner can restore otherwise-valid key eligibility; old user sessions remain invalid.

## Revocation, historical attribution, and runtime safety

Every local session request reloads the user and workspace, checks active status and generation, and uses current server-side state rather than trusting stale token claims. Local sessions require company local auth enabled, an active non-deleted user, `localCredentialEnabled`, and a matching `sessionVersion`. OIDC sessions require company OIDC enabled and a trusted non-synthetic OIDC identity. Workspace Admin claims are read from current database state and are suppressed in restricted password-change sessions.

Already-open event/notification SSE connections use committed `account_access_changed` broadcasts and a 30-second monotonic authorization lease. Ordinary deliveries check only in-memory validity, known credential expiry, and the lease deadline; they do not repeat full authentication or write API-key `lastUsed`. Relevant user/owner/Agent/key changes trigger authoritative state checks, not unconditional closure. Connections register before their initial state check, suspend queued deliveries during checks, and clean up listeners/timers on failure or cancellation. Lightweight indexed reads normally start after 25 seconds, ahead of the existing 30-second heartbeat; the lease is measured from query start, not completion. Delayed timers, hung checks, or missed best-effort Redis broadcasts cannot authorize delivery past the 30-second deadline. This intentionally accepts a bounded cross-instance revocation window, not per-message authoritative revocation. Existing project/group resource gates remain independent.

Disabling, removing, resetting, editing, or changing administrative privilege invalidates older sessions. New human assignment candidates contain only active, undeleted users in the workspace. The server checks the same eligibility for new task/Feature assignment, project/group membership creation, and role promotion, even when called directly with an old UUID. Existing inactive members may still be demoted or removed subject to the unchanged automatic/last-admin protections; historical attribution and stored memberships are not transferred to a replacement account.

Audit records store actor, action, and target identifiers, not credentials. Never write raw passwords, invitation/reset tokens, API keys, password hashes, or key hashes to audit rows or logs.

## Discovery and rate-limit operations

Discovery/login/acceptance have bounded process-local limits. Without a trusted client address, limits are scoped only to the normalized discovery identifier, tenant+login identifier, or hashed acceptance token: there is no shared unknown-address bucket blocking unrelated users.

Leave `AUTH_TRUST_PROXY` unset unless the application is reachable **only through an enforced trusted proxy chain**, with no direct-access bypass. For a single ALB using its default XFF append mode (or one proxy overwriting XFF), set `AUTH_TRUST_PROXY=true`; the default `AUTH_TRUST_PROXY_HOPS=1` selects the validated **rightmost** address, not a client-controlled prefix. For additional trusted append proxies, explicitly configure the actual right-hand hop count (integer 1–16); a wrong count can select an attacker-controlled value or a shared proxy IP. Invalid/missing addresses or hop counts fall back to identity-only limits. IPv4/IPv6 addresses are normalized, including ALB's optional client-port representation. Do not enable this trust mode for ALB preserve mode or a proxy chain that does not append/overwrite XFF reliably.

For CloudFront → ALB in append mode, XFF `client, cloudfront` needs `AUTH_TRUST_PROXY_HOPS=2`, selecting `client`; a spoofed prefix must remain to its left. `.env.example` leaves trust disabled. CDK configures one trusted hop for its ALB-only topology, whose ECS ingress is ALB-restricted. CDK's CloudFront mode sets two hops but leaves trust disabled: its private ALB listener also accepts VPC traffic, so the operator must close that CloudFront bypass before enabling trust. Malformed local login bodies are rejected immediately without credential checks or a shared `invalid` bucket.

**Production and multi-instance deployments need a shared upstream rate limiter** for identity rotation (including password spraying), proxy bypass, and sustained attacks. Identity-only fallback does not prevent one client trying many different accounts; bcrypt cost is not a substitute for edge limits. Each schema-valid login attempt performs a bcrypt comparison, including unknown/ineligible identities; apply edge limits before application credential work. As an initial deployment baseline, consider at most 60 credential requests per client IP per minute with a burst of 10, then tune using CPU capacity and shared-NAT traffic; this is an operator-configured example, not an implemented shared limit. Acceptance checks token validity and account eligibility under the workspace lock before hashing a password, so random, expired, used, or stale tokens do not trigger bcrypt. In-memory counters are neither shared nor durable across restarts. The fallback is capped at 10,000 buckets with least-recently-used eviction rather than globally denying all new identities at capacity; under sustained cardinality pressure, evicted limits can reset. It is best-effort defense, not a substitute for edge enforcement.

**Targeted lockout trade-off:** without a trusted address, the login bucket is shared by all callers of the same workspace+identifier. The default 10 attempts per minute can therefore be exhausted by someone repeatedly submitting incorrect passwords for a known identifier, temporarily blocking that person's legitimate login; sustained attempts can repeat this denial each window. This does not disable or delete the account. A shared edge limiter with validated client attribution and abuse controls must address this risk before requests reach the application; a generic per-IP limit alone cannot guarantee protection against distributed targeted attempts. Do not enable untrusted forwarding headers or restore a global fallback bucket as a workaround.

## Repeatable isolated verification

Use a disposable database and application process, never the live `.env`, `.pglite`, production database, normal application port 8637, or shared development database ports. The current unified-account verifier is:

```sh
bash scripts/verification/run-account-management-e2e.sh
```

It creates a fresh PGlite database on a dedicated loopback port (default 5446), pushes the Prisma schema, starts a production server on another dedicated port (default 3989), runs `scripts/verification/account-management-e2e.mjs`, and tears down the disposable stack. It covers Superadmin human CRUD, independent auth-mode toggles, duplicate identifiers across tenants, invitation/reset acceptance and replay/expiry, self-service change, forced rotation and restricted sessions, legacy mutation lockout, tombstone/recreation, cross-company denial, Agent/API-key lifecycle, revocation, and owner-disabled key denial. `SKIP_BUILD=1` reuses an existing production build; `DB_PORT` and `APP_PORT` can override the defaults but the runner refuses shared ports.

For browser evidence, run:

```sh
ACCOUNT_MGMT_PLAYWRIGHT_MODULE=/path/to/playwright \
  bash scripts/verification/run-account-management-browser-check.sh
```

The browser runner uses a separate disposable PGlite/application pair (defaults 5447/3990), performs a real Superadmin login, checks English/Chinese and light/dark states, writes masked screenshots under `/tmp/acm-browser-verification` by default, and asserts that credential tokens/raw keys do not appear in the evidence stream. `ACCOUNT_MGMT_TEST_SCREENSHOT_DIR` can redirect screenshots.

The older `scripts/verify-local-users*.mjs` records pre-unification workspace-local behavior. Do not treat it as the current acceptance harness for Superadmin unified account administration unless it has been explicitly updated for the retired legacy mutation contract. Automated reports must record actual command outcomes. The encrypted `docs/design.pen` can only be updated through Pencil MCP; unavailable tooling must be disclosed rather than raw-editing the file.
