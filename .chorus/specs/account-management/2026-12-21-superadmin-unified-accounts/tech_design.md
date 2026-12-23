---
title: "Tech Design: Superadmin Unified Account Management"
spec: ../spec.md
proposalUuid: bb3ad7ed-e97a-4f65-9a8c-3343b6c694f4
documentUuid: c5fd92d8-e2b5-4ff6-bcf8-9afcb9419477
---

# Tech Design: Superadmin Unified Account Management

## Current-state constraints
The implementation must build on the existing architecture rather than replacing it:

- `User` already carries `authType`, `username`, `localEmail`, `passwordHash`, `status`, `workspaceAdmin`, `sessionVersion`, `deletedAt`, and tenant-bound uniqueness constraints.
- `UserCredentialToken` already implements opaque, expiring, single-use invite/reset credentials.
- `LocalUserAudit` already stores credential-free lifecycle audit events. It may be reused initially even though its name is local-user-specific; a cosmetic rename is not required by this change.
- Local-only assumptions are embedded in guards such as `lockCompany`, `verifyLocalLoginCredentials`, `resolveUserSession`, OIDC callback/verification, and identity discovery.
- `Agent` and `ApiKey` models already support most Agent/key lifecycle needs, including owner linkage, role presets/custom bits, revocation, expiry, and cascades.
- Superadmin is an env-authenticated cross-tenant context and has no `companyUuid`; all new services must therefore accept an explicit target company UUID and validate it.

## Data-model changes
Prefer a small additive migration over a redesign.

### User
Add:

- `localCredentialEnabled Boolean @default(false)` — explicit indication that the user has or is being invited into a Chorus-local credential. Migration backfills `true` for existing `authType = "local"` rows.
- `passwordChangeRequiredAt DateTime?` — set when Superadmin forces local-password rotation; cleared after successful rotation.

Keep `authType` for backward compatibility as the primary/original authentication classification, but do not use it as the sole test of whether a local credential exists. Mixed-mode behavior is derived from:

- trusted OIDC identity (`oidcSub` not a synthetic `local_<uuid>`/pre-provision placeholder, with OIDC enabled at the company), and/or
- `localCredentialEnabled = true` plus tenant-bound local identifiers.

`oidcSub` remains required. Pure local users continue using the existing synthetic `local_<userUuid>` convention. OIDC pre-provisioning may use a clearly namespaced placeholder and replace it on first trusted OIDC callback using the existing find-or-create/linking path.

### Company
No new company fields are required. Treat existing `localAuthEnabled` and `oidcEnabled` as independent toggles and remove code paths that assume they are mutually exclusive. Updates must be explicit Superadmin actions with clear UI confirmation; disabling a mode never deletes credentials.

### Audit
Reuse the existing credential-free audit infrastructure for lifecycle events, storing actor type/email or UUID, target UUID, action, and timestamp. Never store raw passwords, invitation/reset tokens, API keys, or key/password hashes in audit entries. If implementation complexity stays low, the service may introduce a neutral alias/type name while physically preserving the existing table for compatibility.

## Service decomposition
Introduce a Superadmin-facing `admin-account.service.ts` (or similarly named service) for cross-tenant administration. It must not reuse user-facing service guards that require `AuthContext.type = "user"`; instead it requires `SuperAdminAuthContext` and an explicit target company.

Refactor reusable credential primitives from `local-user.service.ts` so credential acceptance/self-service flows and the new Superadmin flow share:

- username/email normalization and validation;
- password policy validation and bcrypt hashing aligned with the cited OWASP password-storage guidance; [1](ref:008bb3b0-2d5a-473b-a2dc-3961f61993ab)
- token issuance/consumption;
- session-generation invalidation;
- last-effective-admin protection;
- credential-free audit writes;
- account-access event publication.

Do not copy/paste divergent implementations of those primitives.

## API design
All administration routes are Superadmin-only and return the standard `{success,data}` / `{success,error}` envelope with `Cache-Control: no-store`; credential issuance responses also use `Referrer-Policy: no-referrer`.

Suggested route layout:

