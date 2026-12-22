---
title: "PRD: Superadmin Unified Account Management"
spec: ../spec.md
proposalUuid: bb3ad7ed-e97a-4f65-9a8c-3343b6c694f4
documentUuid: ef6c7f2f-8b3e-4382-a284-14a9c8a47888
---

# PRD: Superadmin Unified Account Management

## Background
Chorus already has two partial account-management surfaces:

- **Settings → Workspace users** manages tenant-local username/password users in explicitly local-only companies.
- **Settings** lets signed-in workspace users manage Agents and API keys within their own company.
- The **Superadmin company detail** page manages company/OIDC configuration and the initial local-admin bootstrap, but not day-to-day accounts.

The requested feature is broader: a Superadmin-only account-management capability covering all human users (including OIDC users), Agents, and API keys, including mixed workspaces where local credentials and OIDC coexist.

## Confirmed product decisions
These decisions come from the Feature elaboration round answered on 2026-12-21:

1. **Scope:** manage all human users, including OIDC users, and also manage Agent/API-key accounts.
2. **Required operations:** full lifecycle management plus self-service password change for users with a Chorus-local credential.
3. **Password flow:** users can change their own password; Superadmin can force a password change.
4. **Credential delivery:** copyable invite/reset links first; automatic email delivery may be a later extension.
5. **Authentication mode:** support local, OIDC, and mixed/hybrid workspaces.
6. **Authority:** only the environment-authenticated Superadmin may perform account administration. Workspace Admins must not retain account-management mutation power through the legacy workspace-local console.
7. **Security policy:** keep the current bcrypt/password/session-revocation policy; do not add stronger composition rules or audit expansion as a goal of this iteration.

## Goals
- Add a company-scoped Superadmin account-management experience under the existing Admin/company management area.
- Manage human users across local, OIDC, and mixed authentication modes.
- Manage Agent identities, their owners, role/permission configuration, and lifecycle.
- Manage API keys for those Agents, including issuance, non-secret metadata, expiration, and revocation.
- Support self-service local-password change and Superadmin-forced local-password rotation.
- Preserve tenant isolation, historical attribution, active-account eligibility, and existing session/API-key revocation semantics.

## User stories

### Superadmin — human accounts
- As the Superadmin, I can open a company and see its human users with auth mode, status, identifiers, Workspace Admin flag, creation time, and deletion/tombstone state where applicable.
- I can invite/create a user in a local or mixed company and copy the one-time invitation link.
- I can pre-create an OIDC user profile by email when the company uses OIDC; the first trusted OIDC login can link that profile using the existing find-or-create behavior.
- I can edit safe profile/identity fields, disable or enable an account, reset or reissue local credentials, force local-password rotation, grant/revoke Workspace Admin where that legacy flag remains meaningful, and remove an account without erasing history.
- I cannot reset an external IdP password; for OIDC-only users the UI explains that password ownership remains with the IdP unless a Chorus-local credential is explicitly issued in a mixed/local company.

### Human user — self-service
- As a signed-in user with a Chorus-local credential, I can change my password by entering the current password and a compliant new password.
- After a successful change, my older sessions are invalidated and I sign in again with the new password.
- If Superadmin forces rotation, my previous normal session no longer authorizes ordinary application usage; after proving the current password I must complete the enforced change flow.

### Superadmin — Agents and API keys
- As the Superadmin, I can list/create/edit/remove Agents in a selected company, including name, persona/prompt metadata, role preset/custom permission bits, and owner assignment.
- I can issue an API key for an Agent and copy the raw key exactly once at creation.
- I can edit non-secret key metadata (descriptive name) and expiration, and revoke keys immediately.
- I never see password hashes, stored key hashes as secrets, or recoverable plaintext keys after creation.

## Functional requirements

### Unified authorization boundary
- Every new administration API and page requires `SuperAdminAuthContext`.
- Ordinary users, Workspace Admins, and Agent API keys must receive authorization failures from these endpoints.
- The existing workspace-local Settings → Users console is not expanded. Its account-management mutations are locked behind the same Superadmin-only boundary: Workspace Admins must receive authorization failures for create/edit/reset/disable/enable/remove/privilege mutations, while the legacy surface may remain only as a deprecated read-only/informational view or be hidden.

### Company authentication-mode management
- `localAuthEnabled` and `oidcEnabled` become operationally independent toggles.
- Superadmin can enable local auth for a company that also uses OIDC, producing a mixed mode.
- Disabling a mode must not delete existing identities or credentials; it only prevents that authentication path until re-enabled.
- UI must clearly show current mode: local-only, OIDC-only, mixed, or no interactive auth configured.

### Human account lifecycle
- List and filter users in a selected company by auth capability/status/text search with bounded pagination.
- Create/invite local-credential users in companies with local auth enabled.
- Pre-create/edit OIDC user profile data where company mode allows it; exact `oidcSub` linking remains supported when known, while email-placeholder linking follows the existing trusted login behavior.
- Support disable/enable/remove lifecycle for both local and OIDC users. Removal preserves historical ownership/activity attribution and prevents future authentication.
- Preserve normalized username/email uniqueness rules within a company and tenant isolation everywhere.
- Preserve the last-effective-admin protection for Workspace Admin lifecycle mutations unless the implementation explicitly introduces an equivalent Superadmin recovery-safe guard.
- Account edit, disablement, removal, credential reset/acceptance, and privilege changes invalidate stale sessions and credential links using the existing session-version/event model.

