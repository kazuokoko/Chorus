---
slug: account-management
title: Unified Account Management
status: active
created: 2026-12-21
---

# Unified Account Management

## Intent
Give the deployment Superadmin one coherent way to administer every account type in a Chorus workspace: human users across local, OIDC, and mixed authentication modes, plus Agent identities and their API keys. Human users with a local credential can rotate their own password, while the Superadmin can force credential rotation without weakening the existing bcrypt, opaque-token, session-revocation, tenant-isolation, and historical-attribution guarantees.

## Requirements
The unified administration surface is restricted to the environment-authenticated Superadmin. It is company-scoped so the Superadmin first selects a workspace, then manages that workspace's human users, Agents, and API keys. The surface supports listing, creating, editing, disabling/enabling, resetting or issuing credentials, granting/revoking workspace-admin flags where applicable, reassigning Agent ownership, and deleting/removing accounts. Deletion preserves historical attribution through tombstones or existing release/cascade semantics rather than rewriting history.

Authentication mode is no longer treated as a strict local-vs-OIDC either/or switch. A company can enable local credentials, OIDC, or both. In mixed mode a human user may authenticate through OIDC and may also hold a tenant-bound local credential. OIDC-only users continue to have passwords managed by the external IdP; Chorus never attempts to reset an IdP password. Local credential issuance, invitation, reset, self-service change, and forced-change behavior apply only to the Chorus-local credential.

The first iteration delivers copyable invite/reset links using the existing controlled, opaque, single-use token flow. Automatic email delivery is explicitly deferred. Password storage continues to use the existing bcrypt policy: work factor 12, at least 8 Unicode characters, and at most 72 UTF-8 bytes. Any password change, reset, account edit, disablement, removal, or administrative privilege change invalidates stale sessions and credential links according to the existing generation model. Forced rotation uses a server-enforced restricted password-change state rather than relying only on a client-side redirect.

Agent administration covers Agent identity metadata, role preset/custom permission bits, owner assignment, and lifecycle deletion with unfinished-assignment release. API-key administration covers issuing a key once, editing non-secret metadata/expiry where supported, revoking keys, and never exposing stored key material after creation. Agent keys remain constrained by owner eligibility and existing project-access ceilings.

The pre-existing workspace-local Settings → Users console is a separate legacy capability and is not expanded into the unified account model. The new unified capabilities must not delegate cross-mode human-account, Agent, or API-key administration to Workspace Admins, ordinary users, or Agent API keys.

- [x] Superadmin can manage all human users in a selected company, including local, OIDC, and existing mixed-mode users. Mixed rows are recognized through `localCredentialEnabled` plus a trusted OIDC identity rather than `authType` alone.
- [x] Superadmin can enable/disable local authentication independently of OIDC for a company without losing existing identities or credentials.
- [x] Human-account lifecycle operations preserve tenant isolation, historical attribution, identifier uniqueness, active-account eligibility, and session/token revocation.
- [x] A user with a local credential can change their own password by providing the current password; success revokes older sessions.
- [x] Superadmin can force a local-password change; the affected user cannot use normal application APIs with the pre-change session and must complete the password-change flow.
- [x] Invite/reset links remain opaque, expiring, single-use, copy-only credentials and are never logged or sent automatically in this iteration.
- [x] Superadmin can manage Agent identities, ownership, permission configuration, and API keys for the selected company without exposing secret hashes or recoverable key material.
- [x] UI is localized in English and Chinese, uses shadcn/ui, and is verified in both light and dark themes.
- [x] Automated and isolated integration regression evidence covers mixed-mode login, lifecycle revocation, forced rotation, tenant isolation, and Agent/API-key administration.

## Implementation state and explicit boundaries (2026-12-22)
The 2026-12-21 Superadmin unified-account change is implemented and isolated-verified. The operator-facing behavior is documented in `docs/AUTH.md`, `docs/WORKSPACE_LOCAL_USERS.md`, and `docs/WORKSPACE_LOCAL_USERS.zh.md`.

Explicit boundaries and deferred behavior:

- The administration API/UI recognizes and manages existing mixed users, and — as delivered on 2026-12-22 in whole-Idea review round 1 — Superadmin can attach the first Chorus-local credential to an eligible OIDC-only account through the audited `first-credential` purpose (`POST …/accounts/users/:uuid/credentials` plus the Users-tab action). Eligibility requires an active OIDC account without a Chorus credential (trusted or pre-provisioned subject, never synthetic `local_`/`default_`) and company local auth enabled; issuance sets `localCredentialEnabled=true`, increments the session generation, issues a single-use invitation link, and audits as `admin_first_credential_issued`.
- Automatic email/SMTP delivery remains deferred; invitation/reset delivery is copy-only through a trusted operator channel.
- The legacy Settings → Users page was not removed. Its mutation APIs are server-side retired with a standard forbidden response, while the page is a deprecated informational placeholder and the compatibility GET list remains Workspace-Admin-gated.
- `docs/design.pen` was not updated for this change because the Pencil MCP tooling was unavailable and the file cannot be raw-edited. Browser evidence covers the implemented UI in English/Chinese and light/dark themes, but the design artifact remains a tooling-dependent follow-up.
- [x] Superadmin can explicitly attach the first Chorus-local credential to an existing OIDC-only account through an audited UI/API conversion flow.

## Non-goals
- Automatic SMTP/email delivery of invitation or reset links.
- Resetting or managing passwords inside an external OIDC Identity Provider.
- A global cross-company account search or bulk operations across tenants.
- Configurable RBAC beyond the existing Workspace Admin flag and Agent permission presets/custom bits.
- Replacement of the existing bcrypt password policy with a stronger password-composition or lockout policy.
- Removing the legacy workspace-local Settings → Users console as part of this change.