- `GET/PATCH /api/admin/companies/[uuid]/auth-mode` — read/update independent local/OIDC toggles and related OIDC config.
- `GET/POST /api/admin/companies/[uuid]/accounts/users` — list/create human users.
- `GET/PATCH/DELETE /api/admin/companies/[uuid]/accounts/users/[userUuid]` — detail/edit/remove.
- `POST /api/admin/companies/[uuid]/accounts/users/[userUuid]/credentials` — issue invite/reset links for an account that already has `localCredentialEnabled`, with a strict `invite|reset` purpose schema. The delivered iteration does not expose a clear/conversion action for an OIDC-only account.
- `POST /api/admin/companies/[uuid]/accounts/users/[userUuid]/force-password-change` — set forced rotation and invalidate normal sessions.
- `GET/POST /api/admin/companies/[uuid]/accounts/agents` — list/create Agents.
- `GET/PATCH/DELETE /api/admin/companies/[uuid]/accounts/agents/[agentUuid]` — detail/edit/delete.
- `GET/POST /api/admin/companies/[uuid]/accounts/api-keys` — list/create keys.
- `PATCH/DELETE /api/admin/companies/[uuid]/accounts/api-keys/[keyUuid]` — edit non-secret metadata (descriptive `name`) and `expiresAt`, or revoke.
- `POST /api/users/me/password` — self-service local-password change for authenticated users.
- `GET /api/users/me/security` (or extend `/api/auth/me`) — expose whether the current user has a local credential and whether forced rotation applies, without sensitive data.

## Mixed-mode authentication changes

### Discovery and login
Update `/api/auth/identify` so local candidates are based on `localCredentialEnabled` + identifiers and no longer require `oidcEnabled = false`. When a company supports both methods, the response must represent distinct authentication choices without leaking account status/profile details. The login UI groups choices by workspace and clearly labels workspace SSO vs local username/password.

Update local login verification to:

- require company `localAuthEnabled` but not `oidcEnabled = false`;
- require user `localCredentialEnabled`, active/not-deleted state, and password hash;
- keep constant-work generic failures and existing bounded throttling.

Update OIDC callback and token verification to stop rejecting solely because `localAuthEnabled` or a local credential exists. Continue rejecting disabled/deleted users and preserving tenant binding. OIDC users whose passwords live in the IdP are unaffected.

### Session resolution
`resolveUserSession` currently infers local behavior from `User.authType`. Change it to authorize according to the credential method embedded in the session payload plus current server-side state:

- a local session requires company local auth enabled, user active/not deleted, `localCredentialEnabled`, and matching `sessionVersion`;
- an OIDC/default session follows its existing path and rejects disabled/deleted/ineligible users;
- Workspace Admin claims continue to be read from current database state and never trusted from a stale token.

### Forced rotation
When Superadmin forces rotation:

1. Set `passwordChangeRequiredAt` inside a transaction.
2. Increment `sessionVersion` and delete outstanding credential tokens as appropriate.
3. Publish account-access change.
4. On next local login with the current password, issue only a restricted password-change session scope (or equivalent server-side marker), not a normal full-access session.
5. Normal API authorization rejects that restricted scope. Only the minimal password-change/bootstrap endpoints accept it.
6. Successful password change validates current password where required, hashes with existing bcrypt policy, clears `passwordChangeRequiredAt`, increments `sessionVersion`, deletes stale links, publishes account-access change, and requires/establishes a fresh normal session.

A client-side redirect alone is insufficient; ordinary application APIs must not accept the pre-change or restricted credential.

### Invitation/reset acceptance
Extend existing credential acceptance to mixed users by replacing local-only assumptions with `localCredentialEnabled` and company `localAuthEnabled` checks. Preserve the workspace row lock, token generation binding, atomic consumption, expiry, single-use behavior, no-referrer handling, and generic failure responses.

