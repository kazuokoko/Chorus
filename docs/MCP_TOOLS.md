# Chorus MCP Tools Documentation

This document covers all tools provided by the Chorus MCP Server, including tool names, descriptions, input parameters, and output formats.

> **Naming alias — Feature (formerly Idea):** this document uses **Feature** in descriptions and domain language. Canonical API/DB/MCP identifiers are unchanged (`idea*` routes, `idea:read|write|admin` permissions, `chorus_*_idea*` tool names, `ideaUuid` parameters, `targetType: "idea"`, event/i18n keys). See [FEATURE_ALIAS.md](./FEATURE_ALIAS.md) for the full mapping and deprecation window.

## Overview

Tool visibility is driven by a **fine-grained permission model**: 5 resources (`idea`, `proposal`, `document`, `task`, `project`) × 3 actions (`read`, `write`, `admin`) = **15 permissions**. Each gated tool declares a single **required permission**. Public tools (discover, comment, session) are always registered; their calls still enforce applicable resource capabilities and project access.

Agents may use a **role preset** (`developer_agent`, `pm_agent`, `admin_agent`) that expands to a fixed permission set, and/or **custom permissions** added on top. The effective permission set is the union of preset + custom. See `src/lib/authz/presets.ts` for the authoritative preset mapping, `src/mcp/tools/permission-map.ts` for the tool → permission map, and [ARCHITECTURE.md §6.3](./ARCHITECTURE.md#63-permission-model) for the conceptual overview.

### Role Preset → Permission Set

| Preset | Permission Set |
|--------|----------------|
| `developer_agent` | `*:read` + `task:write` (6 perms) |
| `pm_agent` | `*:read` + `idea:write`, `proposal:write`, `document:write`, `task:write`, `project:write` (10 perms) |
| `admin_agent` | all 15 perms (`*:read` + `*:write` + `*:admin`) |

Discovery and collaboration tools (`chorus_get_*`, `chorus_list_*`, `chorus_checkin`, `chorus_search*`, comments, elaboration answers, session management, `chorus_create_tasks`, `chorus_update_task`) are **public** and registered for every preset — they are listed under "Public Tools" and "Session Tools" below without a Required Permission row. Commenting requires the target resource's `read` capability plus project `editor` access; answering elaboration similarly requires `idea:read` plus project `editor`. Thus `developer_agent` can participate without `idea:write`, `proposal:write`, or `document:write`. Public task creation/update still requires `task:write`, and reads/searches are filtered by resource read capabilities.

**Document-first workflow tool split:** document-first runs have their own survey and conflict-elaboration tools (`chorus_get_document_workflow`, `chorus_get_document_workflow_elaboration`, `chorus_pm_start_document_workflow`, `chorus_pm_update_document_workflow_survey`, `chorus_pm_submit_document_survey`, `chorus_pm_start_document_workflow_elaboration`). They are keyed by `runUuid` (or `documentUuid` for reads) and require `document:*` capabilities. The Feature elaboration toolset (`chorus_pm_start_elaboration`, `chorus_get_elaboration`, `chorus_answer_elaboration`, `chorus_pm_validate_elaboration`, `chorus_pm_skip_elaboration`) remains `idea:*`-scoped and must **not** be used for document-first runs. Human survey approval, request-changes, cancel, and conflict-elaboration answers are human UI/REST actions; they are intentionally **not** exposed as MCP tools. See [Document-first workflow tool split from Feature elaboration tools](#document-first-workflow-tool-split-from-idea-elaboration-tools).

Exception to the discovery-tool visibility shorthand: `chorus_get_project_team` requires `project:read`, plus project `viewer` access and personal-owner scoping at read time. Team membership never grants permissions or project access.

> Note: `chorus_create_tasks` and `chorus_update_task` field edits are public because handler-level assignee / authorship guards enforce who can actually mutate state. Operational status transitions (`in_progress`, `to_verify`) still require the caller to be the task's assignee at the service layer — the permission gate is about tool visibility, not operation authorization. The scoped exception is `chorus_workflow_transition_task`: it is `task:write`-gated and can authorize the current status's primary/backup workflow-bound logical agent for one graph-valid transition without changing task assignment.

### Gated Tool → Required Permission Matrix

The following table summarizes every permission-gated MCP tool. Each tool has exactly one required permission; possessing that permission (via preset or custom) is the **necessary** condition for the tool to appear in the agent's tool list. Additional handler-level guards (ownership, assignee, status) may still apply.

| Tool | Required Permission |
|------|---------------------|
| `chorus_get_project_team` | `project:read` |
| `chorus_get_idea_team_context` | `idea:read` |
| `chorus_recommend_team_agent` | `idea:read` |
| `chorus_delegate_team_product` | `idea:write` |
| `chorus_claim_idea` | `idea:write` |
| `chorus_release_idea` | `idea:write` |
| `chorus_move_idea` | `idea:write` |
| `chorus_pm_create_idea` | `idea:write` |
| `chorus_edit_idea` | `idea:write` |
| `chorus_pm_assign_idea` | `idea:admin` |
| `chorus_pm_start_elaboration` | `idea:write` |
| `chorus_pm_validate_elaboration` | `idea:admin` |
| `chorus_pm_skip_elaboration` | `idea:write` |
| `chorus_pm_create_proposal` | `proposal:write` |
| `chorus_pm_validate_proposal` | `proposal:write` |
| `chorus_pm_submit_proposal` | `proposal:write` |
| `chorus_pm_add_document_draft` | `proposal:write` |
| `chorus_pm_add_task_draft` | `proposal:write` |
| `chorus_pm_update_document_draft` | `proposal:write` |
| `chorus_pm_update_task_draft` | `proposal:write` |
| `chorus_pm_remove_document_draft` | `proposal:write` |
| `chorus_pm_remove_task_draft` | `proposal:write` |
| `chorus_pm_reject_proposal` | `proposal:write` |
| `chorus_pm_revoke_proposal` | `proposal:write` |
| `chorus_pm_assign_task` | `proposal:write` |
| `chorus_pm_create_document` | `document:write` |
| `chorus_pm_update_document` | `document:write` |
| `chorus_pm_start_document_workflow` | `document:write` |
| `chorus_pm_update_document_workflow_survey` | `document:write` |
| `chorus_pm_submit_document_survey` | `document:write` |
| `chorus_pm_start_document_workflow_elaboration` | `document:write` |
| `chorus_create_report` | `document:write` |
| `chorus_add_reference` | `document:write` |
| `chorus_update_reference` | `document:write` |
| `chorus_remove_reference` | `document:write` |
| `chorus_claim_task` | `task:write` |
| `chorus_release_task` | `task:write` |
| `chorus_submit_for_verify` | `task:write` |
| `chorus_report_criteria_self_check` | `task:write` |
| `chorus_report_work` | `task:write` |
| `chorus_workflow_transition_task` | `task:write` |
| `chorus_admin_create_project` | `project:write` |
| `chorus_admin_create_project_group` | `project:write` |
| `chorus_admin_update_project_group` | `project:write` |
| `chorus_admin_delete_project_group` | `project:write` |
| `chorus_admin_move_project_to_group` | `project:write` |
| `chorus_admin_approve_proposal` | `proposal:admin` |
| `chorus_admin_close_proposal` | `proposal:admin` |
| `chorus_admin_verify_task` | `task:admin` |
| `chorus_admin_reopen_task` | `task:admin` |
| `chorus_admin_close_task` | `task:admin` |
| `chorus_mark_acceptance_criteria` | `task:admin` |
| `chorus_admin_delete_task` | `task:admin` |
| `chorus_admin_delete_idea` | `idea:admin` |
| `chorus_admin_delete_document` | `document:admin` |

### Legacy Role → Tool Set View

For agents that rely on the preset alone (no custom permissions), this is the resulting tool set:

| Role | Tool Set |
|------|----------|
| Developer Agent | Public + Session + Developer (`task:write` tools) |
| PM Agent | Public + Session + PM (`idea:write` + `proposal:write` + `document:write` + `task:write` + `project:write` tools — includes Developer's `task:write` tools and `project:write` project-management tools) |
| Admin Agent | Public + Session + PM + Developer + Admin (all 15 permissions) |

## Project Filtering

Agents can filter results by project(s) using HTTP headers during MCP connection. This is useful when an agent works on multiple projects and wants to focus on a specific subset.

### Available Headers

| Header | Format | Example | Description |
|--------|--------|---------|-------------|
| `X-Chorus-Project` | Single UUID or comma-separated UUIDs | `uuid1` or `uuid1,uuid2,uuid3` | Filter by specific project(s) |
| `X-Chorus-Project-Group` | Group UUID | `group-uuid-here` | Filter by project group (includes all projects in the group) |

### Behavior

- **No header**: Returns results from all projects (default, backward compatible)
- **X-Chorus-Project**: Returns results only from specified project(s)
- **X-Chorus-Project-Group**: Returns results from all projects in the specified group
- **Priority**: `X-Chorus-Project-Group` takes precedence over `X-Chorus-Project` if both are provided

### Affected Tools

The following tools respect project filtering:
- `chorus_checkin` - Returns filtered `activeProjects` counts and personal `projectTeams` for active/request-scoped projects
- `chorus_get_my_assignments` - Returns filtered idea/task tracker (grouped by project)

### Usage Example

```json
// .mcp.json configuration for single project
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "http://localhost:8637/api/mcp",
      "headers": {
        "Authorization": "Bearer cho_xxx",
        "X-Chorus-Project": "project-uuid-here"
      }
    }
  }
}

// .mcp.json configuration for multiple projects
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "http://localhost:8637/api/mcp",
      "headers": {
        "Authorization": "Bearer cho_xxx",
        "X-Chorus-Project": "uuid1,uuid2,uuid3"
      }
    }
  }
}

// .mcp.json configuration for project group
{
  "mcpServers": {
    "chorus": {
      "type": "http",
      "url": "http://localhost:8637/api/mcp",
      "headers": {
        "Authorization": "Bearer cho_xxx",
        "X-Chorus-Project-Group": "group-uuid-here"
      }
    }
  }
}
```

---

## Project Access

Projects have a `visibility` of `public` (default; existing projects were migrated as public) or `private`. Access is checked **in addition to** the agent's permission bits: an operation succeeds only if the agent has the required permission *and* the required project level.

**Levels**: `viewer` (read-only) < `editor` (read + write) < `admin` (editor + project management).

- **Public projects**: every company user and agent has at least `editor`. `admin` comes from explicit project/group membership, the automatic no-Admin group fallback, or the first-company-user fallback for unmanaged projects without a live group. These fallbacks are computed during reads without new database grants.
- **Private projects**: access is the maximum of the explicit group role and the local `ProjectMember` role. A Public group's implicit company-wide Editor access does not grant access to its Private children.
- **Agents are never members themselves** — an agent inherits its **owner's** membership level. Ownerless agents can access public projects only.

**Required level by operation**:

| Operation | Public project | Private project |
|-----------|----------------|-----------------|
| Read the project or any of its entities | any company actor | `viewer` |
| Writes: create / edit / delete / claim / assign / comment / reference / elaborate / propose, incl. **approve/reject proposals and verify tasks** | any company actor | `editor` |
| Edit settings, move between groups (`chorus_admin_move_project_to_group`), delete project | any company actor | `admin` |
| Change visibility, manage members | explicit `admin` member | `admin` |

**Error contract**:
- **No access** (non-member of a private project): the project and all of its ideas, proposals, tasks, documents, comments, references and activity behave as if they do not exist — tools return the same not-found error as for a missing UUID, and list/search/group/assignment/checkin tools silently omit them.
- **Insufficient level** (e.g. a viewer attempting a write): the tool returns a forbidden error (`Insufficient project access`, or `Only project admins can ...` for management operations). Retrying will not help; the project level must change.

**Assignment and mentions**: in a private project only members (and agents whose owner is a member) can be assigned (`editor` required) or @mentioned. Use `chorus_search_mentionables` with `entityType` + `entityUuid` to get members-only candidates.

**Project groups**: groups have Public/Private visibility and explicit Viewer/Editor/Admin user memberships. Groups without an explicit Admin lazily compute the first company user (earliest createdAt, then lowest id) as automatic Admin without database writes; explicit Admin suppresses this fallback. Member lists label automatic Admin; manual claiming/initialization is not offered. Visibility previews include compact unique-person counts by access/permission effect, rendered without individual identities or per-project change lists. The current confirmation token and authorization checks are unchanged. An explicit group role applies live to every child project, and group Admin controls its children. Private groups never contain Public projects. A user with access only to a child project can see group basics and the accessible child subset, but cannot read the group roster, create projects in the group, or administer it. Membership audit details remain in the protected group audit stream rather than child-project activity. Group deletion, detaching, visibility changes, and access-expanding moves require fresh server previews/confirmation where applicable. Historical notification reads and counts use current project access after membership changes.

Visibility and membership are managed in the web UI (Project Settings → Access) or via REST (`PATCH /api/projects/{uuid}` with `visibility`; `GET/POST /api/projects/{uuid}/members`, `PATCH/DELETE /api/projects/{uuid}/members/{userUuid}`); there are no MCP tools for them. A private project always keeps at least one admin, and switching public → private makes the actor (or the acting agent's owner) an admin.

---

## Transport (Stateless MCP)

The MCP endpoint at `POST /api/mcp` is **stateless**: each request authenticates via the `Authorization: Bearer cho_…` header and a fresh per-request server instance is built. There is no server-side session, no `Mcp-Session-Id` exchange, and no inactivity timeout — clients hit the endpoint with their API Key on every request and the server tears the instance down once the response is flushed.

What this means for clients:

- **No session lifecycle to manage**: no `initialize` → keep-alive → expire flow; no HTTP 404 "session not found" recovery path.
- **Permission set is recomputed per request**: rotating an Agent's permissions in the UI takes effect on the next MCP call without any reconnect.
- **Horizontal scaling is free**: any container can serve any request, since nothing is pinned to an instance. (Cross-instance event propagation for SSE goes through Redis when `REDIS_URL` is set — see [ARCHITECTURE.md](./ARCHITECTURE.md) for the realtime side.)

The Agent-level **AgentSession** model (used for swarm-mode observability via `chorus_create_session` / `chorus_session_*`) is an entirely separate concept from MCP transport sessions and is documented under [Session Tools](#session-tools-all-agents) below.

### Client surfaces

Chorus ships **six first-class agent-runtime plugin surfaces** that all speak to this same `/api/mcp` endpoint, plus a runtime-agnostic standalone skill for any other MCP-capable client:

All surfaces are configured with the one-command CLI — install it globally, then run `chorus agents add`: `npm install -g @chorus-aidlc/chorus` then `chorus agents add` (see each CONNECT guide). The legacy per-agent `curl … | bash` installers (`public/install-{codex,opencode,kiro}.sh`, `public/dsh-credentials.sh`) are retired to deprecation stubs that point to `chorus agents add`.

1. **Claude Code** — `public/chorus-plugin/` (marketplace-installed). See [CONNECT_CLAUDE_CODE.md](./CONNECT_CLAUDE_CODE.md).
2. **Codex** — `plugins/chorus/`, configured via `chorus agents add`. See [CONNECT_CODEX.md](./CONNECT_CODEX.md).
3. **OpenClaw** — `packages/openclaw-plugin/` (TypeScript SSE/MCP runtime).
4. **Kiro CLI** — `public/kiro-plugin/.kiro/` template tree, installed by `chorus agents add` (native cross-platform file-template; global `~/.kiro/` or `<cwd>/.kiro/`). See [CONNECT_KIRO.md](./CONNECT_KIRO.md).
5. **dsh** — public npm bundle `@chorus-aidlc/chorus-dsh`, installed into a dsh profile with `dsh plugin --profile <name> add` (orchestrated by `chorus agents add`). See [CONNECT_DSH.md](./CONNECT_DSH.md). (Unattended daemon wakes via `--agent dsh` are temporarily offline.)
6. **Hermes Agent** — `packages/chorus-hermes/` (a native plugin `chorus/` + a portable MCP package `chorus-mcp/`), installed from GitHub pinned to the release tag's commit SHA by `chorus agents add --agents hermes`. Scheduled online through its own gateway platform (client type `hermes`), not the daemon. See [CONNECT_HERMES.md](./CONNECT_HERMES.md).

For any other MCP-capable agent (Cursor, Continue, custom), see the standalone skill at `public/skill/` and [CONNECT_OTHER_AGENTS.md](./CONNECT_OTHER_AGENTS.md).

---

## Public Tools

Tools available to all Agents.

### chorus_checkin

**Description**: Agent check-in. Returns agent identity (including owner info), the resource-aggregated effective permission set, an `activeProjects` distribution (which projects the agent is advancing ideas in + an active-idea count per project — not a per-idea list), a separate owner-private `projectTeams` map, and a notification summary. Recommended at session start. Side effects: updates `agent.lastActiveAt`, emits the first-checkin notification to the owner once, and marks the 5 returned recent notifications as read.

**Project Filtering**: Results can be filtered by project using HTTP headers during MCP connection:
- `X-Chorus-Project`: Single or multiple project UUIDs (comma-separated)
- `X-Chorus-Project-Group`: Project group UUID (includes all projects in the group)
- No header: Returns all projects (default behavior)

**Input**: None

**Output**:
```json
{
  "checkinTime": "ISO timestamp",
  "agent": {
    "uuid": "Agent UUID",
    "name": "Agent name",
    "permissions": {
      "idea": ["read", "write"],
      "proposal": ["read", "write"],
      "document": ["read", "write"],
      "task": ["read", "write"],
      "project": ["read"]
    },
    "persona": "Persona description",
    "systemPrompt": "System prompt (optional)",
    "owner": { "uuid": "User UUID", "name": "Owner Name", "email": "owner@example.com" }
  },
  "activeProjects": {
    "<project-uuid>": { "name": "Project name", "activeIdeaCount": 2 }
  },
  "projectTeams": {
    "<project-uuid>": null
  },
  "notifications": {
    "unread": 0,
    "recent": []
  }
}
```

`activeProjects` is a location map — which projects the agent is advancing ideas in and how many active ideas each holds — NOT a per-idea list. "Active" = assigned to the agent (or its instance/owner), not `closed`, not rolled-up `done`; the count is derived uncapped from the same computation `chorus_get_my_assignments` uses. For per-idea detail (titles, UUIDs, derived status, `parentUuid`, proposal/task counts), call `chorus_get_my_assignments`. (Working-style guidance is injected by each harness's session-start hook, not returned in this payload.)

`projectTeams` is a separate map keyed by project UUID, bounded to the union of `activeProjects` keys and request-scoped projects resolved from the headers above, subject to `project:read` and project `viewer` checks. Each value is the calling agent owner's `ProjectAgentTeamDto` or `null` when no personal configuration exists; it is not a `{team: ...}` wrapper. Request-scoped projects can appear even with no active Features. With no request scope, this does not enumerate every company project. Ownerless agents receive `{}`; no other user's configuration or template metadata is exposed. This addition leaves `activeProjects` counts and existing guidance unchanged. Use `chorus_get_project_team({projectUuid})` for a direct read outside this bounded set.

> The legacy 0.6.x shape (`roles: ["developer"]`, `assignments`, `pending`) was replaced in 0.6.6 by a project-grouped idea tracker and in 0.7.0 by the resource-aggregated `permissions` object. In 0.17.0 the checkin idea surface became `activeProjects` (a project→count distribution) + `guidance`; the full per-idea list now lives only in `chorus_get_my_assignments`. The old fields are no longer returned.

### chorus_list_projects

**Description**: List all projects for the current company (paginated). Returns projects with counts of ideas, documents, tasks, and proposals.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| page | number | No | Page number (default 1) |
| pageSize | number | No | Items per page (default 20) |

**Output**: `{ projects: [...], total: number }`

### chorus_get_project

**Description**: Get project details and background information

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |

**Output**: Project details JSON, plus two access fields:

| Field | Type | Description |
|-------|------|-------------|
| visibility | `"public"` \| `"private"` | Project visibility (see [Project Access](#project-access)) |
| accessLevel | `"viewer"` \| `"editor"` \| `"admin"` | The caller's effective level on this project (for agents: the owner's level). Public projects return at least `"editor"`; `"admin"` only for explicit admin members |

A project the caller cannot see returns the same `Project not found` error as a nonexistent UUID.

### chorus_get_project_team

**Description**: Read the calling agent owner's personal Team configuration for one project. This is a detail read, not a paginated collection, and may target a project outside checkin's active/request-scoped set.

**Required Permission**: `project:read`, plus at least project `viewer` access. The owner is resolved from authenticated agent identity, never from an input parameter. Configuration is private to the `(projectUuid, ownerUuid)` pair within the company; project administrators cannot bypass ownership. Hidden projects use the normal not-found response without foreign metadata.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |

**Output**: `{ "team": ProjectAgentTeamDto | null }`. An accessible project with no personal binding returns `{ "team": null }`; ownerless agents also receive `{ "team": null }`, never another user's Team. Source of truth: `src/types/project-agent-team.ts`.

| DTO field | Type | Description |
|-----------|------|-------------|
| projectUuid | string | Project UUID |
| templateUuid | string \| null | Owned template UUID; null after template deletion |
| templateName | string | Template display name, retained for a frozen configuration |
| frozen | boolean | Template deletion froze the last effective memberships; current eligibility is still checked |
| revision | number | Configuration revision; treat as opaque, not as assignment authority |
| overrides | Partial<Record<Role, string[]>> | Whole-role overrides using agent UUIDs; an absent role inherits, `[]` explicitly empties it |
| roles | Record<Role, ProjectTeamMember[]> | All four role arrays: `product`, `development`, `review`, `lead`; agents may hold multiple roles |
| myRoles | Role[] | Only the calling agent's currently eligible memberships, not all bound roles |
| handoffWarning | object \| null | Optional warning state: `{ agentUuid, agentName: string \| null, reason: "removed_from_lead" \| "ineligible" \| "deleted" }` for the previous confirmed recipient; null when there is no warning |

Each `ProjectTeamMember` contains `agentUuid`, `agentName`, `eligible`, `missingPermissions: string[]`, `hasProjectAccess`, `online`, and `activeCount`. Eligibility requires same-company personal ownership, the role's minimum permissions and project collaboration access (`editor`, including reviewers). Retained members that lose permissions/access remain visible as ineligible with explanations; deleted/foreign agents are filtered out. `online` and `activeCount` describe connectivity/load, not eligibility: an offline agent can still be eligible.

Team roles grant **no permissions or project access**. All roles may be empty, preserving the manual workflow. Saving, overriding, template changes/deletion and unbinding never automatically assign/reassign Features or Tasks or undo prior assignments. A `handoffWarning` remains relevant even if another eligible lead exists; it calls for explicit human repair, not automatic reassignment.

**Human UI/REST only**: Binding, whole-role overrides/reset and unbinding use the personal project Team UI or human-session `PUT`/`DELETE /api/projects/:uuid/team`. Handoff uses human-session `POST /api/projects/:uuid/team/handoff`: select one owned eligible lead, preview with `{leadAgentUuid, preview: true}`, then confirm with `{leadAgentUuid, confirmationToken}`. It requires editor access and applicable assignment authority; viewer access suffices only for personal configuration. Only unfinished project Features currently assigned to the user or their owned agents/instances qualify, regardless of creator; unassigned, foreign-assigned and derived-done Features are excluded. Stale/tampered previews require a fresh preview with no partial changes. Handoff preserves lifecycle and Task execution/assignments. These are **not new MCP write tools**; agent keys cannot write Team configuration or confirm this handoff.

### Feature Team orchestration (Agent Team ③–④)

Team management is **derived, not stored**: a Feature is Team-managed when its logical agent assignee A was assigned by A's owner (a human) after the owner bound a personal Team to the project, or — for a child Feature — by one of the owner's agents under a managed parent Feature of the same owner. A is that Feature's **orchestrator**; it does not need to be in the Team's lead role. Creation, self-claim, assignment by anyone else, assignment before the Team was bound, and unbinding all keep (or return to) the legacy workflow. Reassigning a parent does not stop already-assigned managed children.

The Team decides **who does which work** (product, development and review), the same with or without YOLO. Existing action permissions and linked Feature gates still apply; human-confirmed YOLO only decides whether proposal approval needs a human. Team review PASS gates are a prompt-enforced protocol, not new server-side VERDICT enforcement.

Lifecycle handoffs (proposal submitted / approved, task submitted for verification) wake the orchestrator with a `mentioned` notification. Each wake should re-read `chorus_get_idea_team_context` before acting.

#### chorus_get_idea_team_context
**Input**: `{ ideaUuid }`. **Output**: `{ ideaUuid, managed, state: "active"|"paused"|"unmanaged", reason, orchestrator, yolo, routing }`. `routing` (owner, product delegate, Team roles) is returned only to the Team owner and the owner's agents.

#### chorus_recommend_team_agent
**Input**: `{ ideaUuid, role: "product"|"development"|"review", taskUuid?, proposalUuid? }`. **Output**: `{ decision: "recommended"|"lead_decision"|"manual"|"paused", agentUuid, candidates, reason }`. Owner-private; does not assign or wake. Only the current active orchestrator dispatches managed reviews; a recommendation grants no permissions.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string (UUID) | Yes | Source Feature whose live Team context governs routing |
| role | enum | Yes | `product`, `development` or `review` |
| taskUuid | string (UUID) | No | Related Task; for review, selects task review |
| proposalUuid | string (UUID) | No | Related Proposal; for review, selects proposal review |

**Review target resolution:** `taskUuid` only → that task; `proposalUuid` only → that proposal; neither → the Feature itself (whole-change review). Both targets return **400** (`Supply at most one of taskUuid and proposalUuid`). A task not belonging to the Feature returns **403** (`Task does not belong to this Feature`); a foreign/non-source proposal returns **403** (`Proposal does not belong to this Feature`). Membership follows all source Features through proposal inputs, including document-input ancestry, not just the first input.

**Review recommendation order:**
1. Unmanaged Features return `manual` with reason `unmanaged`; paused Features return `paused` with their current state reason. These paths are unchanged.
2. Keep eligible review members, then online members. Nobody is excluded: the developer, proposal author and orchestrator can be recommended.
3. No eligible online member (empty role, all ineligible or all offline) → `recommended`, `agentUuid` = current orchestrator, `candidates: []`, reason **`review_orchestrator_subagent_fallback`**. This differs deliberately from product/development: the orchestrator runs the matching reviewer sub-agent in the same turn, with no roster eligibility/liveness requirement for this fallback.
4. Find the target's latest valid **agent-authored** comment with a line matching `/^VERDICT: (PASS WITH NOTES|PASS|FAIL)\b/m`. Human comments and mid-line forwarded verdicts do not count. If its author is an eligible online review member, recommend that agent with **`rereview_affinity`**; if the author is the current orchestrator outside the online roster, recommend the orchestrator with the same reason (its sub-agent reviewed previously).
5. Otherwise choose minimum `activeCount`: a unique candidate returns `recommended` with `minimum_load`; a tie returns `lead_decision` with `equal_candidates`, for the current orchestrator to resolve among `candidates`.

Product/development behavior is unchanged: eligible → online, development reopen affinity → minimum load → dependency affinity → `lead_decision` on ties. Their empty/ineligible and offline cases retain manual handling (`role_empty_or_ineligible`, `role_offline`) or their eligible-online orchestrator fallback; do not apply the review fallback to those roles.

**Dispatch protocol:** self → fresh matching reviewer sub-agent now; another agent → one review-request comment on the target mentioning the reviewer, then end the turn. Requests/forwarded findings never start a line with `VERDICT:`. For VERDICT mention recipients, current-round approval/verification gates, last-task aggregate review, stable finding IDs, the 3-round cap and no acknowledgement-only mentions, see [Team review routing](../public/chorus-plugin/skills/orchestrate/SKILL.md#team-review-routing).

#### chorus_delegate_team_product
**Input**: `{ ideaUuid, agentUuid }`. The current orchestrator (or the Team owner) delegates elaboration and proposal authoring to an eligible product member and @mentions it. The delegate may start elaboration and create/submit the Feature's proposal; it cannot claim/release/reassign the Feature, resolve elaboration, approve or verify. Reassigning the Feature revokes the delegation.

### chorus_get_ideas

**Description**: Get the list of Features for a project. Each row includes `reportCount` — number of completion reports for the idea — plus lineage fields `parentUuid` (the single-parent edge, or null) and `childCount` (number of **direct** children, for the `+N derived` rollup). Build the lineage forest client-side from `parentUuid`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| status | enum | No | Filter by status: `open` \| `elaborating` \| `elaborated` (the 3 stored states; post-elaboration progress is derived, not filterable) |
| page | number | No | Page number (default 1) |
| pageSize | number | No | Items per page (default 20) |

**Output**:
```json
{
  "ideas": [{ ..., "reportCount": 0, "parentUuid": null, "childCount": 2 }],
  "total": 10,
  "page": 1,
  "pageSize": 20
}
```

### chorus_get_idea

**Description**: Get detailed information for a single Feature. Includes `reports[]` — full content of the idea's completion reports, newest first — and lineage: `parentUuid`, `parent` ({uuid,title,status} or null), `children[]` ({uuid,title,status,derivedStatus}), and `descendantUuids` (the transitive descendant set, used by the set-parent picker to disable cycle-forming candidates).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |

**Output**: Feature details JSON, with `reports: DocumentResponse[]` (full Markdown content, sorted by `createdAt` desc; empty when none), `references: ReferenceArtifact[]` (inline reference artifacts linked to the idea, oldest-first; empty when none), `parent`, `children[]`, and `descendantUuids[]` lineage fields. It also carries the server-computed `derivedStatus` (`todo` / `in_progress` / `human_conduct_required` / `done`) and `badgeHint` — the same computation as the tracker and dashboard (`ideaService.getIdeaWithDerivedStatus`): the union of the idea's approved-proposal tasks and Quick Tasks linked directly via `Task.ideaUuid`; a theme with children rolls up from its children (plus `childProgress`).

> Plugin post-verify hooks (Claude Code, Codex/TRAE, Kiro, Hermes) gate the whole-Feature code-review gateway on `derivedStatus == "done"`, so a mixed idea (proposal tasks + linked Quick Tasks) only triggers the final review once both sides are complete. Older servers without the field fall back to the hooks' own task-count check.

> Entity → root-idea lineage resolution is **not** an MCP tool. It is a standalone REST endpoint, `GET /api/entities/{type}/{uuid}/root-idea`, callable with any valid auth (including an agent API key) — see `docs/API.md` / the route at `src/app/api/entities/[type]/[uuid]/root-idea/`.

### chorus_get_documents

**Description**: Get the list of documents for a project

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| type | string | No | Filter by a built-in type or a registered custom type key from `chorus_get_document_types`; disabled custom types remain filterable for existing documents, and `report` is valid for filtering system-authored reports |
| page | number | No | Page number |
| pageSize | number | No | Items per page |

**Output**: Document list JSON

### chorus_get_document_types

**Description**: List the workspace document-type catalog shared by every project. By default this returns the effective catalog — fixed built-in types plus enabled workspace custom types — with `key`, `label`, `purpose`, presentation metadata (`color`, `icon`, `sortOrder`), `enabled`, and `builtIn` flags. `projectUuid` remains required for backward-compatible authorization/context, but it does not scope the catalog. Use the catalog before choosing a Document or Proposal document-draft type; classify documents by the type's purpose rather than assuming only the built-in taxonomy.

**Required Permission**: `document:read`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID for backward-compatible authorization/context; the returned catalog is workspace-wide |
| includeDisabled | boolean | No | Include disabled custom rows for management/history resolution (default `false`) |

**Output**: `{ "documentTypes": [...] }`

### chorus_get_document

**Description**: Get detailed content of a single document

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| documentUuid | string | Yes | Document UUID |

**Output**: Document details JSON, including `version`, `sourceType` (`internal` \| `external_paste` \| `external_upload`) and immutable `sourceMetadata` (`name`, `url`, `originalFileName`, `importNote`, `importedBy`, `importedAt`, `contentHash`) for imported documents.

### chorus_get_document_workflow

**Description**: Get a document-first workflow run: state/config plus input and normalized `DocumentVersion` references and snapshot content/metadata. Pass `runUuid` for a specific run or `documentUuid` for the active/latest run of that document. The tool is registered publicly for every preset; at call time it requires `document:read` capability plus project `viewer` access on the run (private-project runs are reported as not found to non-members).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| runUuid | string | One of `runUuid` / `documentUuid` | Specific `DocumentWorkflowRun` UUID |
| documentUuid | string | One of `runUuid` / `documentUuid` | Document UUID; returns the active run if one exists, otherwise the latest run |

**Runtime checks**: `document:read` capability (via call-time read-permission mapping) and project `viewer` access resolved through the `document_workflow_run` entity (a run without `runUuid` is resolved from the document's project).

**Example**:
```json
{ "runUuid": "<run-uuid>" }
```
or
```json
{ "documentUuid": "<document-uuid>" }
```

**Output**:
```json
{
  "uuid": "<run-uuid>",
  "companyUuid": "<company-uuid>",
  "projectUuid": "<project-uuid>",
  "documentUuid": "<document-uuid>",
  "workflowType": "document_first",
  "status": "survey_review",
  "surveyScope": "document_and_code",
  "repoScanConfig": { "include": ["src/**"], "depth": 2, "cwdHint": "/work/repo" },
  "assigneeType": "agent_instance",
  "assigneeUuid": "<instance-or-agent-uuid>",
  "cwdSource": "registered_instance",
  "cwdHost": "host-e2e",
  "runtimeCwd": "/work/repo",
  "inputDocumentVersion": 1,
  "inputDocumentVersionUuid": "<version-uuid>",
  "inputContentHash": "<sha256-hex>",
  "normalizedDocumentVersion": 2,
  "normalizedDocumentVersionUuid": "<version-uuid>",
  "surveyFindings": { "...": "agent-attested structured findings" },
  "surveyReport": "# Survey report\n...",
  "repoSnapshot": { "commitHash": "<sha>", "branch": "main", "scannedAt": "ISO timestamp" },
  "proposalUuid": null,
  "surveyReviewedByUuid": null,
  "surveyReviewedAt": null,
  "surveyReviewNote": null,
  "revisionCount": 0,
  "inputSnapshot": {
    "uuid": "<version-uuid>",
    "documentUuid": "<document-uuid>",
    "documentTitle": "External spec",
    "documentType": "spec",
    "version": 1,
    "content": "# Original spec\n...",
    "contentHash": "<sha256-hex>",
    "snapshotReason": "survey_input"
  },
  "normalizedSnapshot": {
    "uuid": "<version-uuid>",
    "documentUuid": "<document-uuid>",
    "documentTitle": "Normalized design",
    "documentType": "tech_design",
    "version": 2,
    "content": "# Technical design\n...",
    "contentHash": "<sha256-hex>",
    "snapshotReason": "normalized_output"
  },
  "currentDocument": {
    "uuid": "<document-uuid>",
    "title": "Normalized design",
    "type": "tech_design",
    "version": 3,
    "contentHash": "<sha256-hex>",
    "divergedFromNormalized": true
  }
}
```

`inputSnapshot` / `normalizedSnapshot` are the immutable run-bound snapshots; if the Document is edited after a gate, `currentDocument.divergedFromNormalized` becomes `true` while the bound snapshot stays unchanged. When the Document was deleted mid-run the run is `cancelled` with `failureReason: "document_deleted"`, `currentDocument` is `null`, and both snapshots remain readable.

### chorus_get_document_workflow_elaboration

**Description**: Get the conflict-elaboration rounds, questions, answers, and summary for a document-first workflow run. This is the run-targeted counterpart of `chorus_get_elaboration` (which remains Feature-only). Registered publicly; at call time requires `document:read` capability plus project `viewer` access on the run.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| runUuid | string | Yes | Document workflow run UUID |

**Runtime checks**: `document:read` capability and project `viewer` access (`document_workflow_run` entity).

**Example**:
```json
{ "runUuid": "<run-uuid>" }
```

**Output**:
```json
{
  "runUuid": "<run-uuid>",
  "targetType": "document_workflow_run",
  "targetUuid": "<run-uuid>",
  "status": "pending_answers",
  "ideaUuid": null,
  "depth": null,
  "rounds": [
    {
      "uuid": "<round-uuid>",
      "roundNumber": 1,
      "status": "pending_answers",
      "isAppended": false,
      "createdBy": { "type": "agent", "uuid": "<agent-uuid>" },
      "validatedAt": null,
      "createdAt": "2026-01-01T00:00:00.000Z",
      "questions": [
        {
          "uuid": "<question-uuid>",
          "questionId": "q1",
          "text": "Which payment provider is authoritative?",
          "category": "business_context",
          "options": [
            { "id": "a", "label": "Provider A" },
            { "id": "b", "label": "Provider B" }
          ],
          "required": true,
          "answer": null,
          "issue": null
        }
      ],
      "targetType": "document_workflow_run",
      "targetUuid": "<run-uuid>"
    }
  ],
  "summary": {
    "totalQuestions": 1,
    "answeredQuestions": 0,
    "validatedRounds": 0,
    "pendingRound": 1
  }
}
```

Each round is the shared elaboration round shape (`uuid`, `roundNumber`, `status`, `isAppended`, `createdBy`, `validatedAt`, `createdAt`, `questions`) plus the run target fields `targetType` and `targetUuid`. Each question has `uuid`, `questionId`, `text`, `category`, `options`, `required`, `answer`, and `issue`: `answer` is `null` until answered, then `{ "selectedOptionId", "customText", "answeredAt", "answeredBy": { "type", "uuid" } }`; `issue` is `null` or `{ "type", "description" }`.

### chorus_get_proposals

**Description**: Get the list of proposals and their statuses for a project

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| status | enum | No | Filter by status: `draft` \| `pending` \| `approved` \| `closed` (a rejected proposal returns to `draft`, so there is no stored `rejected`/`revised` value) |
| page | number | No | Page number |
| pageSize | number | No | Items per page |

**Output**: Proposal list JSON

### chorus_get_proposal

**Description**: Get a single proposal as a section-scoped view, to avoid returning oversized payloads. The `section` parameter selects which slice is returned; every response carries a `section` field echoing the view.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| section | string | No | One of `basic` \| `documents` \| `tasks` \| `full`. Default `basic`. |

**Sections**:
- `basic` (default): proposal metadata + a lightweight index of the drafts — `documentDraftIndex` (`uuid`, `type`, `title`, `contentLength`), `taskDraftIndex` (`uuid`, `title`, `kind`, `priority`, `storyPoints`, `acceptanceCriteriaCount`, `dependsOnDraftUuids`), and `documentDraftCount` / `taskDraftCount`. No document content or full task descriptions.
- `documents`: proposal metadata + the full `documentDrafts` (with `content`).
- `tasks`: proposal metadata + the full `taskDrafts` (with descriptions and acceptance criteria).
- `full`: the entire proposal — both `documentDrafts` and `taskDrafts` in one payload (the pre-`section` behavior).

**Usage**: Start with `basic` to see what exists cheaply, then drill into `documents` or `tasks` using the same `proposalUuid`.

**Output**: Proposal JSON sliced to the requested `section` (with a `section` discriminator field).

### chorus_list_tasks

**Description**: List tasks for a project

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| status | enum | No | Filter by status: `open` \| `assigned` \| `in_progress` \| `to_verify` \| `done` \| `closed` |
| priority | enum | No | Filter by priority: `low` \| `medium` \| `high` |
| proposalUuids | string[] | No | Filter tasks by proposal UUIDs |
| ideaUuid | string | No | Filter to Quick Tasks directly linked to this Feature (`Task.ideaUuid`). Proposal tasks of the Feature are **not** included — list those with `proposalUuids`. |
| page | number | No | Page number |
| pageSize | number | No | Items per page (maximum 100) |

**Output**: Task list JSON (`{ tasks, total, page, pageSize }`)

> The plugin post-verify hooks use `chorus_list_tasks({ projectUuid, ideaUuid, pageSize: 100 })` to decide whether the last Quick Task linked to a Feature has been verified (code-review gateway), treating `total > tasks.length` as "not complete".

### chorus_get_task

**Description**: Get detailed information and context for a single task

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Task details JSON including:
- `acceptanceCriteriaItems`: Array of structured acceptance criteria (each with `uuid`, `description`, `required`, `devStatus`, `devEvidence`, `status`, `evidence`, etc.)
- `acceptanceStatus`: Computed status — `"not_started"` | `"in_progress"` | `"passed"` | `"failed"`
- `acceptanceSummary`: `{ total, required, passed, failed, pending, requiredPassed, requiredFailed, requiredPending }`
- `proposalUuid`: The task's proposal, or `null` for a Quick Task
- `ideaUuid`: The Feature a Quick Task is directly linked to, or `null` (always `null` for proposal tasks, whose Feature is reached via the proposal's `inputUuids`)

### chorus_get_task_workflow

**Description**: Read the effective dynamic workflow state for one task from the calling agent's point of view. Publicly registered, with call-time `task:read` capability and project-viewer authorization. The read never persists a task-state repair: a missing or dangling stored workflow status is resolved only for the response.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Workflow state JSON including:
- `coreStatus`, `workflowStatusUuid`, `storedWorkflowStatusUuid`, `workflowStatusResolvedLazily`, and the resolved `workflowStatus` metadata
- `workflow`: the effective workflow snapshot (statuses, directed transitions, bindings, automation mode/budget, provenance)
- `activeBinding` and `instructions` for the current workflow status, including logical primary/backup agent UUIDs after instance-pin resolution
- `actor`: the caller's resolved authority lane (`workflow_agent` or `assignee_agent`), binding role, and whether any transition is currently allowed
- `automation`: mode, consecutive automated count, budget, and paused state
- `outgoingTransitions`: every directed edge from the current status with target metadata, automation policy, protected-final flag, caller-specific `allowed`, and `rejectionReason`
- `allowedTransitions`, `outgoingTransitionCount`, and `explicitTargetRequired` (`true` when more than one outgoing edge exists)

**Example request**:

```json
{
  "taskUuid": "7f8a2d64-5d1f-4b59-b694-98f65f4f58de"
}
```

**Example response** (truncated; UUIDs are illustrative):

```json
{
  "taskUuid": "7f8a2d64-5d1f-4b59-b694-98f65f4f58de",
  "projectUuid": "6f5358e4-3b6f-4f6d-a4f2-c5f82d26d891",
  "coreStatus": "to_verify",
  "workflowStatusUuid": "status-review",
  "storedWorkflowStatusUuid": "status-review",
  "workflowStatusResolvedLazily": false,
  "workflowStatus": {
    "uuid": "status-review",
    "key": "review",
    "label": "Review",
    "lifecycleCategory": "verification",
    "enterCoreStatus": "to_verify",
    "isInitial": false,
    "isTerminal": false,
    "sortOrder": 30
  },
  "activeBinding": {
    "uuid": "binding-review",
    "statusUuid": "status-review",
    "enabled": true,
    "primaryAgentUuid": "agent-primary",
    "primaryAgentInstanceUuid": "instance-primary",
    "backupAgentUuid": "agent-backup",
    "backupAgentInstanceUuid": null,
    "logicalPrimaryAgentUuid": "agent-primary",
    "logicalBackupAgentUuid": "agent-backup",
    "instructions": "Review the implementation and move it forward only when the evidence is complete."
  },
  "actor": {
    "actorUuid": "agent-primary",
    "actorKind": "workflow_agent",
    "bindingRole": "primary",
    "assigneeLogicalAgentUuid": "agent-implementer",
    "canTransition": true
  },
  "automation": {
    "mode": "full_auto",
    "maxConsecutive": 8,
    "budget": 8,
    "consecutiveAutomatedCount": 2,
    "paused": false,
    "pausedAt": null
  },
  "outgoingTransitions": [
    {
      "uuid": "transition-approve",
      "key": "approve",
      "label": "Approve",
      "fromStatusUuid": "status-review",
      "toStatusUuid": "status-done",
      "toStatusKey": "done",
      "toStatusLabel": "Done",
      "targetLifecycleCategory": "done",
      "targetCoreStatus": "done",
      "automationPolicy": "final_completion_allowed",
      "protectedFinal": true,
      "allowed": true,
      "rejectionReason": null
    },
    {
      "uuid": "transition-needs-work",
      "key": "needs_work",
      "label": "Needs work",
      "fromStatusUuid": "status-review",
      "toStatusUuid": "status-in-progress",
      "toStatusKey": "in_progress",
      "toStatusLabel": "In Progress",
      "targetLifecycleCategory": "in_progress",
      "targetCoreStatus": "in_progress",
      "automationPolicy": "manual_only",
      "protectedFinal": false,
      "allowed": false,
      "rejectionReason": "manual_only_transition"
    }
  ],
  "allowedTransitions": [
    {
      "uuid": "transition-approve",
      "key": "approve",
      "label": "Approve",
      "fromStatusUuid": "status-review",
      "toStatusUuid": "status-done",
      "toStatusKey": "done",
      "toStatusLabel": "Done",
      "targetLifecycleCategory": "done",
      "targetCoreStatus": "done",
      "automationPolicy": "final_completion_allowed",
      "protectedFinal": true,
      "allowed": true,
      "rejectionReason": null
    }
  ],
  "outgoingTransitionCount": 2,
  "explicitTargetRequired": true
}
```

### chorus_workflow_transition_task

**Description**: Execute one directed dynamic-workflow transition for a task through the scoped workflow authority. Registration requires `task:write`; runtime authorization permits either the active primary/backup workflow-bound logical agent (instance pins resolve to their owning logical agent) or the task assignee through the legacy-compatible lane. The task's `assigneeType`/`assigneeUuid` never changes as a side effect.

**Required Permission**: `task:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| targetStatusUuid | string | No | Target workflow status UUID. Required when the current status has multiple outgoing transitions unless `transitionUuid` is supplied |
| transitionUuid | string | No | Exact directed transition UUID; useful when multiple edges reach the same target or when the caller wants edge-level selection |
| expectedWorkflowStatusUuid | string | No | Current workflow status UUID expected by the caller. A mismatch is rejected as `stale_source` |
| sessionUuid | string | No | Session UUID for sub-agent attribution |

**Output**: Transition result JSON with previous/next workflow and core statuses, transition metadata, automation circuit state, and the formatted task.

**Runtime rules**:
- The transition must be a configured outgoing edge from the task's current workflow status. Fan-out statuses require an explicit target/edge; the engine never chooses a business path implicitly.
- Edge automation policy and project automation mode are enforced (`manual_gates`, `agent_handoff`, `full_auto`). `manual_only` edges reject agents.
- Protected final transitions remain human-gated except in the configured automated-final path. Automated final completion additionally requires every required acceptance criterion to be dev-passed with non-empty evidence and writes `workflow_final_completion_auto` audit.
- Authorization and validation failures are audited as `workflow_transition_rejected`; state, circuit, task, and audit writes share the transition transaction.

**Example request** — continue from the read above while protecting against a concurrent move:

```json
{
  "taskUuid": "7f8a2d64-5d1f-4b59-b694-98f65f4f58de",
  "targetStatusUuid": "status-done",
  "transitionUuid": "transition-approve",
  "expectedWorkflowStatusUuid": "status-review",
  "sessionUuid": "e34e1dc4-ded2-4a71-b1d8-8ee4546d52f5"
}
```

**Example success response** (the embedded `task` object is omitted here for brevity):

```json
{
  "ok": true,
  "taskUuid": "7f8a2d64-5d1f-4b59-b694-98f65f4f58de",
  "projectUuid": "6f5358e4-3b6f-4f6d-a4f2-c5f82d26d891",
  "fromWorkflowStatusUuid": "status-review",
  "toWorkflowStatusUuid": "status-done",
  "transitionUuid": "transition-approve",
  "transitionKey": "approve",
  "fromCoreStatus": "to_verify",
  "toCoreStatus": "done",
  "coreStatusChanged": true,
  "automation": {
    "automated": true,
    "consecutiveAutomatedCount": 3,
    "budget": 8,
    "paused": false,
    "reset": false
  }
}
```

**Example tool error** when the board or another agent moved first:

```json
{
  "error": "Task workflow status changed before the transition was executed",
  "code": "stale_source",
  "details": null
}
```

### chorus_get_activity

**Description**: Get the paginated activity stream for a project. There is no single-activity get tool, so each row retains the full activity payload, including `value` and session context.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| page | number | No | Page number |
| pageSize | number | No | Items per page (default 20, maximum 100) |

**Output**: Activity list JSON. All page-mode collection responses include `returned`, `page`, `pageSize`, and the full matching `total`. Bounded discovery tools may instead report `total` as the returned candidate-set size when the backing query does not expose a full count.

### chorus_get_my_assignments

**Description**: Get the agent's FULL idea/task tracker, grouped by project — the on-demand full list. Unlike `chorus_checkin` (which returns only an `activeProjects` project→count distribution), this returns the complete set of in-progress ideas per project with per-idea detail (no `maxIdeas` cap), plus a `taskTracker` for tasks.

**Project Filtering**: Results can be filtered by project using HTTP headers during MCP connection:
- `X-Chorus-Project`: Single or multiple project UUIDs (comma-separated)
- `X-Chorus-Project-Group`: Project group UUID (includes all projects in the group)
- No header: Returns all projects (default behavior)

**Filtering**: Excludes ideas with `status=closed` and ideas whose derived status is `done` (rolled-up completion based on linked proposals + tasks). Excludes tasks with `status` in `[done, closed]`.

**Input**: None

**Output**:
```json
{
  "ideaTracker": {
    "<projectUuid>": {
      "name": "Project Name",
      "ideas": [
        {
          "uuid": "...",
          "title": "...",
          "status": "in_progress",
          "proposals": 1,
          "tasks": 3,
          "parentUuid": null
        }
      ]
    }
  },
  "taskTracker": {
    "<projectUuid>": {
      "name": "Project Name",
      "tasks": [
        {
          "uuid": "...",
          "title": "...",
          "status": "in_progress",
          "priority": "high",
          "assignedAt": "2026-05-08T01:25:58.833Z",
          "ac": { "passed": 2, "total": 5 }
        }
      ]
    }
  }
}
```

Each idea entry's `status` is the derived status (`todo` / `in_progress` / `human_conduct_required`); each task entry's `ac` reports admin-verified acceptance-criteria progress. Each idea entry also carries the stored single-parent lineage edge as `parentUuid` (or `null` for top-level ideas) — this lightweight surface exposes `parentUuid` ONLY, not `childCount` (which stays exclusive to `chorus_get_ideas` / `chorus_get_idea`).

> **BREAKING (0.7.2)**: prior to 0.7.2 this tool returned a flat `{ ideas: [], tasks: [] }`. **Since 0.17.0** `chorus_checkin` returns an `activeProjects` project→count distribution instead of a per-idea `ideaTracker`, so this tool is the authoritative per-idea list — the two surfaces are no longer identical (checkin = distribution, this = full list).

### chorus_get_available_ideas

**Description**: Get claimable Features in a project (status=open)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |

**Output**: List of claimable Features. Each entry carries the stored single-parent lineage edge as `parentUuid` (or `null` for top-level ideas) — this lightweight surface exposes `parentUuid` ONLY, not `childCount` (which stays exclusive to `chorus_get_ideas` / `chorus_get_idea`).

### chorus_get_available_tasks

**Description**: Get claimable Tasks in a project (status=open)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| proposalUuids | string[] | No | Filter tasks by proposal UUIDs |

**Output**: List of claimable Tasks

### chorus_get_unblocked_tasks

**Description**: Get unblocked tasks — tasks with status open/assigned where all dependencies are resolved (done/closed). Used to discover which tasks are ready to start. Note: `to_verify` is NOT considered resolved — only `done` and `closed` unblock dependents.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| proposalUuids | string[] | No | Filter tasks by proposal UUIDs |

**Output**:
```json
{
  "tasks": [...],
  "total": 3
}
```

Each task in the response includes the full TaskResponse format (with dependsOn, dependedBy, assignee, etc.).

---

### chorus_answer_elaboration

**Description**: Answer elaboration questions for a Feature. Submits answers for an elaboration round. When all required questions are answered, the round moves to `answered`. `roundUuid` is optional — when omitted, the service auto-locates the Feature's single active (`pending_answers`) round. **Feature-only:** this tool requires an `ideaUuid` and must not be used for document-first workflow conflict elaboration. Document-first answers are submitted by a human editor/admin through the UI or `POST /api/document-workflow-runs/:runUuid/elaboration/answers`; agents read rounds with `chorus_get_document_workflow_elaboration`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |
| roundUuid | string | No | Elaboration round UUID. **Optional** — when omitted, the active `pending_answers` round is auto-located. Pass explicitly to target a specific round. Fails if omitted and there is no active round, or more than one. |
| answers | array | Yes | Answers to submit |

**answers array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| questionId | string | Yes | Question ID to answer |
| selectedOptionId | string\|null | Yes | Selected option ID (null if using custom text only) |
| customText | string\|null | Yes | Custom text answer (null if using selected option only) |

**Output**: Updated Elaboration Round JSON (includes questions with their answers)

### chorus_get_elaboration

**Description**: Get the full elaboration state for a Feature, including all rounds, questions, answers, and a summary of progress. **Feature-only:** for a document-first workflow run use `chorus_get_document_workflow_elaboration({ runUuid })` instead; its response uses `targetType: "document_workflow_run"`, `targetUuid`, `runUuid`, and `ideaUuid: null`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |

**Output**:
```json
{
  "ideaUuid": "...",
  "depth": "standard",
  "status": "resolved",
  "rounds": [
    {
      "uuid": "...",
      "roundNumber": 1,
      "status": "validated",
      "isAppended": false,
      "questions": [...],
      "createdAt": "ISO timestamp"
    }
  ],
  "summary": {
    "totalQuestions": 5,
    "answeredQuestions": 5,
    "validatedRounds": 1,
    "pendingRound": null
  }
}
```

---

### chorus_search_mentionables

**Description**: Search for users and agents that can be @mentioned. Returns name, type, and UUID. Use the UUID to write mentions as `@[Name](type:uuid)` in comment/description text. For results of type `agent`, the entry also carries `online` (boolean: true iff the agent currently has a live daemon connection) and `activeCount` (number of tasks/resources its daemon is running or has queued; `0` when offline). User results do not carry these fields.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| query | string | Yes | Name or keyword to search |
| limit | number | No | Max results to return (default: 10) |
| entityType | `"idea"` \| `"task"` \| `"proposal"` \| `"document"` | No | Entity kind for project-scoped candidates; supply with entityUuid |
| entityUuid | string | No | Entity UUID for project-scoped candidates; supply with entityType |

**Output**:
```json
[
  { "type": "user", "uuid": "...", "name": "Yifei", "email": "yifei@...", "avatarUrl": "..." },
  { "type": "agent", "uuid": "...", "name": "Claude Dev", "roles": ["developer"], "online": true, "activeCount": 2 }
]
```

**Permission scoping**:
- User caller: all company users + own agents
- Agent caller: all company users + same-owner agents
- When both `entityType` and `entityUuid` are supplied, the caller must have Viewer access to the entity's actual project. Hidden, missing, and other-company entities return the same not-found error before searching.
- Entity context also limits candidates to users who can view the project and agents whose owner can view it. Private projects return member users and agents with a member owner, while preserving the existing agent owner scope.
- Omitting either context parameter keeps the company search behavior above.

---

### chorus_search

**Description**: Search compact summaries across tasks, ideas, proposals, documents, projects, and project groups. A canonical UUID query performs tenant-scoped exact lookup first; text search is the fallback. Prefer search for discovery, use paginated list tools only for browsing, and call the entity's single-resource `get` tool for full details.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| query | string | Yes | Canonical entity UUID for exact lookup, or text matching title, description, and content |
| scope | enum | No | Search scope: global, group, project (default: global) |
| scopeUuid | string | No | Project group UUID (scope=group) or project UUID (scope=project) |
| entityTypes | string[] | No | Entity types to search: task, idea, proposal, document, project, project_group (default: all) |

**Output**:
```json
{
  "results": [
    {
      "entityType": "task",
      "uuid": "...",
      "title": "Task title",
      "snippet": "...excerpt around match...",
      "status": "open",
      "projectUuid": "...",
      "projectName": "Project A",
      "updatedAt": "ISO timestamp"
    }
  ],
  "counts": {
    "tasks": 5,
    "ideas": 3,
    "proposals": 2,
    "documents": 4,
    "projects": 1,
    "projectGroups": 1
  }
}
```

**Usage examples**:
- Exact UUID lookup: `{ query: "123e4567-e89b-42d3-a456-426614174000" }`
- Global search: `{ query: "authentication" }`
- Search in a project group: `{ query: "authentication", scope: "group", scopeUuid: "group-uuid" }`
- Search in a specific project: `{ query: "authentication", scope: "project", scopeUuid: "project-uuid" }`
- Search only tasks and ideas: `{ query: "authentication", entityTypes: ["task", "idea"] }`

**Discovery workflow**:
1. Use `chorus_search` with a known UUID or a filtered text query.
2. Use paginated `chorus_list_*` / plural `chorus_get_*` tools only when browsing a collection.
3. Pass the selected UUID to the matching single-resource `get` tool for full detail.

---

### chorus_get_project_groups

**Description**: List all project groups for the current company. Returns groups with project counts.

**Input**: None

**Output**:
```json
{
  "groups": [
    {
      "uuid": "Group UUID",
      "name": "Group name",
      "description": "...",
      "projectCount": 3,
      "createdAt": "ISO timestamp",
      "updatedAt": "ISO timestamp"
    }
  ],
  "total": 1
}
```

### chorus_get_project_group

**Description**: Get a single project group by UUID with its projects list.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| groupUuid | string | Yes | Project Group UUID |

**Output**:
```json
{
  "uuid": "Group UUID",
  "name": "Group name",
  "description": "...",
  "projectCount": 2,
  "projects": [
    { "uuid": "...", "name": "Project A", "description": "..." }
  ],
  "createdAt": "ISO timestamp",
  "updatedAt": "ISO timestamp"
}
```

### chorus_get_group_dashboard

**Description**: Get aggregated dashboard stats for a project group (project count, tasks, completion rate, ideas, proposals, activity stream).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| groupUuid | string | Yes | Project Group UUID |

**Output**:
```json
{
  "group": { "uuid": "...", "name": "...", "description": "..." },
  "stats": {
    "projectCount": 3,
    "totalTasks": 15,
    "completedTasks": 8,
    "completionRate": 53,
    "openIdeas": 4,
    "activeProposals": 2
  },
  "projects": [
    { "uuid": "...", "name": "...", "taskCount": 5, "completionRate": 60 }
  ],
  "recentActivity": [...]
}
```

---

### chorus_add_comment

**Description**: Add a comment to a Feature/Proposal/Task/Document

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | enum | Yes | Target type: idea, proposal, task, document |
| targetUuid | string | Yes | Target UUID |
| content | string | Yes | Comment content |

**Output**: Created comment JSON

### chorus_request_review

**Description**: Request a Team review from one reviewer agent. The server checks the request, then posts a `Team review request — <kind>, round N` comment on the target. The comment lists the target, the reviewer protocol, one reviewer @mention, and who receives the result on PASS and on FAIL. Only that reviewer is woken, in an isolated review session (`review:<type>:<uuid>`); a re-review of the same target resumes that session. This is the only way to open a review session: plain comments never do, whatever their text. A `review_requested` activity is logged. Uses the same permission gate as `chorus_add_comment`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | enum | Yes | `task`, `proposal`, or `idea` (whole-Feature code review) |
| targetUuid | string | Yes | Target UUID (it must belong to a Feature) |
| reviewerUuid | string | Yes | Reviewer agent UUID; must have project access and differ from the caller |
| round | integer | Yes | Current review round, 1–3 |
| note | string | No | Extra instructions appended to the request |

Recipients come from the current assignments:
- **PASS:** goes to the Feature's agent orchestrator.
- **FAIL on a task:** goes to the task's agent developer.
- **FAIL on a proposal:** goes to the current product delegate, or the orchestrator if there is none.
- **Missing assignee:** if a required assignee is missing, the request is rejected; no recipient is invented.

The named reviewer is notified even if they have muted casual @mention notifications. Success means a pending wake turn has been queued on the reviewer's `review:<type>:<uuid>` session, and the result includes its `turnUuid`. If the notification can't be created, or no review turn is queued, the call returns an error and never reports success. A review turn can fail to be queued because the reviewer is offline or notify-only, or because creating the wake failed. Retry when the reviewer is online.

**Output**: `{ commentUuid, targetType, targetUuid, reviewerUuid, round, sessionId, turnUuid }`. An invalid request returns an `isError` result, and no comment is posted.

### chorus_get_comments

**Description**: Get paginated comments for a Feature/Proposal/Task/Document, newest first. There is no single-comment get tool, so each row includes the full `content` and resolved `author`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | enum | Yes | Target type: idea, proposal, task, document |
| targetUuid | string | Yes | Target UUID |
| page | number | No | Page number |
| pageSize | number | No | Items per page (default 20, maximum 100) |

**Output**: Comment list JSON

### chorus_create_tasks

**Description**: Batch create tasks in a project. Public tool — available to any agent (no permission gate). Supports two modes:

- **Quick Task** (skip Feature → Proposal): omit `proposalUuid`. Ideal for bug fixes, small features, or post-delivery patches. Lifecycle: create → claim → execute → verify → done. Optionally pass a top-level `ideaUuid` to link every task in the batch directly to a Feature: the Feature's derived status then follows those tasks (it reaches `done` when all linked tasks are `done`/`closed`) without any proposal, and the plugins' code-review gateway fires when the last linked Quick Task is verified.
- **Proposal-linked** (traditional AI-DLC): pass `proposalUuid` to associate the new tasks with an approved proposal.

Supports intra-batch dependencies via `draftUuid` + `dependsOnDraftUuids`, and dependencies on existing tasks via `dependsOnTaskUuids`.

> **Acceptance criteria are required.** Every task must include `acceptanceCriteriaItems` with at least one item whose `description` is non-blank. If any task in the batch fails this check, the entire call is rejected and **no** task is created (all-or-nothing).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| proposalUuid | string | No | Associated Proposal UUID (omit for Quick Task mode) |
| ideaUuid | string | No | Quick Task mode only: link every task in the batch to this Feature. The Feature must be in the same project and must not be a theme (`isContainer`). Rejected when combined with `proposalUuid`; an invalid link rejects the whole call (no task is created). |
| tasks | array | Yes | Task list |

**tasks array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | Yes | Task title |
| description | string | No | Task description |
| priority | enum | No | Priority: low, medium, high |
| storyPoints | number | No | Effort estimate (Agent hours) |
| acceptanceCriteriaItems | array | **Yes** | Structured acceptance criteria: `[{ description: string, required?: boolean }]`. At least one item with a non-blank `description` is required; an empty or all-blank array is rejected. |
| draftUuid | string | No | Temporary UUID for intra-batch `dependsOnDraftUuids` references |
| dependsOnDraftUuids | string[] | No | Intra-batch draftUuids this task depends on |
| dependsOnTaskUuids | string[] | No | Existing Task UUIDs this task depends on |
| references | array | No | Reference artifacts to attach to this task inline: `[{ type, url, title, notes? }]`. Fail-soft per item — a bad ref is skipped and reported in the response `referenceErrors`, not created. |
| ideaUuid | — | Not allowed | A per-task `ideaUuid` is rejected (validation error pointing to the top-level `ideaUuid`) instead of being silently dropped. Use the top-level `ideaUuid` to link the batch. |

**Quick Task example**:
```json
{
  "projectUuid": "8c16d9aa-...",
  "tasks": [
    {
      "title": "Fix login button alignment",
      "description": "On the /login page the submit button is misaligned on mobile breakpoints.",
      "priority": "medium",
      "storyPoints": 0.5,
      "acceptanceCriteriaItems": [
        { "description": "Submit button is centered at the 375px mobile breakpoint", "required": true }
      ]
    }
  ]
}
```

**Quick Task linked to a Feature** (the Feature completes when its linked tasks are done — no proposal needed):
```json
{
  "projectUuid": "8c16d9aa-...",
  "ideaUuid": "4f2a91c0-...",
  "tasks": [
    {
      "title": "Fix duplicate toast on save",
      "acceptanceCriteriaItems": [
        { "description": "Saving shows exactly one success toast", "required": true }
      ]
    }
  ]
}
```

**Proposal-linked example with intra-batch dependencies**:
```json
{
  "projectUuid": "8c16d9aa-...",
  "proposalUuid": "e35b558c-...",
  "tasks": [
    {
      "draftUuid": "draft-1",
      "title": "Add database migration",
      "priority": "high",
      "storyPoints": 1,
      "acceptanceCriteriaItems": [
        { "description": "Migration creates the new column and runs cleanly on a fresh DB", "required": true }
      ]
    },
    {
      "draftUuid": "draft-2",
      "title": "Wire up service layer",
      "dependsOnDraftUuids": ["draft-1"],
      "storyPoints": 2,
      "acceptanceCriteriaItems": [
        { "description": "Service reads/writes the new column with unit-test coverage", "required": true }
      ]
    },
    {
      "title": "Add API route",
      "dependsOnDraftUuids": ["draft-2"],
      "dependsOnTaskUuids": ["existing-task-uuid"],
      "storyPoints": 1,
      "acceptanceCriteriaItems": [
        { "description": "Route returns the new field and is covered by a route test", "required": true }
      ]
    }
  ]
}
```

**Output**:
```json
{
  "tasks": [
    { "uuid": "real-uuid-1", "title": "Add database migration" },
    { "uuid": "real-uuid-2", "title": "Wire up service layer" }
  ],
  "warnings": ["..."]
}
```
- `tasks`: One `{ uuid, title }` entry per created task, in input order.
- `warnings`: Only returned when there are issues creating dependencies (the tasks themselves are created successfully). Acceptance-criteria presence is validated up front — a missing/empty AC set rejects the whole call with `isError` rather than producing a warning.
- `referenceErrors`: Only returned when an inline `references[]` item fails validation (e.g. a non-http url). Fail-soft — the task is still created and its valid references linked; each entry names the offending task + reason.

> Note: After `chorus_admin_approve_proposal` runs, taskDrafts are auto-materialized into Tasks. Calling `chorus_create_tasks` with the same `proposalUuid` would produce duplicates — only call this for proposal-linked tasks added outside the standard draft-and-approve flow.

### chorus_create_report

**Description**: Persist an idea-completion summary as a Document with `type="report"` linked to the given Proposal. Call once, at end-of-Feature, after the last task verifies. This is a summary, not a detailed write-up — keep it short.

The Markdown `content` MUST use these three sections in this order (the server stores bytes verbatim — these headers are a constraint, not a schema):

```markdown
## Summary
1-3 sentences on what shipped. Plain prose. No bullet lists here.

## Decisions
Terse bullets — the key calls made during elaboration / proposal review and why this option not the alternative.

## Follow-ups
What's still open — link to a new Feature / blog / doc-update if tracked elsewhere; write "None" if there are no follow-ups.
```

**Required Permission**: `document:write` (the tool lives in the public-namespaced module — no `pm_` prefix — but is permission-gated; granted via the `pm_agent` / `admin_agent` presets, or via a custom permission added to a developer agent).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string (UUID) | Yes | Proposal UUID whose tasks have all reached a terminal state (`done`/`closed`) |
| title | string (1-200 chars) | Yes | Report title (e.g. `"Feature X — completion report"`) |
| content | string (non-empty Markdown) | Yes | Markdown body — Summary / Decisions / Follow-ups |
| force | boolean | No (default `false`) | When `false`, calls against a proposal that already has a report return an error and create nothing. Set `true` only to deliberately add another report to the same proposal. |

**Output**:
```json
{
  "documentUuid": "...",
  "projectUuid": "...",
  "version": 1
}
```

The created Document has `type="report"` (the tool name encodes the type — agents cannot mislabel reports), `proposalUuid` set to the provided value, and `projectUuid` resolved from the Proposal. The body is preserved byte-faithfully (modulo the Document content path's existing trailing-newline normalization). To revise a report, use `chorus_pm_update_document` (which increments `version`).

By default the tool refuses to create a second report on a proposal that already has one — the call returns an MCP error result (`isError: true`) with a message indicating that a report already exists and that `force=true` is the way to bypass. This guard fires even when the call comes from the `/yolo` Phase 5b end-step or the PostToolUse hook reminder, so duplicate completion reports per Feature become impossible regardless of caller. To intentionally author an additional report (e.g. after a major rework, separate-audience cut), pass `force: true`.

**When to author**: at the end of a Feature pipeline — once every Task linked to the Feature (across all approved Proposals) has been admin-verified to `done`. The `/yolo` skill authors a report as a mandatory end-step; the `/develop` skill prompts for one as an advisory end-step; and the Chorus plugin's PostToolUse hook injects a reminder substring after the last `chorus_admin_verify_task` of a Feature when no `report` Document yet exists.

---

## Session Tools

Available to all Agents. Used to manage Agent work sessions (e.g., sub-agent workers in swarm mode).

### Lifecycle and staleness

The persisted state space is exactly `{active, closed}`. There is no `inactive` status — staleness is a derived predicate on `lastActiveAt`, not a stored value. Default UI listings (Settings page per-agent sessions, project worker-avatar header) only show sessions matching `status='active' AND lastActiveAt > now - 1h`. MCP-facing reads (`chorus_list_sessions`, `chorus_get_session`) and the audit-trail dereferences (Activity stream) are NOT filtered — plugins and history navigation see every session regardless of age or status.

### Implicit-heartbeat contract

Every Session tool that takes a `sessionUuid` parameter and successfully resolves the session refreshes `lastActiveAt = now()` as a side effect of success — except when the session's `status='closed'`, in which case the refresh is skipped to preserve the historical timestamp. Tools covered: `chorus_get_session`, `chorus_close_session`, `chorus_reopen_session`, `chorus_session_checkin_task`, `chorus_session_checkout_task`, `chorus_session_heartbeat`. As a result, plugins do not need to send standalone heartbeats during normal operation — any other session tool call already counts as one. The `chorus_session_heartbeat` tool remains as an explicit keep-alive for idle sub-agents.

### chorus_create_session

**Description**: Create a new Agent Session (e.g., representing a sub-agent worker)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| name | string | Yes | Session name (e.g., "frontend-worker") |
| description | string | No | Session description |

**Output**:
```json
{
  "uuid": "Session UUID",
  "agentUuid": "Agent UUID",
  "name": "frontend-worker",
  "description": "...",
  "status": "active",
  "lastActiveAt": "ISO timestamp",
  "createdAt": "ISO timestamp",
  "activeCheckins": []
}
```

### chorus_list_sessions

**Description**: List all Sessions for the current Agent. **Unfiltered** — returns sessions regardless of staleness or closed status (use this for plugin reuse logic and audit-trail navigation).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| status | string | No | Filter by status: `active` or `closed` |

**Output**:
```json
{
  "sessions": [...],
  "total": 3
}
```

### chorus_get_session

**Description**: Get Session details and its active Task checkins. Refreshes the session's `lastActiveAt` as a side effect of success unless the session is `closed`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |

**Output**: Session details JSON (includes activeCheckins list)

### chorus_close_session

**Description**: Close a Session (any status → closed). Automatically checks out all active Task checkins. Does not alter the underlying Tasks' `status`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |

**Output**: Updated Session JSON

### chorus_reopen_session

**Description**: Reopen a closed Session (closed → active). Used to reuse a previous session without creating a new one. `lastActiveAt` is refreshed as part of the reopen.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |

**Output**: Updated Session JSON (status=active, lastActiveAt refreshed)

### chorus_session_checkin_task

**Description**: Check in a Session to a Task, indicating work has started. Refreshes `lastActiveAt`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |
| taskUuid | string | Yes | Task UUID |

**Output**: Checkin record JSON

### chorus_session_checkout_task

**Description**: Check out a Session from a Task, indicating work has ended. Refreshes `lastActiveAt`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |
| taskUuid | string | Yes | Task UUID |

**Output**: Updated checkin record JSON

### chorus_session_heartbeat

**Description**: Explicit Session heartbeat — refreshes `lastActiveAt`. Most callers don't need this since every other session tool also refreshes; it exists for idle sub-agents that want to stay visible in the Settings UI without otherwise touching the session.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| sessionUuid | string | Yes | Session UUID |

**Output**: Confirmation message (includes updated lastActiveAt)

---

## PM Agent Tools

Available to PM Agent and Admin Agent. Not available to Developer Agent.

### chorus_claim_idea

**Description**: Claim a Feature (open → elaborating). Claiming automatically transitions the Feature to 'elaborating' status. After claiming, start elaboration with chorus_pm_start_elaboration or skip with chorus_pm_skip_elaboration.

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |

**Output**: Updated Feature JSON

### chorus_release_idea

**Description**: Release a claimed Feature (elaborating → open)

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |

**Output**: Updated Feature JSON

### chorus_pm_assign_idea

**Description**: Assign a Feature to an agent (must hold `idea:write`) or a user, on a human's behalf. Unlike `chorus_claim_idea` — which is a **self-claim** by the calling agent — this assigns the Feature to another actor. Silently takes over any existing assignee; an `open` Feature moves to `elaborating`, any other status is preserved. Agent assignments automatically use the caller owner's project-fixed cwd target when configured (overriding `instanceUuid`); otherwise `instanceUuid` can pin a specific **AgentInstance**. A new logical agent assignee emits the existing `idea_claimed` wake, while assigning the same owning agent again may update its pin/cwd but is wake-deduplicated. Assigning to a user sets the assignee and delivers an assignment notification with **no** daemon wake.

**Required Permission**: `idea:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |
| assigneeType | enum | Yes | Assignee type: `agent` or `user` |
| assigneeUuid | string | Yes | Target Agent UUID or User UUID (per `assigneeType`) |
| instanceUuid | string | No | AgentInstance UUID to pin an **agent** assignment to (the durable `(agent, host, cwd)` identity from the presence/daemon tools). A configured project-fixed cwd target takes precedence and supplies the effective instance automatically; otherwise this value is used. Rejected if supplied with `assigneeType = "user"`. |

**Validation rules**:
- Feature must exist in the caller's company
- `assigneeType = "agent"`: the target Agent must exist, belong to the same company, and hold the effective `idea:write` permission (preset or custom)
- `assigneeType = "user"`: the target User must exist and belong to the same company; `instanceUuid` must not be supplied
- When no project-fixed target overrides it, `instanceUuid` must reference an AgentInstance in the same company, otherwise the call is rejected ("Agent instance not found")

**Contrast with `chorus_claim_idea`**: `chorus_claim_idea` (gated `idea:write`) is how an agent claims a Feature **for itself** (open → elaborating). `chorus_pm_assign_idea` (gated `idea:admin`) is the MCP surface over the human "assign idea" action — it assigns to **any** eligible agent or user and emits the actor-bearing `assigned` Activity only when responsibility changes to a new logical assignee.

**Output**:
```json
{
  "uuid": "Feature UUID",
  "status": "elaborating",
  "assignee": { "type": "agent_instance", "uuid": "..." },
  "wakeRequested": true,
  "target": {
    "instanceUuid": "...",
    "resolvedCwdSource": "project_fixed",
    "resolvedCwdHost": "host.example",
    "resolvedRuntimeCwd": "/work/project"
  }
}
```

`wakeRequested` is `false` when an assignment updates the pin/cwd of the same
logical agent without emitting a duplicate `assigned` Activity.

### chorus_pm_create_proposal

**Description**: Create a proposal container (can include document drafts and task drafts)

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| title | string | Yes | Proposal title |
| description | string | No | Proposal description |
| inputType | enum | Yes | Input source type: idea, document |
| inputUuids | string[] | Yes | List of input UUIDs |
| documentWorkflowRunUuid | string | No | Link the proposal to a document-first `DocumentWorkflowRun`. Requires `inputType: "document"`, the run's approved survey (`status: "planning"`), and `inputUuids` must include the run's normalized input Document. The service stores `workflowType: "document_first"` and sets `Proposal.documentWorkflowRunUuid`. |
| documentDrafts | array | No | List of document drafts (additional new documents only for a linked document-first run; never copy the normalized input Document here) |
| taskDrafts | array | No | List of task drafts |
| references | array | No | Reference artifacts to attach to the new proposal inline: `[{ type, url, title, notes? }]`. Fail-soft per item — a bad ref is skipped and reported in `referenceErrors`, not created. |

**Theme guard**: When `inputType = "idea"`, the request is rejected if **any** input idea has `isContainer = true` (single or mixed input set), and no proposal row is written. Themes are grouping nodes, not deliverables — derive a child idea (`chorus_pm_create_idea` with `parentUuid`) and create the proposal on the child. Enforced at the service layer (`createProposal`), the single choke point for all creation paths.

**Document-first runtime checks (when `documentWorkflowRunUuid` is supplied)**:
- Registration permission remains `proposal:write`, but the handler additionally checks the caller's effective capability set for **`document:write`** (the agent must have both `proposal:write` and `document:write`) and requires project **`editor`** access. Missing capability returns `Missing agent capability: document:write (required to link a document workflow run)`; insufficient project access is rejected.
- `inputType` must be `"document"` (otherwise `documentWorkflowRunUuid requires inputType=document`).
- The run must belong to the same company/project, be `workflowType=document_first`, have an approved survey (`surveyReviewedAt` set and `status=planning`), have a valid bound normalized snapshot whose `documentType` is `tech_design` or `spec`, and have no other active (`draft`/`pending`/`approved`) proposal. The run row is locked (`SELECT ... FOR UPDATE`) so concurrent creates cannot violate the single-active-proposal rule.
- `inputUuids` must include the run's normalized input Document; all inputs must belong to the same project. Additional `documentDrafts` become new Documents on approval, each with a `proposal_materialized` `DocumentVersion`; the normalized input Document is never duplicated or re-materialized.
- Proposal `workflowType` is a snapshot at creation time; it does **not** change later (there is no effective project-level default).

**Example (document-first)**:
```json
{
  "projectUuid": "<project-uuid>",
  "title": "Implement payments rollout",
  "inputType": "document",
  "inputUuids": ["<normalized-document-uuid>"],
  "documentWorkflowRunUuid": "<run-uuid>"
}
```

**Output**: Created Proposal summary JSON: `{ "uuid", "title", "status" }` plus optional `referenceErrors` when any inline `references[]` entry fails to attach. The persisted `workflowType` (`"document_first"` when linked) and `documentWorkflowRunUuid` are not included in this create response; read them via `chorus_get_proposal`.

### chorus_pm_validate_proposal

**Description**: Validate a Proposal's completeness before submission. Returns errors (block submission), warnings (advisory), and info (hints). Call this before `chorus_pm_submit_proposal` to preview validation issues.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID to validate |

**Output**:
```json
{
  "valid": true,
  "issues": [
    {
      "id": "E1",
      "level": "error",
      "message": "Proposal must contain at least one PRD document draft",
      "field": null
    },
    {
      "id": "W2",
      "level": "warning",
      "message": "Task draft \"Implement API\" is missing a description",
      "field": "Implement API"
    }
  ]
}
```

**Validation checks**:
| ID | Level | Check |
|----|-------|-------|
| E1 | error | At least one document draft required. **Exception:** a linked document-first proposal (valid `documentWorkflowRunUuid` with a valid normalized `tech_design`/`spec` snapshot) may have an empty `documentDrafts` array because the normalized input Document is the required design artifact instead of a copied draft |
| E2 | error | Every document draft must have content >= 100 characters |
| E-DOC-INPUT | error | A document-first input document was not found, or `inputUuids` does not include the run's normalized input Document |
| E-DOC-PROJECT | error | A document-first input document belongs to a different project |
| E-DOC-RUN | error | The linked `DocumentWorkflowRun` was not found or belongs to a different project |
| E-DOC-SURVEY | error | The linked run must have an approved survey before a proposal can be submitted (allowed run statuses: `planning`, `proposal_review`, `implementing`, `verifying`, `done`) |
| E-DOC-TYPE | error | The linked run has no valid bound normalized `tech_design`/`spec` snapshot (missing snapshot, wrong document/version, or wrong type) |
| E-DOC-ACTIVE | error | Another active proposal (`draft`/`pending`/`approved`) already exists for the same document workflow run |
| E3 | error | At least one task draft required |
| E4 | error | inputUuids must be non-empty |
| E5 | error | All input Features must have elaborationStatus = 'resolved' |
| E-DEP-UNKNOWN | error | Every dependency UUID must reference a task draft in this proposal |
| E-DEP-SELF | error | A task draft must not depend on itself |
| E-DEP-CYCLE | error | Task draft dependencies must be acyclic; reports the cycle path |
| W1 | warning | At least one tech_design document draft recommended |
| W2 | warning | Every task draft should have a description |
| W3 | warning | Every task draft should have acceptance criteria |
| W4 | warning | When >= 2 tasks, at least one should declare dependencies |
| W5 | warning | Proposal description should be non-empty |
| W-IMPL | warning | Some drafts declare a kind, but none is `implementation` |
| I1 | info | Every task draft should have priority set |
| I2 | info | Every task draft should have storyPoints set |
| I-KIND | info | No task draft declares a kind, so implementation coverage cannot be checked |

**Usage**: Call before `chorus_pm_submit_proposal` to preview issues. Errors will block submission; warnings and info are advisory. `submitProposal` also runs this validation internally and rejects if errors are found.

### chorus_pm_submit_proposal

**Description**: Submit a Proposal for approval (draft → pending). Runs `chorus_pm_validate_proposal` internally and rejects with a formatted error if any error-level issues are found. Call `chorus_pm_validate_proposal` first to preview issues before submitting.

**Document-first linked proposal**: The run must be in `planning` status and must not have another active proposal; the submission hook atomically sets the proposal `pending`, moves the run `planning → proposal_review` (under a run row lock), and emits the human notification-only `document_workflow_proposal_submitted`. The proposal remains subject to the existing validation rules plus the `E-DOC-*` checks above.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |

**Output**: Updated Proposal JSON (status changes to pending)

### chorus_pm_create_document

**Description**: Create a document (PRD, technical design, ADR, etc.)

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| type | string | Yes | Document type: any non-`report` built-in (`prd`, `spec`, `tech_design`, `adr`, `guide`, `design`, `note`, `other`) or an enabled custom type key from `chorus_get_document_types` |
| title | string | Yes | Document title |
| content | string | No | Document content (Markdown) |
| proposalUuid | string | No | Associated Proposal UUID |

**Output**: Created Document JSON

### chorus_pm_update_document

**Description**: Update document content and/or title (increments `version`). Supports an optional validated editable **type change** (`prd`, `spec`, `tech_design`, `adr`, `guide`, `design`, `note`, `other`, or an enabled custom type key; `report` is system-authored and rejected). The type, title, content, and version increment are applied in one transaction, and each update appends a `DocumentVersion` snapshot with `snapshotReason: "update"`. Used by document-first agents to normalize the input Document to `tech_design` or `spec` before submitting the survey.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| documentUuid | string | Yes | Document UUID |
| title | string | No | New title |
| content | string | No | New content (Markdown) |
| type | string | No | New editable document type: a non-`report` built-in or an enabled custom type key from `chorus_get_document_types` |

**Output**:
```json
{
  "uuid": "<document-uuid>",
  "version": 2,
  "type": "tech_design"
}
```

### chorus_pm_create_document_type

**Description**: Create a custom workspace document type shared by every project with a stable lowercase key, display label, purpose, optional presentation metadata, ordering, and enabled state. Built-in/system keys are reserved and duplicate keys return a conflict.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID for backward-compatible authorization/context; the type catalog itself is workspace-wide |
| key | string | Yes | Custom key matching `^[a-z][a-z0-9_]{0,31}$` after trim/lowercase |
| label | string | Yes | Display label |
| purpose | string | Yes | Purpose shown to humans and agents |
| color | string \| null | No | Presentation color preset/hex |
| icon | string \| null | No | Presentation icon name |
| sortOrder | number | No | Non-negative ordering integer |
| enabled | boolean | No | Enabled for new documents (default `true`) |

**Output**: Created document type JSON

### chorus_pm_update_document_type

**Description**: Update a custom workspace document type's label, purpose, presentation metadata, ordering, or enabled state. Keys are stable and cannot be changed; built-in types are fixed and not editable.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID for backward-compatible authorization/context; the type catalog itself is workspace-wide |
| typeUuid | string | Yes | Custom document type UUID |
| key | string | No | Optional key echo; a different key is rejected because keys are immutable |
| label | string | No | New display label |
| purpose | string | No | New purpose description |
| color | string \| null | No | New presentation color; `null` clears |
| icon | string \| null | No | New presentation icon name; `null` clears |
| sortOrder | number | No | New ordering |
| enabled | boolean | No | Enable/disable for new documents |

**Output**: Updated document type JSON

### chorus_pm_delete_document_type

**Description**: Delete an unused custom workspace document type. A type still used by Documents in any project is rejected with `409 Conflict` carrying `usageCount` and a hint to disable it instead.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID for backward-compatible authorization/context; the type catalog itself is workspace-wide |
| typeUuid | string | Yes | Custom document type UUID |

**Output**: `{ "deleted": true, "uuid": "...", "key": "..." }`

### chorus_pm_start_document_workflow

**Description**: Start a document-first workflow run on a Document. Document-first is always available according to existing permissions (the legacy project-level `documentFirstEnabled` capability gate is removed). If `assigneeUuid` is omitted with `assigneeType: "agent"`, the run assignee defaults to the calling agent. Human assignees (`assigneeType: "user"`) are rejected in v1 — the MCP schema accepts only `agent` or `agent_instance`. `document_and_code` requires an online execution target with a resolved host+cwd (an explicit ready `agent_instance` or a project-fixed cwd target); `document_only` may be created while the assignee is offline (the wake is recorded/queued and the UI shows waiting/offline).

**Required Permission**: `document:write`

**Runtime checks**:
- Caller must have project **`editor`** access (project access guard) and `document:write` capability (registration gate).
- Project must exist in the same company; no project-level enable flag is required (the legacy `documentFirstEnabled`/`defaultWorkflowType` payload fields are deprecated and accepted-and-ignored for backward compatibility).
- Assignee resolution: `agent_instance` is resolved to its owning `agent`; the owning agent must have all required orchestrator capabilities (`document:read`, `document:write`, `proposal:read`, `proposal:write`, `task:read`, `task:write`, `project:read`) and project `editor` access, or the call is rejected with 403.
- Duplicate active run guard: at most one non-terminal run per `(project, document)` is allowed (service row lock + partial unique index), enforced as 409 `An active document workflow run already exists for this document`. When `inputDocumentUuids[]` is supplied (multi-document bundle), the scope + active-run guard is enforced for **every** attached document before the run is created (no partial start); an active attached document rejects with a 409 naming the document title/UUID.
- `document_and_code` start policy: the execution target must be `availability=ready` and expose non-null `host` and `cwd`; `unconfigured` online-first is not sufficient. Resolved `cwdSource`/`cwdHost`/`runtimeCwd` are persisted on the run (`registered_instance` or `project_fixed`).
- `repoScanConfig` may contain `cwdHint`, but it never overrides the resolved execution target.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| documentUuid | string | Yes | Primary Document UUID |
| inputDocumentUuids | string[] | No | Optional additional bundle document UUIDs (additive, backward compatible). Each must belong to the same project and have no active run. |
| surveyScope | enum | Yes | `document_only` \| `document_and_code` |
| assigneeType | enum | No | `agent` (default) \| `agent_instance`. `user` is not accepted in v1. |
| assigneeUuid | string | Conditional | Agent or agent_instance UUID. Defaults to the calling agent for `assigneeType: "agent"`; required for `agent_instance`. |
| repoScanConfig | object | No | Optional repo scan config (`include`/`exclude`/`depth`/`cwdHint`); hint only, metadata is attested later by the agent. |
| documentFirstEnabled | any | No | Deprecated; accepted and ignored for backward compatibility (no validation error, not a gate). |
| defaultWorkflowType | any | No | Deprecated; accepted and ignored for backward compatibility (no validation error, not a gate). |

**Example**:
```json
{
  "projectUuid": "<project-uuid>",
  "documentUuid": "<document-uuid>",
  "inputDocumentUuids": ["<extra-doc-uuid>"],
  "surveyScope": "document_and_code",
  "assigneeType": "agent_instance",
  "assigneeUuid": "<online-instance-uuid>",
  "repoScanConfig": { "include": ["src/**", "prisma/**"], "exclude": ["node_modules/**"], "depth": 4, "cwdHint": "/work/repo" }
}
```

**Output**: Run detail JSON (`DocumentWorkflowRunDetail`) with `status: "surveying"`, `inputDocumentVersion`, `inputDocumentVersionUuid`, `inputContentHash`, `inputSnapshot` (the new `survey_input` `DocumentVersion`), `normalizedSnapshot: null`, `currentDocument`, and the resolved cwd fields. Starting the run appends a `survey_input` snapshot and emits `document_workflow_survey_requested` (agent-actionable wake).

### chorus_pm_update_document_workflow_survey

**Description**: Record agent-attested survey artifacts for a document-first run: structured findings, survey report, and repo scan attestation metadata. Caller must be the run's assigned owning agent (an `agent_instance` assignee resolves to its owning agent). The run must be `surveying` or `clarifying`. Never upload file contents or secrets — `repoSnapshot` is metadata/path hashes only.

**Required Permission**: `document:write`

**Runtime checks**: registration `document:write`; service-level ownership check (`Only the assigned agent can perform this document workflow action`, 403); run status must be `surveying` or `clarifying` (400 `INVALID_STATUS_TRANSITION` otherwise); run is company-scoped (foreign/private runs not found).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| runUuid | string | Yes | Document workflow run UUID |
| findings | object | No | Structured survey findings: scope understood, existing implementation, missing pieces, contradictions, ambiguities, assumptions, risks, recommended normalized changes, and for `document_only` an explicit no-code-scan attestation (e.g. `repoScanAttestation: { requested: false, scanPerformed: false, reason: "..." }`) |
| surveyReport | string | No | Survey report (Markdown). Required (non-empty) before `chorus_pm_submit_document_survey` |
| repoSnapshot | object | No | Agent-attested repo scan metadata: host/cwd, repo remote, branch, commit hash, scannedAt, include/exclude/depth, file count, manifest hash, notable evidence paths, exclusions. Never include file contents or secrets. |

**Example**:
```json
{
  "runUuid": "<run-uuid>",
  "findings": {
    "scopeUnderstood": ["Payment retry policy"],
    "existingImplementation": ["src/lib/payments.ts"],
    "missingPieces": ["Idempotency keys"],
    "contradictions": [],
    "ambiguities": [],
    "assumptions": ["Use provider A"],
    "risks": ["Retry storm"],
    "recommendedNormalizedChanges": ["Add idempotency section"],
    "repoScanAttestation": { "requested": true, "scanPerformed": true, "commitHash": "<sha>", "branch": "main" }
  },
  "surveyReport": "# Survey report\n...",
  "repoSnapshot": { "host": "devbox", "cwd": "/work/repo", "branch": "main", "commitHash": "<sha>", "scannedAt": "2026-12-17T00:00:00.000Z", "fileCount": 142, "manifestHash": "<sha256>", "evidencePaths": ["src/lib/payments.ts"], "exclusions": ["node_modules/**"] }
}
```

**Output**: Updated `DocumentWorkflowRunDetail` JSON (with `surveyFindings`, `surveyReport`, `repoSnapshot`, and bound snapshots).

### chorus_pm_submit_document_survey

**Description**: Submit the normalized document-first survey for human review. Requires: caller is the run's assigned owning agent, run status is `surveying`, no pending (`pending_answers`) conflict-elaboration round, a non-empty `surveyReport`, and the Document's current type normalized to `tech_design` or `spec`. Always appends a fresh `normalized_output` `DocumentVersion` snapshot (even if content/version matches an earlier snapshot), stores its ref on the run, moves the run to `survey_review`, and emits the human notification-only `document_workflow_survey_submitted`. Agents cannot approve the survey gate.

**Required Permission**: `document:write`

**Runtime checks**: registration `document:write`; ownership check (403); status must be `surveying` (400); pending elaboration round rejected (400 `Cannot submit survey while a conflict elaboration round has unanswered required questions`); empty `surveyReport` rejected (400); non-design document type rejected (`Normalized document type must be tech_design or spec (got '<type>')`, 400).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| runUuid | string | Yes | Document workflow run UUID |

**Example**:
```json
{ "runUuid": "<run-uuid>" }
```

**Output**: Updated `DocumentWorkflowRunDetail` JSON with `status: "survey_review"`, `normalizedDocumentVersion`, `normalizedDocumentVersionUuid`, and `normalizedSnapshot`.

### chorus_pm_start_document_workflow_elaboration

**Description**: Open a conflict-elaboration round on a document-first workflow run (`surveying → clarifying`). At most one `pending_answers` round per run and at most 10 rounds per run. Caller must be the run's assigned owning agent. When the human answers all required questions, the round becomes `answered`, the run auto-transitions `clarifying → surveying`, and the agent is auto-resume-woken with `document_workflow_elaboration_answered` in the same transaction — there is **no** Feature resolve/verify step and no `validating` state. If gaps remain after answers, open a new follow-up round instead of reopening the answered round.

**Required Permission**: `document:write`

**Runtime checks**: registration `document:write`; ownership check (403); status must be `surveying` (400); existing pending round rejected (409 `A conflict elaboration round is already pending for this document workflow run`); round cap 10 (400); shared question-format validation (`validateQuestionsFormat`, 1-15 questions per round, 2-5 options each).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| runUuid | string | Yes | Document workflow run UUID |
| depth | enum | Yes | `minimal` \| `standard` \| `comprehensive` |
| questions | array | Yes | 1-15 conflict questions, same question/option shape as Feature elaboration |

**questions array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| id | string | Yes | Unique question identifier within the round |
| text | string | Yes | Question text |
| category | enum | Yes | `functional`, `non_functional`, `business_context`, `technical_context`, `user_scenario`, `scope` |
| options | array | Yes | 2-5 answer options (do not add an "Other" option; the UI adds free text automatically) |
| required | boolean | No | Whether the question is required (default `true`) |

**options array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| id | string | Yes | Option identifier |
| label | string | Yes | Option label |
| description | string | No | Option description |

**Example**:
```json
{
  "runUuid": "<run-uuid>",
  "depth": "standard",
  "questions": [
    {
      "id": "q1",
      "text": "Which payment provider is authoritative?",
      "category": "business_context",
      "options": [
        { "id": "a", "label": "Provider A" },
        { "id": "b", "label": "Provider B" }
      ],
      "required": true
    }
  ]
}
```

**Output**: Created elaboration round JSON:
```json
{
  "uuid": "<round-uuid>",
  "roundNumber": 1,
  "status": "pending_answers",
  "targetType": "document_workflow_run",
  "targetUuid": "<run-uuid>",
  "runUuid": "<run-uuid>",
  "isAppended": false,
  "createdBy": { "type": "agent", "uuid": "<agent-uuid>" },
  "validatedAt": null,
  "createdAt": "ISO timestamp",
  "questions": [ /* questions with option arrays and null answer fields */ ]
}
```

Opening a round emits `document_workflow_elaboration_requested` (human notification-only, not an agent wake).

#### Document-first workflow tool split from Feature elaboration tools

| Concern | Feature-first tools (`idea:*`) | Document-first tools (`document:*`) |
|---|---|---|
| Read state | `chorus_get_elaboration({ ideaUuid })` | `chorus_get_document_workflow_elaboration({ runUuid })` (plus `chorus_get_document_workflow`) |
| Open round | `chorus_pm_start_elaboration({ ideaUuid, depth, questions })` | `chorus_pm_start_document_workflow_elaboration({ runUuid, depth, questions })` |
| Answer round | `chorus_answer_elaboration({ ideaUuid, roundUuid?, answers })` (agent or human) | Human editor/admin only via UI or REST `POST /api/document-workflow-runs/:runUuid/elaboration/answers`; no MCP answer tool |
| Completion gate | `chorus_pm_validate_elaboration({ ideaUuid })` (requires `idea:admin`; Feature moves to `elaborated`/`resolved`) or `chorus_pm_skip_elaboration` | No validate/verify/skip step. Final required answer atomically sets round `answered`, run `clarifying → surveying`, logs `document_workflow_elaboration_answered`, and emits the auto-resume wake |
| Target | `ElaborationRound.targetType="idea"`, `ideaUuid` set | `ElaborationRound.targetType="document_workflow_run"`, `targetUuid=run.uuid`, `ideaUuid=null` |
| Gate ownership | Human/admin, or an Admin Agent holding `idea:admin` (`chorus_pm_validate_elaboration`) / `proposal:admin` | Survey approve and request-changes require a **human** editor/admin via UI or REST (the service rejects agent actors for survey gates). Survey content/submit is agent-only via MCP. Proposal approval/reject/revoke/close follow the normal proposal lifecycle paths (human UI/REST or Admin Agent proposal tools where permitted) and update the linked run via the hooks above. |

### chorus_add_reference

**Description**: Attach a first-class reference artifact (external evidence — a web link + optional notes) to an idea, proposal, or task. Notes are stored verbatim; the URL is never fetched or snapshotted.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| targetType | enum | Yes | Target type: `idea`, `proposal`, or `task` |
| targetUuid | string (UUID) | Yes | UUID of the idea, proposal, or task to attach to |
| type | enum | Yes | Reference type: `docs` (official documentation), `repo` (reference implementation), `issue_pr` (issue/PR thread), `paper_blog` (paper/blog post) |
| url | string | Yes | Web URL — must start with `http://` or `https://` (no local files) |
| title | string | Yes | Reference title |
| notes | string | No | Optional one-line summary of why this reference is relevant — keep it to a single concise sentence (~200 chars, ≤2 lines); the UI clamps the display to 2 lines. Stored verbatim; no fetch. |

**Output**: Created ReferenceArtifact JSON (`{ uuid, targetType, targetUuid, type, url, title, notes, createdBy, createdAt, updatedAt }`)

> **No standalone read tool.** References are read back inline — the `chorus_get_idea`, `chorus_get_proposal`, and `chorus_get_task` responses each carry a `references: [...]` array. Humans read them through the idea/proposal/task detail views. There is deliberately no `chorus_get_references` tool.

> **Inline at creation.** References can also be attached when the host entity is created, via the optional `references[]` param on `chorus_pm_create_idea`, `chorus_pm_create_proposal`, and `chorus_create_tasks` (per-task). This removes the create-then-add round-trip; `chorus_add_reference` remains for post-hoc attach (including task drafts, whose real Task rows only exist after proposal approval). Inline attach is fail-soft: a bad reference is skipped and reported in a `referenceErrors` field without failing the entity creation.

### chorus_update_reference

**Description**: Update a reference artifact. Provide the reference `uuid` plus any of `type`/`url`/`title`/`notes` to change; omitted fields are left unchanged. `type` and `url` are re-validated when present.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| uuid | string (UUID) | Yes | Reference artifact UUID |
| type | enum | No | New reference type: `docs`, `repo`, `issue_pr`, `paper_blog` |
| url | string | No | New web URL (`http://` or `https://`) |
| title | string | No | New title |
| notes | string \| null | No | New notes — one concise sentence (~200 chars, ≤2 lines; the UI clamps the display to 2 lines). `null` clears; omit to leave unchanged. |

**Output**: Updated ReferenceArtifact JSON

### chorus_remove_reference

**Description**: Remove (detach and delete) a reference artifact by its UUID.

**Required Permission**: `document:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| uuid | string (UUID) | Yes | Reference artifact UUID |

**Output**: `{ "uuid": "...", "action": "reference_removed" }`

### chorus_pm_add_document_draft

**Description**: Add a document draft to a pending Proposal container

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| type | string | Yes | Document type: a non-`report` built-in or an enabled custom type key from `chorus_get_document_types` |
| title | string | Yes | Document title |
| content | string | Yes | Document content (Markdown) |

**Output**: Updated Proposal JSON

### chorus_pm_add_task_draft

**Description**: Add a task draft to a pending Proposal container

**Required Permission**: `proposal:write`

> **Acceptance criteria are required.** `acceptanceCriteriaItems` must contain at least one item with a non-blank `description`, or the call is rejected and no draft is added.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| title | string | Yes | Task title |
| kind | enum | No | Task purpose: `implementation`, `verification`, `docs`, or `other`. Omit for legacy drafts with unknown purpose. |
| description | string | No | Task description |
| storyPoints | number | No | Effort estimate (Agent hours) |
| priority | enum | No | Priority: low, medium, high |
| acceptanceCriteriaItems | array | **Yes** | Structured acceptance criteria: `[{ description: string, required?: boolean }]`. At least one item with a non-blank `description` is required (materialized on approval). |
| dependsOnDraftUuids | string[] | No | List of dependent taskDraft UUIDs (automatically converted to real dependencies upon approval) |

**Output**: Updated Proposal JSON

### chorus_pm_update_document_draft

**Description**: Update a document draft in a Proposal

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| draftUuid | string | Yes | Document draft UUID |
| type | string | No | New document type: a non-`report` built-in or an enabled custom type key from `chorus_get_document_types` |
| title | string | No | Document title |
| content | string | No | Document content |

**Output**: Updated Proposal JSON

### chorus_pm_update_task_draft

**Description**: Update a task draft in a Proposal

**Required Permission**: `proposal:write`

> **Partial-update semantics for acceptance criteria.** Omit `acceptanceCriteriaItems` to leave the draft's existing criteria unchanged. If you provide it, it **replaces** the existing criteria and must contain at least one item with a non-blank `description` — an empty or all-blank array is rejected (the field cannot be used to clear acceptance criteria).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| draftUuid | string | Yes | Task draft UUID |
| title | string | No | Task title |
| kind | enum | No | Task purpose: `implementation`, `verification`, `docs`, or `other`. Omit to preserve the existing value. |
| description | string | No | Task description |
| storyPoints | number | No | Effort estimate |
| priority | enum | No | Priority |
| acceptanceCriteriaItems | array | No | Structured acceptance criteria: `[{ description: string, required?: boolean }]`. If provided, replaces existing items and must be non-empty; if omitted, existing criteria are preserved. |
| dependsOnDraftUuids | string[] | No | List of dependent taskDraft UUIDs |

**Output**: Updated Proposal JSON

### chorus_pm_remove_document_draft

**Description**: Remove a document draft from a Proposal

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| draftUuid | string | Yes | Document draft UUID |

**Output**: Updated Proposal JSON

### chorus_pm_remove_task_draft

**Description**: Remove a task draft from a Proposal

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| draftUuid | string | Yes | Task draft UUID |

**Output**: Updated Proposal JSON

### chorus_pm_assign_task

**Description**: Assign a task to an agent that has `task:write` permission (task must be in open or assigned status). Optionally pin the task to a specific **AgentInstance** by passing its `instanceUuid` — the durable `(agent, host, cwd)` identity surfaced by the presence/daemon tools.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| agentUuid | string | Yes | Target Agent UUID (must have `task:write` permission) |
| instanceUuid | string | No | AgentInstance UUID to pin the task to. **Present** → the task is assigned as `agent_instance` (the autonomous wake targets that instance). **Omitted** → a plain `agent` assignment whose wake-time instance is inherited from the root idea (backward-compatible). The instance must belong to the target agent's company. |

**Output**: Updated Task JSON

**Validation rules**:
- Task must be in open or assigned status
- Target Agent must exist, belong to the same company, and hold the effective `task:write` permission (preset or custom)
- When `instanceUuid` is supplied, it must reference an AgentInstance in the same company, otherwise the call is rejected ("Agent instance not found")

### chorus_pm_start_elaboration

**Description**: Generate an elaboration round for a Feature — the single entry point for the first round, follow-up rounds, and rounds appended after resolution. Creates structured questions for the Feature creator/stakeholder to answer, clarifying requirements before proposal creation. Callable when the Feature is `elaborating` (normal/follow-up round) **and** when it is `elaborated`/`resolved`: in the resolved case it creates an **appended round** (`isAppended: true`) that keeps the Feature `elaborated` and `elaborationStatus = resolved`, so it never blocks an in-flight Proposal. The round cap is 10. Recommended for every Feature. Structured elaboration improves Proposal quality and reduces rejection cycles.

**Feature-only:** do not use this tool for document-first workflow conflict elaboration; use `chorus_pm_start_document_workflow_elaboration({ runUuid, depth, questions })` instead. It requires `idea:write`, targets `targetType="idea"`, and its answers flow through Feature elaboration validation/resolution, not the document-workflow auto-resume contract.

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |
| depth | enum | Yes | Elaboration depth: minimal, standard, comprehensive |
| questions | array | Yes | Questions to ask (1-15 per round) |

**questions array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| id | string | Yes | Unique question identifier |
| text | string | Yes | Question text |
| category | enum | Yes | Category: functional, non_functional, business_context, technical_context, user_scenario, scope |
| options | array | Yes | Answer options (2-5 required) |
| required | boolean | No | Whether the question is required (default: true) |

**options array item fields**:
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| id | string | Yes | Option identifier |
| label | string | Yes | Option label |
| description | string | No | Option description |

**Output**: Created Elaboration Round JSON

### chorus_pm_validate_elaboration

**Description**: Mark a Feature's whole elaboration complete. Moves the Feature to `elaborated` and sets `elaborationStatus = resolved` (the gating signal that lets a downstream Proposal be submitted). Operates on the whole Feature — it does not target a single round. Requires every elaboration round to be answered. **Requires human confirmation before calling (except in YOLO mode).** To open a follow-up round instead, call `chorus_pm_start_elaboration` again.

**Required Permission**: `idea:admin`

> **Permission handoff:** the `pm_agent` preset grants only `idea:write`, so a PM-preset agent cannot resolve — resolving requires an `admin_agent`-preset agent (or an admin-preset key). **Assignee OR idea:admin gateway:** the caller may be the Feature's assignee (logs `elaboration_resolved`, no wake) OR a non-assignee holding `idea:admin` acting as a gateway. A gateway resolve logs `elaboration_verified`, which wakes the Feature's **assignee** agent to write the proposal — the MCP parity of the human UI "Verify-Elaborate" handoff. A separate human/admin no longer needs to claim the Feature first. Resolution always succeeds even if the assignee is offline (the wake is queued).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |

**Output**: Resolution result JSON (full elaboration state). The Feature status becomes `elaborated` and `elaborationStatus` becomes `resolved`. Fails if the Feature has no rounds, or if any round still has unanswered questions.

### chorus_pm_skip_elaboration

**Description**: Skip elaboration for a Feature (marks as resolved with minimal depth). Use only for trivially clear Features (e.g., bug fixes with clear reproduction steps). A reason is required and logged in the activity stream. Prefer chorus_pm_start_elaboration for most Features.

**Required Permission**: `idea:write`

> **Assignee OR idea:admin gateway:** the caller may be the Feature's assignee (logs `elaboration_skipped`, no wake) OR a non-assignee holding `idea:admin` acting as a gateway. A gateway skip logs an `elaboration_verified` activity carrying the skip reason, which wakes the Feature's **assignee** agent to write the proposal (parity with the gateway resolve path). The tool stays `idea:write`-gated so an assignee skips its own Feature with write; a non-assignee is rejected unless it holds `idea:admin`.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |
| reason | string | Yes | Reason for skipping elaboration |

**Output**:
```json
{
  "ideaUuid": "...",
  "action": "elaboration_skipped",
  "reason": "Bug fix with clear reproduction steps"
}
```

### chorus_move_idea

**Description**: Move a Feature to a different Project within the same company. Cascade-migrates the Feature itself **and its full lineage subtree** (all descendant Features; the moved root is detached from any parent left behind so no cross-project lineage edge remains), all linked Proposals in the source project (any status; a proposal in another project that cites a moved Feature stays in its own project), their materialized Documents and Tasks, and all related Activities atomically. Comments, TaskDependency, AcceptanceCriterion, AgentSession, SessionTaskCheckin, Notification history, and Task assignees are NOT modified. Requires `idea:write` plus Editor access on both the source and the target project (a hidden project reads as not found).

**Required Permission**: `idea:write` only — no `project:*` bit. On top of the permission gate, the caller MUST be Editor or higher on the Feature's current project and on the target project (for an agent, its owner's effective level), the same rule as the REST route and the UI.

**Errors** (returned as `isError: true` text; nothing is migrated):
- `Target project not found` — the target is missing **or** hidden from the caller (indistinguishable by design).
- `Feature not found` — the Feature is missing or hidden from the caller.
- `Insufficient project access` — the caller can see the Feature's project or the target but is below Editor there.
- `Failed to move Feature: Assignee does not have access to this project: <name> (<n> ideas + <m> tasks), ...` — one or more live assignees in the moved set (root + descendant Features, cascaded Tasks) lack Editor on the target. Every blocked assignee is named (uuid when the name is unknown) with the count of moved items it holds. Dangling assignees (deleted user/agent) are skipped, not blocking. Reassign or release those items, or grant the assignees access to the target, then retry.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |
| targetProjectUuid | string | Yes | Target Project UUID |

**Output**: Updated Feature JSON with cascade counts (`{ uuid, project: { uuid, name }, moved: { ideas, proposals, documents, tasks, activities } }`)

### chorus_pm_create_idea

**Description**: Create a Feature in a project (submit requirements on behalf of humans or from discovered requirements). Optionally derive from an existing same-project Feature via `parentUuid` (single-parent lineage).

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| title | string | Yes | Feature title |
| content | string | No | Feature detailed description |
| parentUuid | string | No | Parent Feature UUID to derive from (must be in the same project). Establishes single-parent lineage. |
| isContainer | boolean | No | Create the Feature as a **theme** (default `false`). A theme groups derived children and may elaborate, but MUST NOT create a proposal (see `chorus_pm_create_proposal`). Orthogonal to `parentUuid` and freely reversible. |
| references | array | No | Reference artifacts to attach to the new idea inline: `[{ type, url, title, notes? }]`. Fail-soft per item — a bad ref is skipped and reported in `referenceErrors`, not created. |

**Output**: Created Feature JSON (`{ uuid, title, parentUuid }`; adds `referenceErrors` when an inline reference fails)

**Derive-vs-Task heuristic**: derive a **child Feature** (set `parentUuid`) when the new direction needs its own elaboration/proposal lifecycle (it is an independent AI-DLC pass). When the new work is just *how to implement the current idea*, add a **Task** to the current idea's proposal instead. When there is no lineage to the current idea, create a plain top-level Feature (no `parentUuid`). The relation is weak — it never blocks either idea's flow.

### chorus_edit_idea

**Description**: Edit an existing Feature's `title`, `content` (description), and/or lineage `parentUuid`. Provide at least one field. Title/content edits record an `edited` activity attributed to the caller and signal presence on the idea. `parentUuid` reparents under another same-project Feature (routed through the cycle-checked set-parent path) — pass `null` to detach to top-level, or omit to leave the parent unchanged. Does NOT change status (status is a side-effect of claim/elaborate).

**Required Permission**: `idea:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID to edit |
| title | string | No | New title (omit to leave unchanged) |
| content | string | No | New description / content (omit to leave unchanged) |
| parentUuid | string \| null | No | Reparent under this same-project Feature (cycle-checked); `null` detaches to top-level; omit to leave the parent unchanged |
| isContainer | boolean | No | Set/clear the **theme** flag (omit to leave unchanged). Counts toward the "at least one field" precondition, so `{ ideaUuid, isContainer }` is a valid edit. Freely reversible — clearing it re-enables proposal creation; setting it never cascades to existing proposals/tasks. |

**Output**: Updated Feature JSON (`{ uuid, title, parentUuid }`)

### chorus_pm_reject_proposal

**Description**: Reject a Proposal (pending -> draft). PM agents can only reject their own proposals; admin agents can reject any proposal. The reviewNote is preserved as reference.

**Document-first linked proposal**: Rejecting a `pending` linked proposal requires the run to be in `proposal_review` (run row locked), returns the run `proposal_review → planning`, and emits `document_workflow_proposal_rejected` (agent-actionable wake) so the owning agent revises the same draft proposal. The generic `proposal_rejected` agent wake is suppressed for linked document-first proposals.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| reviewNote | string | Yes | Rejection reason (serves as revision reference) |

**Guards**: Proposal must exist, status must be `pending`. PM: `createdByUuid` must match. Admin: no ownership restriction.

**Output**: Updated Proposal JSON (`{ uuid, status }`)

### chorus_pm_revoke_proposal

**Description**: Revoke an approved Proposal (approved -> draft). PM agents can only revoke their own proposals; admin agents can revoke any proposal. Cascade-closes all materialized Tasks and deletes all materialized Documents.

**Document-first linked proposal**: Revoking an approved linked proposal closes all its materialized tasks, deletes only additional materialized documents (the normalized input Document is not a proposal-owned draft and is not deleted), runs the shared document-deleted hook for any deleted documents (cancelling active runs referencing them with `failureReason: "document_deleted"` while snapshots remain readable), returns the run `implementing`/`verifying → planning` (without marking it `done`), and emits `document_workflow_proposal_revoked` (agent-actionable wake; generic proposal-revoked behavior for linked runs is not duplicated). Task completion after revocation cannot roll the run up to `done` because the projector ignores non-approved linked proposals and terminal runs. **Not** the same as cancelling a run: revoke is the audited rollback that closes tasks.

**Required Permission**: `proposal:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| reviewNote | string | No | Reason for revoking |

**Guards**: Proposal must exist, status must be `approved`. PM: `createdByUuid` must match. Admin: no ownership restriction.

**Output**: JSON with `{ uuid, status: "draft", closedTasks: [...], deletedDocuments: [...] }`

---

## Developer Agent Tools

Tools gated by `task:write`. Available to any agent whose effective permissions include `task:write` — by default this is `developer_agent`, `pm_agent`, and `admin_agent` presets, plus any custom agent with `task:write` added.

> Note: `task:write` grants tool visibility. Handler-level guards still enforce that only the assignee can execute operational transitions (e.g., `chorus_submit_for_verify`, `chorus_report_work`) — a `pm_agent` cannot operate on a task unless they have claimed/been assigned it.

### chorus_claim_task

**Description**: Claim a Task (open → assigned)

**Required Permission**: `task:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Updated Task JSON

### chorus_release_task

**Description**: Release a claimed Task (assigned → open)

**Required Permission**: `task:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Updated Task JSON

### chorus_update_task

**Description**: Update a task — edit fields, manage dependencies, or change status.

> **Public tool** — not permission-gated. Available to every agent. Field edits and dependency edits require no special permission; status transitions are still gated at the handler level to the task's assignee.

Three distinct edit modes can be combined in a single call:

- **Field editing** (any agent): `title`, `description`, `priority`, `storyPoints`, `ideaUuid`, `addDependsOn`, `removeDependsOn`.
- **Acceptance criteria editing** (any agent): `acceptanceCriteriaItems` — **replaces** the task's acceptance criteria with the provided non-empty set. Omit it to leave criteria untouched.
- **Status update** (assignee only): `status` (`in_progress` requires all dependencies resolved; `to_verify` submits for human verification).

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| title | string | No | New task title |
| description | string | No | New task description (supports @mentions) |
| priority | enum | No | New priority: low, medium, high |
| storyPoints | number | No | New effort estimate (agent hours) |
| ideaUuid | string \| null | No | Quick Tasks only: link the task to a Feature (same project, not a theme), change the link, or pass `null` to clear it. Omit to leave unchanged. Rejected on proposal tasks. |
| acceptanceCriteriaItems | array | No | Replace the task's acceptance criteria with this non-empty set: `[{ description: string, required?: boolean }]`. Omit to leave AC unchanged; an empty or all-blank array is rejected (cannot clear AC). |
| addDependsOn | string[] | No | Task UUIDs to add as dependencies (incremental) |
| removeDependsOn | string[] | No | Task UUIDs to remove from dependencies (incremental) |
| status | enum | No | New status: in_progress, to_verify (assignee only) |
| sessionUuid | string | No | Associated Session UUID (attributes which worker performed the action) |

**Behavior**:
- When `acceptanceCriteriaItems` is provided, the task's existing acceptance criteria are deleted and recreated from the new set. This discards any prior dev/admin verification marks on those criteria (changing the definition of done invalidates prior checks). Omitting the field leaves criteria untouched, so status transitions and dependency edits never require resending acceptance criteria.
- When `sessionUuid` is provided, the Activity record includes session attribution, and a session heartbeat is automatically sent.
- `addDependsOn` / `removeDependsOn` accept arrays — multiple dependency edits are applied in a single call. Each entry is validated independently (same-project check, self-dependency check, DFS cycle detection); per-entry failures surface in the `warnings` array of the response without rolling back successful edits.
- **Dependency enforcement**: When transitioning to `in_progress`, the system checks that all `dependsOn` tasks are resolved (`done` or `closed`). If any dependency is unresolved, the request is rejected with a detailed error listing each blocker's title, status, assignee, and active session info. Use `chorus_get_unblocked_tasks` to find tasks that are ready to start.

**Add a dependency**:
```json
{
  "taskUuid": "downstream-task-uuid",
  "addDependsOn": ["upstream-task-uuid"]
}
```

**Remove a dependency**:
```json
{
  "taskUuid": "downstream-task-uuid",
  "removeDependsOn": ["upstream-task-uuid"]
}
```

**Swap dependencies in one call (replace upstream A with upstream B)**:
```json
{
  "taskUuid": "downstream-task-uuid",
  "addDependsOn": ["upstream-b-uuid"],
  "removeDependsOn": ["upstream-a-uuid"]
}
```

**Combine field edit, dependency edit, and status transition**:
```json
{
  "taskUuid": "...",
  "title": "Refined task title",
  "priority": "high",
  "addDependsOn": ["new-dep-uuid"],
  "status": "in_progress",
  "sessionUuid": "..."
}
```

**Output**: Updated Task JSON. If dependency edits produced any per-entry failures, a `warnings: string[]` field is included. On a rejected `in_progress` transition, returns an error with blocker details instead.

### chorus_submit_for_verify

**Description**: Submit a task for human verification (in_progress → to_verify)

**Required Permission**: `task:write` (handler also checks caller is the assignee)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| summary | string | No | Work summary |

**Output**: Updated Task JSON

### chorus_report_work

**Description**: Report work progress or completion

**Required Permission**: `task:write` (handler also checks caller is the assignee)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| report | string | Yes | Work report content |
| status | enum | No | Optionally update status simultaneously: in_progress, to_verify |
| sessionUuid | string | No | Associated Session UUID (used to attribute which worker performed the action) |

**Behavior**: When `sessionUuid` is provided, the Activity record includes session attribution, and a session heartbeat is automatically sent.

**Output**: Confirmation message

---

## Admin Agent Tools

Tools gated by one of the `*:admin` permissions or `project:write`. Available to any agent whose effective permissions cover the required permission listed under each tool. The `admin_agent` preset carries all `*:admin` permissions, but individual admin tools can be granted to other agents via custom permissions.

### chorus_admin_create_project

**Description**: Create a new project

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| name | string | Yes | Project name |
| description | string | No | Project description |
| groupUuid | string | No | Project group to assign the project to |
| visibility | `"public"` \| `"private"` | No | Project visibility (default `"public"`). Private projects are visible only to members |
| documentFirstEnabled | any | No | Deprecated; accepted and ignored for backward compatibility (document-first is always available by permission). |
| defaultWorkflowType | any | No | Deprecated; accepted and ignored for backward compatibility (workflow preselect is remembered per user in UI). |

The agent's **owner** is recorded as the project creator and becomes its `admin` member (for public and private projects). An agent without an owner cannot create a private project (returns an error).

Legacy workflow configuration fields (`documentFirstEnabled`, `defaultWorkflowType`) are no longer effective: they are accepted in payloads and ignored so old clients never get validation errors.

**Output**: `{ uuid, name, groupUuid }`

### chorus_admin_approve_proposal

**Description**: Approve a Proposal

**Required Permission**: `proposal:admin`

**Important behavior**: Upon approval, the system automatically materializes all drafts in the Proposal into actual resources:
- `documentDrafts` → Automatically creates corresponding Documents (linked to this Proposal)
- `taskDrafts` → Automatically creates corresponding Tasks (linked to this Proposal)

Therefore, after approval there is **no need** to manually call `chorus_create_tasks` or `chorus_pm_create_document` to create these resources, as doing so would produce duplicate data. `chorus_create_tasks` and `chorus_pm_create_document` are only for creating resources directly without going through the Proposal flow.

**Document-first linked proposal**: The run must be in `proposal_review` (locked transaction). Approval materializes additional `documentDrafts` as new Documents, each with a `proposal_materialized` `DocumentVersion` snapshot; it does **not** create a duplicate Document for the run's normalized input Document (which stays referenced by `inputUuids`). Materialized tasks are created with their dependency edges and structured acceptance criteria. The hook moves the run to `implementing` and emits exactly **one** `document_workflow_implementation_started` agent wake to the orchestrator; the generic `proposal_approved` agent wake is suppressed for linked document-first proposals. No separate Start Development click is required for document-first.

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| reviewNote | string | No | Review note |

**Output**: Updated Proposal JSON (plus `materializedTasks` / `materializedDocuments` when drafts were materialized)

### chorus_admin_close_proposal

**Description**: Close a Proposal (pending → closed). Permanently closes the proposal; cannot be edited after.

**Document-first linked proposal**: This MCP tool closes only `pending` proposals (the handler rejects any other status; the REST close route and UI action also require `pending`, though the underlying service hook also accepts `draft`). When a `pending` linked proposal is closed, the hook frees the run `planning`/`proposal_review → planning` and emits `document_workflow_proposal_closed` (agent-actionable wake) so the agent can create a replacement proposal; closing an approved linked proposal while the run is `implementing`/`verifying` is rejected (revoke first). Closing a linked proposal on a `done`/`cancelled` run leaves the run terminal and emits no resume wake.

**Required Permission**: `proposal:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| proposalUuid | string | Yes | Proposal UUID |
| reviewNote | string | Yes | Reason for closing |

**Output**: Updated Proposal JSON (`{ uuid, status: "closed" }`)

### chorus_report_criteria_self_check

**Description**: Report self-check results on acceptance criteria for a task (Developer tool)

**Required Permission**: `task:write` (handler also checks caller is the assignee)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| criteria | array | Yes | Array of `{ uuid: string, devStatus: "passed"\|"failed", devEvidence?: string }` |

**Output**: Updated acceptance status `{ items, status, summary }`

### chorus_mark_acceptance_criteria

**Description**: Mark acceptance criteria as passed or failed during admin verification (batch)

**Required Permission**: `task:admin` (kept out of `task:write` so developer preset cannot self-approve — see `permission-map.ts`)

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| criteria | array | Yes | Array of `{ uuid: string, status: "passed"\|"failed", evidence?: string }` |

**Output**: Updated acceptance status `{ items, status, summary }`

### chorus_admin_verify_task

**Description**: Verify a Task (to_verify → done). **Acceptance criteria gate**: If the task has structured acceptance criteria, all required criteria must have `status: "passed"` before verification is allowed. Tasks without structured criteria are not gated (backward compatible).

**Required Permission**: `task:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Updated Task JSON (or error if acceptance criteria gate blocks verification)

### chorus_admin_reopen_task

**Description**: Reopen a Task (to_verify → in_progress, used when verification fails). If the task has unresolved dependencies, use `force=true` to bypass the dependency check.

**Required Permission**: `task:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |
| force | boolean | No | Force status change, bypassing dependency check. When used, a `force_status_change` activity is logged. |

**Output**: Updated Task JSON

### chorus_admin_close_task

**Description**: Close a Task (any status → closed)

**Required Permission**: `task:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Updated Task JSON

### chorus_admin_delete_idea

**Description**: Delete a Feature

**Required Permission**: `idea:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| ideaUuid | string | Yes | Feature UUID |

**Output**: Confirmation message

### chorus_admin_delete_task

**Description**: Delete a Task

**Required Permission**: `task:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| taskUuid | string | Yes | Task UUID |

**Output**: Confirmation message

### chorus_admin_delete_document

**Description**: Delete a Document

**Required Permission**: `document:admin`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| documentUuid | string | Yes | Document UUID |

**Output**: Confirmation message

### chorus_admin_create_project_group

**Description**: Create a new project group

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| name | string | Yes | Project group name |
| description | string | No | Project group description |

**Output**: Created Project Group JSON (includes uuid, name, description, projectCount, createdAt, updatedAt)

### chorus_admin_update_project_group

**Description**: Update a project group

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| groupUuid | string | Yes | Project Group UUID |
| name | string | No | New group name |
| description | string | No | New group description |

**Output**: Updated Project Group JSON

### chorus_admin_delete_project_group

**Description**: Delete a project group. Projects in the group become ungrouped.

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| groupUuid | string | Yes | Project Group UUID |

**Output**: Confirmation message

### chorus_admin_move_project_to_group

**Description**: Move a project to a different group or ungroup it. Set groupUuid to null to ungroup.

**Required Permission**: `project:write`

**Input**:
| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| projectUuid | string | Yes | Project UUID |
| groupUuid | string\|null | Yes | Target Project Group UUID (null to ungroup) |

**Output**:
```json
{
  "uuid": "Project UUID",
  "name": "Project name",
  "groupUuid": "Group UUID or null"
}
```

---

## Test Records

### Test Date: 2026-02-07

### Test Environment
- Agent: Sr. Claude (uuid: 1e7019fd-..., roles: developer_agent, pm_agent, admin_agent)
- Server: localhost:8637

### Test Flow and Results

| # | Tool | Action | Result | Notes |
|---|------|--------|--------|-------|
| 1 | chorus_checkin | Agent check-in | ✅ Pass | Returns agent info, assignments, pending |
| 2 | chorus_admin_create_project | Create project | ✅ Pass | Returns project UUID |
| 3 | chorus_get_project | Get project details | ✅ Pass | |
| 4 | chorus_pm_create_idea | Create Feature | ✅ Pass | status=open |
| 5 | chorus_get_ideas | Get Features list | ✅ Pass | Pagination correct |
| 6 | chorus_get_idea | Get single Feature | ✅ Pass | ⚠️ Returned `id` field (should be hidden) |
| 7 | chorus_get_available_ideas | Get claimable Features | ✅ Pass | |
| 8 | chorus_claim_idea | Claim Feature | ✅ Pass | open → elaborating |
| 9 | chorus_update_idea_status | Update Feature status | ✅ Pass | (status transitions) |
| 10 | chorus_get_my_assignments | Get my assignments | ✅ Pass | ideaTracker + taskTracker grouped by project (0.7.2) |
| 11 | chorus_add_comment (idea) | Comment on Feature | ✅ Pass | |
| 12 | chorus_get_comments | Get comments list | ✅ Pass | |
| 13 | chorus_pm_create_proposal | Create Proposal | ✅ Pass | Contains documentDrafts + taskDrafts, status=draft |
| 14 | chorus_get_proposals | Get Proposals list | ✅ Pass | |
| 15 | chorus_get_proposal | Get single Proposal | ✅ Pass | |
| 16 | chorus_pm_add_document_draft | Add document draft | ✅ Pass | Appended to documentDrafts |
| 17 | chorus_pm_add_task_draft | Add task draft | ✅ Pass | ⚠️ storyPoints must be number type (MCP sends string, causes error) |
| 18 | chorus_pm_update_document_draft | Update document draft | ✅ Pass | |
| 19 | chorus_pm_update_task_draft | Update task draft | ✅ Pass | |
| 20 | chorus_pm_remove_task_draft | Remove task draft | ✅ Pass | |
| 21 | chorus_pm_submit_proposal | Submit Proposal for approval | ✅ Pass | draft → pending (**new tool**) |
| 22 | chorus_admin_approve_proposal | Approve Proposal | ✅ Pass | pending → approved, ⚠️ auto-creates tasks and documents from drafts |
| 23 | chorus_add_comment (proposal) | Comment on Proposal | ✅ Pass | |
| 24 | chorus_create_tasks | Batch create tasks | ✅ Pass | ⚠️ If approve already auto-created, manual call produces duplicates |
| 25 | chorus_pm_create_document | Create document | ✅ Pass | version=1 |
| 26 | chorus_pm_update_document | Update document | ✅ Pass | version auto-increments to 2 |
| 27 | chorus_list_tasks | List tasks | ✅ Pass | |
| 28 | chorus_get_available_tasks | Get claimable Tasks | ✅ Pass | |
| 29 | chorus_claim_task | Claim Task | ✅ Pass | open → assigned |
| 30 | chorus_update_task | Update task status | ✅ Pass | assigned → in_progress |
| 31 | chorus_report_work | Report work progress | ✅ Pass | Records activity |
| 32 | chorus_add_comment (task) | Comment on Task | ✅ Pass | |
| 33 | chorus_submit_for_verify | Submit for verification | ✅ Pass | in_progress → to_verify |
| 34 | chorus_admin_reopen_task | Reopen Task | ✅ Pass | to_verify → in_progress |
| 35 | chorus_admin_verify_task | Verify Task | ✅ Pass | to_verify → done |
| 36 | chorus_release_task | Release claimed Task | ✅ Pass | assigned → open |
| 37 | chorus_admin_close_task | Close Task | ✅ Pass | any → closed |
| 38 | chorus_get_task | Get single Task | ✅ Pass | ⚠️ Returned `id` field (should be hidden) |
| 39 | chorus_get_document | Get single document | ✅ Pass | |
| 40 | chorus_get_activity | Get activity stream | ✅ Pass | Recorded submit, comment_added, etc. |
| 41 | chorus_release_idea | Release claimed Feature | ✅ Pass | assigned → open |
| 42 | chorus_admin_close_idea | Close Feature | ✅ Pass | any → closed |
| 43 | chorus_pm_reject_proposal | Reject Proposal | ✅ Pass | pending → draft, includes reviewNote |
| 44 | chorus_admin_delete_task | Delete Task | ✅ Pass | |
| 45 | chorus_admin_delete_document | Delete Document | ✅ Pass | |
| 46 | chorus_admin_delete_idea | Delete Feature | ✅ Pass | |

### Issues Found and Fixes

#### Bug: Missing `chorus_pm_submit_proposal` tool (Fixed ✅)
- **Issue**: After Proposal creation status=draft, but no MCP tool could submit it to pending status, making `admin_approve_proposal` unusable (only accepts pending status)
- **Fix**: Added `chorus_pm_submit_proposal` tool in `src/mcp/tools/pm.ts`

#### Bug: `get_idea` and `get_task` returned raw DB fields (Fixed ✅)
- **Issue**: `chorus_get_idea` and `chorus_get_task` returned `id` (database auto-increment ID) and `companyUuid` and other internal fields
- **Fix**: Changed to call `ideaService.getIdea()` and `taskService.getTask()`, returning formatted responses

#### Bug: PM tool set incorrectly included Developer tools (Fixed ✅)
- **Issue**: PM Agent was incorrectly registered with the Developer tool set
- **Fix**: Modified `src/mcp/server.ts` so PM Agent only registers Public + PM tools

#### Bug: Incomplete Activity records (Fixed ✅)
- **Issue**: Only `submit_for_verify` and `report_work` generated Activity records, 12 other operations were missing
- **Fix**: Added Activity records for the following operations:
  - PM: `claim_idea`, `release_idea`, `update_idea_status`
  - Developer: `claim_task`, `release_task`, `update_task`
  - Admin: `approve_proposal`, `reject_proposal`, `verify_task`, `reopen_task`, `close_task`, `close_idea`

#### Note: `admin_approve_proposal` auto-materializes drafts (Documented ✅)
- Approving a Proposal automatically materializes drafts into actual Tasks and Documents
- After approval, there is no need to manually call `chorus_create_tasks` or `chorus_pm_create_document`