### Password and credential flows
- Keep the existing password policy: bcrypt work factor 12, minimum 8 Unicode characters, maximum 72 UTF-8 bytes, consistent with the OWASP bcrypt guidance cited in the proposal references. [1](ref:008bb3b0-2d5a-473b-a2dc-3961f61993ab)
- Authenticated users with a local credential can self-change password by presenting the current password.
- Superadmin can set a force-change flag for a user with a local credential. This increments the credential/session generation and creates a server-enforced restricted password-change state.
- The forced-change state permits only the password-change/authentication bootstrap needed to complete rotation; it does not authorize ordinary application APIs.
- Superadmin can issue invite/reset links. Links remain random, opaque, SHA-256-hashed at rest, company+user+generation bound, expiring after 24 hours, and single-use.
- Copy interfaces construct the full URL from the current browser origin and never trust a server-provided external origin.
- No SMTP or automatic email is implemented in this iteration.

### Agent and API-key lifecycle
- Superadmin can list/create/edit/delete Agents in a selected company.
- Agent deletion reuses the existing assignment-release behavior and cascade semantics; unfinished assignments must not remain owned by a deleted Agent.
- Owner reassignment accepts only active, undeleted users in the same company.
- Superadmin can issue/revoke API keys and edit non-secret metadata (descriptive name) and expiration.
- Raw API keys are returned only once at creation; key hashes and password hashes are never exposed in DTOs.
- Existing owner-eligibility and project-access ceilings remain intact.

### UX and localization
- Add a Superadmin company account-management interface using shadcn/ui components.
- Add a user-facing security/password section in Settings only for users with a local credential.
- All user-facing strings are localized in both `en` and `zh`.
- All new/changed UI must use semantic theme tokens or explicit dark variants and be verified in both light and dark themes.
- Update `docs/design.pen` through the Pencil workflow for the new/changed screens.

## Non-goals
- Automatic email delivery/SMTP.
- OIDC IdP password reset or IdP account administration.
- Cross-company unified search, bulk import/export, or bulk operations.
- New RBAC beyond the current Workspace Admin flag and Agent permission model.
- Stronger password-composition requirements, login lockout changes, or a new audit-log viewer.
- Removing or redesigning the deprecated legacy workspace-local Settings → Users surface; hiding it or making it read-only is sufficient when all mutation paths are server-side locked.

## Acceptance criteria
- [x] A Superadmin can complete human-user CRUD/lifecycle operations in local-only, OIDC-only, and mixed companies, with forbidden access for non-Superadmin actors.
- [x] Workspace Admins can no longer perform account-management mutations through legacy workspace-local routes or UI, while non-administrative credential acceptance and self-service password change continue to work.
- [x] A company can run with both OIDC and local auth enabled; the correct discovery/login choice is offered and each credential path authorizes only the intended account.
- [x] OIDC-only users cannot be given a Chorus password reset unless that account already holds a Chorus-local credential in a company where local auth is enabled.
- [x] Self-service password change verifies the current password, applies bcrypt policy, clears forced-change state, and revokes older sessions/links.
- [x] Force-change causes existing normal sessions to fail ordinary application authorization and requires completion of the enforced password-change flow.
- [x] Invitation/reset links are copy-only, expire, are single-use, and cannot be replayed after reissue or incompatible account changes.
- [x] Superadmin can manage Agents and API keys without exposing hashes or recoverable secrets; deleted Agents release unfinished assignments and revoked keys stop authenticating.
- [x] Cross-company access attempts are denied and identifiers/history are not transferred when a removed identity is re-created.
- [x] English/Chinese and light/dark UI verification evidence exists without exposing credential tokens or raw keys.
- [ ] `docs/design.pen` is updated through the proper Pencil tooling for the new/changed screens.
- [x] Unit, API, service, migration, and isolated integration/browser regression coverage passes.

## Implementation outcome notes (2026-12-22)
- Verification at commit `1dd4681` passed lint, typecheck, the full Vitest suite, production build, a 100-check isolated HTTP run, and a 9-check/40-screenshot isolated browser run. Evidence is recorded on Chorus task `22cb9e45-30ec-4bb6-92b8-dfc75aa2bd39`; raw tokens/keys were not written to the evidence stream.
- The server and UI recognize existing mixed rows (`kind=oidc` plus `localCredentialEnabled=true`) and authorize each credential path independently. On 2026-12-22, whole-Idea review round 1 (task `f9d0985e-e519-4cca-8a3e-924d58143f2c`) implemented the previously deferred conversion flow: the audited `first-credential` purpose attaches the first Chorus-local credential to an eligible active OIDC account in a local-enabled company, exposed through both the credentials API and the Users-tab UI. The account's external OIDC identity is never modified.
- Legacy `/api/workspace/users` mutations are retired with a blanket forbidden response for all actors. The compatibility GET list remains Workspace-Admin-gated, and Settings → Users is now a deprecated informational placeholder rather than a parallel mutation surface.
- `docs/design.pen` was not updated because Pencil MCP tooling was unavailable and the encrypted artifact cannot be raw-edited. This is an intentional disclosed tooling deviation, so the corresponding acceptance box remains unchecked.
- Automatic email/SMTP delivery remains outside scope. Operators copy only the controlled relative credential path and the browser attaches its current origin.