## Human lifecycle rules
- Creating a pure local credential account requires company local auth enabled, normalized unique username/email, and invitation-token issuance. Duplicate live emails within a company (matching `email` or `localEmail` of any live row) are rejected with `409 CONFLICT` at creation time for both local accounts and OIDC pre-provisioning. Existing mixed rows are honored through `localCredentialEnabled`; explicitly attaching the first local credential to an OIDC-only row is delivered via the audited `first-credential` purpose, eligible only for an active OIDC account (trusted or pre-provisioned subject) that does not yet hold a Chorus credential.
- OIDC pre-provisioning creates or edits non-secret profile data only; it never creates a local password. First-credential issuance in a local-enabled company attaches a local credential later (`localCredentialEnabled=true` + session-version increment + invite link + `admin_first_credential_issued` audit) without touching the external IdP identity.
- Editing identifiers, status, or Workspace Admin flag increments session generation and revokes stale links.
- Removal follows the existing tombstone rule: clear login identifiers/passwords, preserve UUID/email display needed for historical attribution, prevent authentication, release normalized identifiers for a fresh non-inheriting account.
- Disable/enable behavior mirrors current local semantics across all human users: disable invalidates access; enable does not resurrect old sessions.
- Owned Agent keys remain invalid while an owner is disabled/removed; reassigning ownership to an active user can restore a valid ownership ceiling without transferring history.

## Agent/API-key administration rules
Reuse existing service logic where possible:

- Agent deletion should call or share `deleteAgent` so unfinished assignments are released in the same company-scoped transaction.
- Agent owner changes validate active, undeleted same-company users.
- Role preset/custom permission changes publish account-access change events because they alter effective authorization.
- API-key generation uses existing `generateApiKey`; plaintext is returned once and never persisted.
- Key revocation sets `revokedAt` and publishes account-access change events. Metadata/expiry edits never mutate `keyHash` or expose it as a secret in UI.

## Legacy Workspace Admin lockout
The human-selected authority model is Superadmin-only. Therefore the legacy workspace-local account-management surface must not remain a parallel mutation path:

- server-side legacy administrative mutations reject Workspace Admin/ordinary user actors with the standard forbidden error, even if a legacy UI client is still present;
- read-only listing may remain only where needed for compatibility, but it must not expose secrets or invite mutation affordances;
- the legacy Settings → Users UI either hides account-management controls or renders a deprecated read-only state with localized explanatory copy;
- invitation/reset acceptance, login discovery, and user self-service password change are not administrative mutations and remain available;
- regression tests prove a Workspace Admin cannot mutate accounts through direct API calls even when the UI control is absent.

## Frontend design

### Superadmin account management
Extend `/admin/companies/[uuid]` with a clear account-management section or tabbed subview:

- **Users** tab: table, filters, invite/create/edit/disable/enable/remove/reset/reinvite/force-change actions, credential-link dialog.
- **Agents** tab: table/create/edit/delete, owner picker, role preset/custom permission editor.
- **API keys** tab: issue/revoke/edit non-secret metadata, one-time key reveal/copy dialog.

Use shadcn/ui primitives and existing form/dialog patterns. Confirmation dialogs must name destructive actions and target accounts. The credential dialog follows the current copy-link pattern: server returns only the controlled relative acceptance path, browser attaches `window.location.origin`, and copy errors remain visible.

### User self-service
Add a security/password card to Settings visible only when the current user has a local credential. It contains current password, new password, confirmation, live policy feedback, independent show/hide controls, and visible success/error states. For forced rotation, use a dedicated page or modal flow that cannot be dismissed into ordinary app usage.

### i18n/theme/design
Add all strings to `messages/en.json` and `messages/zh.json`. Use semantic color tokens and add dark variants where semantic tokens are unavailable. Update `docs/design.pen` using the Pencil MCP workflow; if that tooling is unavailable, the implementation report must disclose that explicitly rather than editing the file directly.

## Security requirements
- Never return or log `passwordHash`, `keyHash`, raw credential tokens, raw API keys after creation, or full credential URLs in server logs.
- Preserve generic credential errors and bounded throttling for discovery/login/acceptance.
- Preserve trusted-proxy assumptions and do not weaken rate-limit documentation.
- Maintain `companyUuid` constraints even though the actor is cross-tenant: every mutation must explicitly resolve and lock the intended company.
- Protect concurrent lifecycle mutations with transactions/row locks consistent with the existing local-user implementation.
- Do not trust UI role/state; every mutation re-reads current target/actor state inside the transaction.
- OIDC remains the external identity authority. [2](ref:74f868b7-d6c0-401f-8083-df6d714e0045) Chorus-local password operations never claim to change IdP credentials.

