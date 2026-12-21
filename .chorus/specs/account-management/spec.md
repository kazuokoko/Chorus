---
slug: account-management
title: Unified Account Management
status: draft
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

- [ ] Superadmin can manage all human users in a selected company, including local, OIDC, and mixed-mode users.
- [ ] Superadmin can enable/disable local authentication independently of OIDC for a company without losing existing identities or credentials.
- [ ] Human-account lifecycle operations preserve tenant isolation, historical attribution, identifier uniqueness, active-account eligibility, and session/token revocation.
- [ ] A user with a local credential can change their own password by providing the current password; success revokes older sessions.
- [ ] Superadmin can force a local-password change; the affected user cannot use normal application APIs with the pre-change session and must complete the password-change flow.
- [ ] Invite/reset links remain opaque, expiring, single-use, copy-only credentials and are never logged or sent automatically in this iteration.
- [ ] Superadmin can manage Agent identities, ownership, permission configuration, and API keys for the selected company without exposing secret hashes or recoverable key material.
- [ ] UI is localized in English and Chinese, uses shadcn/ui, and is verified in both light and dark themes.
- [ ] Automated and isolated integration regression evidence covers mixed-mode login, lifecycle revocation, forced rotation, tenant isolation, and Agent/API-key administration.

## Non-goals
- Automatic SMTP/email delivery of invitation or reset links.
- Resetting or managing passwords inside an external OIDC Identity Provider.
- A global cross-company account search or bulk operations across tenants.
- Configurable RBAC beyond the existing Workspace Admin flag and Agent permission presets/custom bits.
- Replacement of the existing bcrypt password policy with a stronger password-composition or lockout policy.
- Removing the legacy workspace-local Settings → Users console as part of this change.