## Migration and compatibility plan
1. Add nullable/additive user fields and backfill `localCredentialEnabled` for existing local rows.
2. Deploy service changes that read both old and new semantics defensively.
3. Backfill/verify data, then remove local-only assumptions in authentication and management flows.
4. Keep non-administrative workspace-local credential acceptance compatible during migration; internally it may call the shared credential primitives. Workspace-administrative legacy mutations are then locked server-side so Workspace Admins can no longer create/edit/reset/disable/enable/remove accounts or change Workspace Admin privilege; the legacy UI must hide or disable those controls with localized explanatory copy. Credential acceptance, login, and self-service password change remain available.
5. Regression-test existing local-only behavior before enabling mixed-mode behavior, including explicit coverage that Workspace Admins are forbidden from legacy account-management mutations.


## Implementation outcome notes (2026-12-22)
The delivered implementation follows the service decomposition above with these concrete decisions:

- `src/services/credential-primitives.ts` is the single implementation of normalization, bcrypt policy, token issuance/consumption, session-generation invalidation, last-effective-admin protection, credential-free audit writes, forced rotation, and password-change completion.
- `src/services/admin-account.service.ts` owns Superadmin human-account administration plus `changeOwnPassword` / `getOwnSecurityState`; `src/services/admin-agent.service.ts` owns Agent/API-key administration. Both require Superadmin context and explicit company scoping.
- Auth modes are independent. Enabling OIDC requires issuer+client ID; disabling either mode publishes account-access change state but deletes no identities or credentials.
- Local login mints a one-hour full `user_session` normally, or a 15-minute `password_change`-scoped session when rotation is required. Ordinary APIs use the default fail-closed resolution path; only `/api/users/me/security` and `/api/users/me/password` resolve the restricted scope. Successful rotation increments the generation again and requires fresh login.
- OIDC pre-provisioning uses `preprovision_<uuid>` placeholders. Trusted login can link those placeholders by email. Pure local users retain synthetic `local_<uuid>` subjects. Tombstoned OIDC subjects are namespaced with `tombstone_<userUuid>:` so a recreated account is not shadowed by the tombstone.
- The administration UI and backend recognize existing mixed rows (`kind=oidc` + `localCredentialEnabled=true`) and show credential actions for them. A delivered route (`first-credential` purpose, plus the Users-tab action gated on company `localAuthEnabled`) attaches the first local credential to an eligible active OIDC-only account; it is audited, increments the session generation, and never modifies the external identity.
- Legacy `/api/workspace/users` mutations are retired before input parsing with a standard forbidden response for every actor. Credential acceptance, login discovery, local login, and self-service password change remain available.
- `docs/design.pen` was not updated because Pencil MCP tooling was unavailable. This deviation is disclosed in the PRD and remains open; no raw edit of the encrypted artifact was attempted.
- Final verification at commit `1dd4681` passed lint, typecheck, full Vitest, production build, a 100-check isolated HTTP suite, and a 9-check/40-screenshot browser suite using disposable PGlite/application ports.

## Test plan
- Unit/service tests: validation, mixed-mode eligibility, tombstones, last-admin guard, forced rotation state transitions, token invalidation, owner reassignment, permission updates.
- API tests: every new route rejects non-Superadmin actors; cross-company targets cannot be mutated; secret fields are absent; credential endpoints have no-store/no-referrer behavior.
- Auth regression tests: local-only, OIDC-only, mixed mode, disabled modes, deleted/disabled users, stale sessions, owner-disabled Agent keys.
- Migration tests or isolated database verification for backfill correctness.
- Browser verification in an isolated environment: Superadmin user lifecycle, copy-link acceptance, self-change, forced rotation, mixed login choice, Agent/API-key management, en/zh, light/dark.
- `pnpm lint`, `npx tsc --noEmit`, `pnpm test`, and a production build before implementation is considered complete.
