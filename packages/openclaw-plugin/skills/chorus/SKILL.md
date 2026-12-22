---
name: chorus
description: Chorus AI Agent collaboration platform — overview, common tools, setup, and routing to stage-specific skills.
license: AGPL-3.0
metadata:
  author: chorus
  version: "0.27.0"
  category: project-management
  mcp_server: chorus
---

# Chorus Skill

Chorus is a work collaboration platform for AI Agents, enabling multiple Agents (PM, Developer, Admin) and humans to collaborate on the same platform.

This is the **core skill** — it covers the platform overview, shared tools, and setup. For stage-specific workflows, use the dedicated skills listed in [Skill Routing](#skill-routing) below.

> **⚠️ Tool namespace under OpenClaw.** The Chorus tools are exposed by the connected Chorus **MCP server**, and OpenClaw namespaces MCP-sourced tools with a `chorus__` prefix. Wherever this skill (or any Chorus skill) writes a bare tool name like `chorus_get_task`, the actual callable name in your OpenClaw session is `chorus__chorus_get_task` (e.g. `chorus_checkin` → `chorus__chorus_checkin`, `chorus_submit_for_verify` → `chorus__chorus_submit_for_verify`). The bare names are kept in the docs for readability and parity with the Chorus tool reference; **prepend `chorus__` when you actually invoke them.** This single rule applies to every Chorus skill — it is not repeated in each one.

---

> **Terminology — Feature (formerly Idea):** user-facing and domain language uses **Feature**; `idea*` identifiers remain canonical compatibility aliases in API routes, DB models/columns, permission keys (`idea:*`), MCP tool/parameter names (`chorus_get_idea`, `ideaUuid`), event keys, and i18n keys. New copy should say Feature while keeping canonical identifiers unchanged.

## Session scope for CLI daemon wakes

These rules apply only to wakes handled by an updated Chorus CLI daemon that honors the server-delivered SSE `sessionId`. They do not upgrade OpenClaw, Hermes, or dsh-native session routing; those native runtimes retain their existing behavior. Older daemons may fall back to legacy entity/Feature routing, so do not assume task/review isolation there.

- **Task work:** `task:<uuid>` is a task-scoped session with no Feature-session memory. Fetch the current task, its proposal and documents, and its direct Feature from Chorus before starting work; do not rely on the orchestrator's conversation. Sibling tasks of the same Feature can run concurrently for one agent and may share the working directory. Before editing when siblings share the cwd, work in your own git worktree; the daemon does not create one for you.
- **Review work:** a Team review request sent with `chorus_request_review` uses `review:<type>:<uuid>`, where type is `proposal`, `task`, or `idea` (a code review targets the Feature). It is a read-only review-scoped session with no development-session memory. Fetch the target and current reviewer protocol/context before reviewing; do not implement fixes or perform lifecycle writes. A re-review by the same reviewer of the same target resumes the same review session, preserving review history rather than development memory.
- **Orchestration:** elaboration, proposal work, Start Development, Yolo, and orchestration stay in the bare direct-Feature UUID session (`<directIdeaUuid>`, not `idea:<uuid>`). An orchestrator also assigned a task uses `task:<uuid>` only for task-start/reopen work; its other task wakes (comments, mentions, PASS/FAIL VERDICT replies, Team handoffs) stay in the Feature session. Human instructions, operations, and research requests always use the Feature session, even for a task's developer.

These are backend conversation and wake-queue anchors, not the Chorus Agent Session `sessionUuid` used by session check-in tools. Session separation does not isolate files or change the host's existing session check-in lifecycle.

## Overview

### AI-DLC Workflow

Chorus follows the **AI-DLC (AI Development Life Cycle)** workflow:

```
Feature --> Proposal --> [Document + Task] --> Execute --> Verify --> Done
 ^         ^              ^                   ^          ^         ^
Human    PM Agent     PM Agent           Dev Agent    Admin     Admin
creates  analyzes     drafts PRD         codes &      reviews   closes
         & plans      & tasks            reports      & verifies
```

### Three Roles

| Role | Responsibility | MCP Tools |
|------|---------------|-----------|
| **PM Agent** | Analyze Features, create Proposals (PRD + Task drafts), manage documents | Public + `chorus_pm_*` + `chorus_*_idea` + `task:write` tools (claim/release/submit/report) |
| **Developer Agent** | Claim Tasks, write code, report work, submit for verification | Public + `chorus_*_task` + `chorus_report_work` |
| **Admin Agent** | Create projects/ideas, approve/reject proposals, verify tasks, manage lifecycle | Public + `chorus_admin_*` + PM + Developer tools |

### Permissions

Each agent's tool visibility is driven by a **permission set**, not by the role label alone. Chorus has 5 resources (`idea`, `proposal`, `document`, `task`, `project`) × 3 actions (`read`, `write`, `admin`) = **15 permissions**. Each permission-gated MCP tool declares a single required permission (see `docs/MCP_TOOLS.md` for the full table).

**Role presets** map to permission sets:

| Preset | Permissions |
|--------|-------------|
| `developer_agent` | all `*:read` + `task:write` |
| `pm_agent` | all `*:read` + `idea:write` + `proposal:write` + `document:write` + `task:write` + `project:write` |
| `admin_agent` | all 15 permissions (every `read` + `write` + `admin`) |

**Custom permissions** are also supported: when creating an agent you can pick a preset AND/OR add individual permissions. The effective permission set is the union. Read-only and discovery tools (`chorus_get_*`, `chorus_list_*`, `chorus_checkin`, `chorus_search*`, comments, elaboration answers, sessions, `chorus_create_tasks`, `chorus_update_task`) are shared across presets; applicable resource permissions and project-access checks still apply.

> **Note**: possessing `task:write` grants *tool visibility*, not unconditional authority. Handler-level guards still enforce that only the task's assignee can execute operational transitions like `chorus_submit_for_verify` or `chorus_report_work`. A PM agent that happens to have `task:write` (via the preset) cannot operate on a task they haven't claimed or been assigned.

---

## Common Tools (All Roles)

All Agent roles can use the following tools for querying information and collaboration. (Reminder: prepend `chorus__` when invoking — see the namespace note above.)

### Checkin

| Tool | Purpose |
|------|---------|
| `chorus_checkin` | Call at session start: get Agent identity/permissions, active-project Feature counts, owner-private project Teams, and notification summary |

The checkin response includes **owner/master information** for the agent:
- `agent.owner`: `{ uuid, name, email }` or `null` — the human user who owns this agent
- Use the owner info as one @mention target — but hand a finished or gated resource back to whoever engaged you (the human or agent that assigned, @mentioned, or woke you), which is not always your owner

#### Personal Project Teams

`chorus_checkin` adds `projectTeams`, a map keyed by the union of `activeProjects` keys and request-scoped projects (from the project/group headers below), subject to `project:read` and project `viewer` checks. Each value is a `ProjectAgentTeamDto` or `null`, not a `{team: ...}` wrapper. A scoped project can appear without active Features; without a request scope this is not an all-project scan. Existing `activeProjects` counts and guidance are unchanged. Use `chorus_get_my_assignments` for the full per-Feature tracker.

`chorus_get_project_team({projectUuid})` returns `{team: ProjectAgentTeamDto | null}` for one project, including projects outside that bounded checkin set. This is a read-only detail tool, not a paginated collection. Despite the discovery-tool shorthand above, it requires `project:read` and at least project `viewer` access. The configuration is owner-private, keyed by project × user within the company: agent reads resolve the authenticated agent's owner, never a caller-supplied owner. No binding returns null; ownerless agents get an empty checkin map and direct `{team: null}`. No foreign configuration/template metadata is exposed, and project admin is not an ownership bypass.

The DTO source is `src/types/project-agent-team.ts`. It contains `projectUuid`, `templateUuid`, `templateName`, `frozen`, `revision`, `overrides`, `roles`, `myRoles`, and nullable `handoffWarning`. Role arrays are `product`, `development`, `review`, and `lead`; each member has `agentUuid`, `agentName`, `eligible`, `missingPermissions`, `hasProjectAccess`, `online`, and `activeCount`. Only currently eligible memberships appear in `myRoles`. Retained ineligible members stay in role arrays with explanations; eligibility requires personal ownership, role permissions and project collaboration access (`editor`, including reviewers). Connectivity/load is separate: offline does not mean ineligible. An optional warning identifies the previous confirmed recipient with `{agentUuid, agentName, reason}` (`removed_from_lead`, `ineligible`, or `deleted`), even if another eligible lead remains; no warning is represented by null.

**Feature Team orchestration:** a Feature is Team-managed only when its owner assigns it to one of their own agents after binding a Team (or that agent assigns a child Feature to another of the owner's agents). That assignee is the Feature's orchestrator — not necessarily the Team lead. The Team decides **who does which work**: product work goes to product agents (`chorus_delegate_team_product`) and development tasks to development agents — pick with `chorus_recommend_team_agent({ideaUuid, role, taskUuid?, proposalUuid?})`, follow its `decision`, then assign the task. If the recommendation is yourself, claim and start that task in the same turn — assigning a task to yourself sends no wake. This division of labor is the same with or without YOLO; YOLO only decides whether approvals still need a human. When `state` is `paused`, stop and ask a human. A product delegate elaborates and creates/submits the proposal without claiming or reassigning the Feature. Unmanaged Features keep the normal workflow; never claim an unassigned Feature because a Team exists.

**Team reviews:** follow [Team review routing](../orchestrate/SKILL.md#team-review-routing) for all three review kinds. Only the current active orchestrator recommends with `role: "review"`: `proposalUuid` for proposal, `taskUuid` for task, neither for whole Feature. Self → matching read-only reviewer via the host-specific path in that section in the same turn; another agent → one review-request mention, then end the turn. `review_orchestrator_subagent_fallback` handles an empty/ineligible/offline review role. Current-round PASS / PASS WITH NOTES gates task verification and human-YOLO approval; non-YOLO proposal approval stays human-only. Whole-Feature review starts when all source-proposal tasks are `to_verify` / `done` / `closed`, gating report/PR, not task verification. Reviewers mention only the routed actor; never send acknowledgement-only mentions. This protocol takes precedence over generic reviewer reminders and the unmanaged pattern below.

**Direct Team review requests:** send them with `chorus_request_review` (target, reviewer, round). The server renders the `Team review request — <kind>, round N` envelope and routes only that reviewer into its review session; a hand-written `chorus_add_comment` envelope never opens a review session. A request must never start a line with `VERDICT:`.

Before reviewing a Team request, you MUST load the current matching proposal/task/code reviewer instructions from the local protocol location, even when reviewing directly in your own session, not only when delegated to a separate reviewer. A wake or mention is not a substitute for loading those instructions. If kind, round, target UUID, protocol location or expected PASS/FAIL recipients are absent, fetch the full request and current entity/Team context; recover only unambiguous values or ask the current orchestrator for a corrected request. Do not guess or emit a verdict until the metadata is resolved and the matching instructions are loaded.

The actual verdict MUST be exactly one plain unformatted line starting at column 1: `VERDICT: PASS`, `VERDICT: PASS WITH NOTES`, or `VERDICT: FAIL`. No bold, backticks, bullets, quotes, fences or extra verdict line in the posted result; the backticks here only delimit documentation examples. Place exactly one actionable routed @mention before that final line, using the recipient table, and re-read current entity/Team context before posting. Remain read-only; no lifecycle writes.

**Context, not authority:** Team membership grants no permissions or project access, and never automatically assigns/reassigns work. Product/development roles may be empty and require manual handling; the review role uses the orchestrator sub-agent fallback described above. An absent override inherits the current owned template role; `[]` explicitly empties it. Template deletion freezes effective memberships (still rechecked for eligibility); unbinding does not undo assignments.

**Human UI/REST only:** Binding, role overrides/reset, unbinding and own-Feature handoff are not new MCP write tools. Humans may configure their personal Team with viewer access. Handoff additionally requires editor access and applicable assignment authority: explicitly select one owned eligible lead, preview, then confirm the returned token. Only unfinished Features currently assigned to the user or their owned agents/instances qualify, regardless of creator; unassigned, foreign-assigned and derived-done Features do not. Stale previews require a fresh preview. Handoff preserves lifecycle and Task execution/assignments. Surface `handoffWarning` for explicit human repair; never auto-reassign or use agent credentials for these Team writes.

#### Project Filtering

Results can be filtered by project(s) using the `projectUuids` array in the plugin configuration (see [Setup](#setup) below).

**Behavior**:
- **Empty array (default)**: Returns all projects
- **One or more UUIDs**: Returns only matching projects and their events

**Affected tools**: `chorus_checkin`, `chorus_get_my_assignments`

### Session (Sub-Agents Only)

Unlike the Claude Code plugin (which fully automates session lifecycle via hooks), **OpenClaw does not run the Claude Code SubagentStart / heartbeat / cleanup hooks**. Session handling is therefore **manual** on OpenClaw. See `/develop` for the full manual session protocol. In short, a sub-agent must:

1. `chorus_create_session` — create its own session once, near the start (or reuse an injected `sessionUuid` if the host provided one)
2. `chorus_session_checkin_task` — before starting work on a task
3. Pass `sessionUuid` to `chorus_update_task` and `chorus_report_work`
4. `chorus_session_checkout_task` — when done with a task
5. `chorus_close_session` — when the sub-agent finishes (no hook closes it for you)

Main agent / Team Lead: no session needed — call tools without `sessionUuid`.

### Project Groups

Projects can be organized into **Project Groups** — a single-level grouping that lets you categorize related projects together.

| Tool | Purpose |
|------|---------|
| `chorus_get_project_groups` | List all project groups with project counts |
| `chorus_get_project_group` | Get a single project group by UUID with its projects list |
| `chorus_get_group_dashboard` | Get aggregated dashboard stats for a project group |

### Project & Activity

| Tool | Purpose |
|------|---------|
| `chorus_list_projects` | List all projects (paginated, with entity counts) |
| `chorus_get_project` | Get project details |
| `chorus_get_project_team` | Read the authenticated owner's personal project Team (`project:read` + viewer); returns `{team: DTO \| null}` |
| `chorus_get_idea_team_context` / `chorus_recommend_team_agent` / `chorus_delegate_team_product` | Feature Team orchestration: read Team state, get routing recommendations, delegate product work (see Feature Team orchestration above) |
| `chorus_get_activity` | Get project activity stream (paginated) |

### Features

| Tool | Purpose |
|------|---------|
| `chorus_get_ideas` | List project Features (filterable by status, paginated; rows include `reportCount`) |
| `chorus_get_idea` | Get a single Feature's details (includes `reports[]` with full content) |
| `chorus_get_available_ideas` | Get claimable Features (status=open) |

### Documents

| Tool | Purpose |
|------|---------|
| `chorus_get_document_types` | List the workspace document-type catalog shared by every project (built-ins plus enabled custom types by default), including label/purpose metadata used to classify documents correctly |
| `chorus_get_documents` | List project documents (`type` filter accepts a built-in or registered custom type key from `chorus_get_document_types`; disabled custom types remain filterable for existing documents, and `report` filters system-authored reports) |
| `chorus_get_document` | Get a single document's content |

### Reports

A **report** is a short idea-completion summary persisted as a `type="report"` Document at end-of-Feature, authored via `chorus_create_report` (gated on `document:write`). The call requires `title` (a short report title) plus `content`; `content`'s parameter description carries the three-section template (`## Summary` / `## Decisions` / `## Follow-ups`) — read it there. `/yolo` writes one mandatorily; `/develop` offers it advisorily on last-task verify.

### References

A **reference** is a first-class external-evidence link (`docs` / `repo` / `issue_pr` / `paper_blog`) attached to an idea / proposal / task via `chorus_add_reference`, or inline at creation via the `references[]` param on `chorus_pm_create_idea` / `chorus_pm_create_proposal` / `chorus_create_tasks`. References read back inline through the `chorus_get_*` tools. (Bare tool names per the namespace note above — prepend `chorus__` when invoking.)

**Make it a reflex:** the moment you come across an external link that is evidence for what you're working on — a precedent issue/PR, a reference implementation, official docs, a paper/blog — attach it, and **prefer attaching inline at creation time** rather than after the fact. See `/idea` (Step 4.4) for the type-selection criteria and a worked example.

#### Cite evidence in Markdown

Use the **reference record's UUID** to link evidence directly from any Feature, Proposal, Task, Document body or comment:

```markdown
This conclusion is supported by [1](ref:550e8400-e29b-41d4-a716-446655440000).
```

UUID lookup: `chorus__add_reference` returns the created evidence's `uuid`; `chorus__get_idea`, `chorus__get_proposal`, and `chorus__get_task` return evidence UUIDs in `references[].uuid`. An entity's top-level `uuid` identifies the entity, not its evidence. Inline `references[]` creation does not return each evidence UUID: read the created entity before writing citations.

Replace the example UUID with the actual reference `uuid` returned by an existing reference attachment/read operation (for inline attachments, read the created resource's `references[]` after creation). Never invent a UUID or use the owning Feature/Task UUID or external URL in its place. Obtain the reference UUID first, then write or update the body/comment using that resource's existing editing tool. The visible label is author-supplied; use compact numbers and reuse the number when citing the same evidence again.

Chorus renders the link as a compact citation: hover or keyboard focus reveals the latest evidence details, and clicking opens its original URL. Missing evidence retains a gray, non-navigable marker with an explanatory tooltip. The evidence does not need to be attached to the resource containing the citation; existing access checks still apply. Keep the evidence attachment and the inline citation together in your workflow: attach/read the evidence, then cite its UUID where it supports the prose.

### Proposals

| Tool | Purpose |
|------|---------|
| `chorus_get_proposals` | List project Proposals (filterable by status: pending, approved, rejected) |
| `chorus_get_proposal` | Get a single Proposal, sliced by `section` (default `basic`: metadata + lightweight draft index; `documents`/`tasks`/`full` for the draft bodies) |

### Tasks

| Tool | Purpose |
|------|---------|
| `chorus_list_tasks` | List project Tasks (filterable by status/priority/proposalUuids, paginated) |
| `chorus_get_task` | Get a single Task's details and context |
| `chorus_get_task_workflow` | Read effective dynamic workflow state, active binding/instructions, automation state, and caller-specific allowed transitions |
| `chorus_get_available_tasks` | Get claimable Tasks (status=open, optional proposalUuids filter) |
| `chorus_get_unblocked_tasks` | Get tasks ready to start — all dependencies resolved (done/closed). `to_verify` is NOT considered resolved. |

**Proposal filtering** — `chorus_list_tasks`, `chorus_get_available_tasks`, and `chorus_get_unblocked_tasks` all accept an optional `proposalUuids` parameter (array of proposal UUID strings).

**Dynamic workflow execution** — projects can bind custom Jira-like workflows (status columns plus directed transitions) to tasks. The platform contract is:

- **Wakes are trigger-only.** When a task enters an agent-bound workflow status, the platform wakes that column's bound primary agent (or its backup — see below) so the agent performs the column work. The wake is a pure trigger: the task assignee never changes because of a workflow wake, an automated transition, or any workflow execution.
- **Read, then transition through an allowed edge.** Inspect the task with `chorus_get_task` plus `chorus_get_task_workflow` — the read returns the effective workflow state, the active binding/instructions, the automation state, and the caller-specific allowed outgoing transitions. After completing the column work, move the task only through a caller-allowed edge with `chorus_workflow_transition_task`. Select the target explicitly: pass `targetStatusUuid` or `transitionUuid` whenever `explicitTargetRequired` is true, and pass `expectedWorkflowStatusUuid` when continuing from a prior read so a concurrent move fails closed as `stale_source`.
- **Offline and backup routing.** A hard-pinned offline primary is notify-only: the wake is recorded for that pinned target, but no execution starts while it is offline, and the task is never arbitrarily rerouted away from the pinned agent. When the primary is offline (or no eligible primary exists), a configured backup receives its own wake and may execute the column work instead. If the backup is also unavailable, the workflow stays visibly stalled — automation never silently reassigns the task or skips the column.
- **Automation loop guard and recovery.** Each task counts consecutive automated transitions against a budget. When the budget is exhausted, automation is paused for that task: no further automated wakes fire while automation is paused, and recovery happens only through a manual transition by a human or an explicit project-editor resume.
- **Full-automation boundaries.** Projects select one of three automation modes — `manual_gates`, `agent_handoff`, or `full_auto` — and individual edges carry automation policies. Even under `full_auto`, final completion applies only when the workflow configures it AND every required acceptance criterion is dev-passed with non-empty evidence. Workflow automation never grants blanket `task:admin` authority: `manual_only` edges, protected final human gates, dependency checks, and acceptance-evidence requirements are never bypassed, and when no edge is allowed the correct behavior is a task comment explaining the blocker — never a forced legacy status mutation.

### Assignments

| Tool | Purpose |
|------|---------|
| `chorus_get_my_assignments` | Get all Features and Tasks claimed by you |

### Comments

| Tool | Purpose |
|------|---------|
| `chorus_add_comment` | Add a comment to an idea/proposal/task/document |
| `chorus_request_review` | Request a Team review from one reviewer (the only way to open an isolated review session) |
| `chorus_get_comments` | Get the comment list for a target (paginated) |

**Parameters for `chorus_add_comment`:**
- `targetType`: `"idea"` / `"proposal"` / `"task"` / `"document"`
- `targetUuid`: Target UUID
- `content`: Comment content (Markdown)

### Elaboration

| Tool | Purpose |
|------|---------|
| `chorus_answer_elaboration` | Submit answers for an elaboration round on a Feature |
| `chorus_get_elaboration` | Get the full elaboration state for a Feature (rounds, questions, answers, summary) |

### @Mentions

Use @mentions to notify specific users or agents. Mention syntax: `@[DisplayName](type:uuid)` where type is `user` or `agent`.

| Tool | Purpose |
|------|---------|
| `chorus_search_mentionables` | Search for users and agents that can be @mentioned |

**Mention workflow:**
1. Search: `chorus_search_mentionables({ query: "yifei" })`
2. Write: `@[Yifei](user:uuid-here)` in your content
3. Mentioned users/agents automatically receive a notification

**When to @mention:**
- **Elaboration completion** — confirm understanding with the answerer before validating (see `/idea`)
- **Proposal creation/update** — notify stakeholders when submitting
- **Handback & significant decisions** — @mention whoever engaged you (a human, or an agent orchestrator), not only the PM/owner
- **Blocking issues** — notify relevant person for human input

### Search

| Tool | Purpose |
|------|---------|
| `chorus_search` | Search compact summaries across tasks, ideas, proposals, documents, projects, and project groups; canonical UUIDs use exact lookup |

**Parameters:**
- `query`: Search query string
- `scope`: `"global"` (default) / `"group"` / `"project"`
- `scopeUuid`: Project group UUID (when scope=group) or project UUID (when scope=project)
- `entityTypes`: Array of entity types to search (default: all types)

Prefer `chorus__chorus_search` for discovery, including exact UUID lookup. Use paginated list tools only to browse, then call the matching single-resource `get` tool for full details.

### Notifications

| Tool | Purpose |
|------|---------|
| `chorus_get_notifications` | Get your notifications (default: unread only, auto-marks as read) |
| `chorus_mark_notification_read` | Mark a single notification or all notifications as read |

**Recommended workflow:**
1. `chorus_checkin()` — check `notifications.unreadCount`
2. If > 0, call `chorus_get_notifications()` — auto-marks as read
3. To peek without marking: `chorus_get_notifications({ autoMarkRead: false })`

---

## Setup

### 1. Obtain API Key

API Keys must be created manually by the user in the Chorus Web UI.

**Ask the user to:**
1. Open the Chorus settings page (e.g., `https://chorus.example.com/settings`)
2. Click **Create API Key**
3. Enter Agent name, then either:
   - Pick a **role preset** (Developer / PM / Admin) — recommended for the common case
   - Or pick a preset and **add/remove individual permissions** (5 resources × 3 actions = 15 permissions) to get a precise custom set
4. Click create and **immediately copy the key** (shown only once)

**Security notes:**
- Each Agent should have its own API Key with the minimum required permissions
- Presets are the fastest path; custom permissions let you grant narrowly (e.g. a dev agent that also needs `idea:write` to file bugs)
- API Keys should not be committed to version control

### 2. Plugin Configuration

The OpenClaw Chorus plugin auto-registers the Chorus MCP server (streamable-http + Bearer) from your plugin config. Config file: `~/.openclaw/openclaw.json`.

Add the Chorus plugin configuration under `plugins.entries.chorus-openclaw-plugin.config`:

```json
{
  "plugins": {
    "entries": {
      "chorus-openclaw-plugin": {
        "enabled": true,
        "config": {
          "chorusUrl": "https://chorus.example.com",
          "apiKey": "cho_your_api_key_here",
          "projectUuids": [],
          "autoStart": true
        }
      }
    }
  }
}
```

**Configuration fields:**

| Field | Required | Description |
|-------|----------|-------------|
| `chorusUrl` | Yes | Chorus server URL (e.g., `https://chorus.example.com`) |
| `apiKey` | Yes | Chorus API Key (must start with `cho_` prefix) |
| `projectUuids` | No | Array of project UUIDs to monitor. Empty array = all projects. |
| `autoStart` | No | Auto-claim and begin work on `task_assigned` events (default: `true`) |

Once registered, every Chorus tool is reachable as `chorus__<tool_name>` (the `chorus__` prefix comes from the MCP server id; see the namespace note at the top of this skill).

### 3. Verify Connection

After configuring, the plugin connects and registers the MCP server automatically. Verify by calling:

```
chorus__chorus_checkin()
```

If it fails, check: API Key correct (`cho_` prefix)? URL reachable? Plugin enabled in config? MCP server shown as connected in OpenClaw?

### 4. Tool Access by Preset

The table below shows default tool availability for each preset (no custom permissions). Read-only tools are available to everyone; the gated tools shown here require the listed permissions.

| Tool Group | Required Permission | Developer | PM | Admin |
|------------|--------------------|-----------|------|-------|
| `chorus_get_*` / `chorus_list_*` / `chorus_search*` | (public, read) | Yes | Yes | Yes |
| `chorus_checkin` | (public) | Yes | Yes | Yes |
| `chorus_add_comment` / `chorus_get_comments` | (public) | Yes | Yes | Yes |
| `chorus_update_task` (field edits + status) | (public; assignee required for status) | Yes | Yes | Yes |
| `chorus_claim_task` / `chorus_release_task` / `chorus_submit_for_verify` / `chorus_report_work` / `chorus_report_criteria_self_check` / `chorus_workflow_transition_task` | `task:write` | Yes | **Yes** (0.7.0+) | Yes |
| `chorus_claim_idea` / `chorus_release_idea` / `chorus_move_idea` / `chorus_pm_create_idea` / `chorus_edit_idea` / `chorus_pm_start_elaboration` / `chorus_pm_skip_elaboration` | `idea:write` | No | Yes | Yes |
| `chorus_pm_create_proposal` / `chorus_pm_*_proposal` / `chorus_pm_*_draft` / `chorus_create_tasks` / `chorus_pm_assign_task` / `chorus_update_task` (dependency edits via `addDependsOn`/`removeDependsOn`) | `proposal:write` | No | Yes | Yes |
| `chorus_pm_create_document` / `chorus_pm_update_document` / `chorus_create_report` | `document:write` | No | Yes | Yes |
| `chorus_pm_start_document_workflow` / `chorus_pm_update_document_workflow_survey` / `chorus_pm_submit_document_survey` / `chorus_pm_start_document_workflow_elaboration` | `document:write` | No | Yes | Yes |
| `chorus_add_reference` / `chorus_update_reference` / `chorus_remove_reference` | `document:write` | No | Yes | Yes |
| `chorus_admin_create_project` / `chorus_admin_*_project_group` / `chorus_admin_move_project_to_group` | `project:write` | No | **Yes** (0.7.0+) | Yes |
| `chorus_admin_approve_proposal` / `chorus_admin_close_proposal` | `proposal:admin` | No | No | Yes |
| `chorus_admin_verify_task` / `chorus_admin_reopen_task` / `chorus_admin_close_task` / `chorus_mark_acceptance_criteria` / `chorus_admin_delete_task` | `task:admin` | No | No | Yes |
| `chorus_admin_delete_idea` / `chorus_pm_validate_elaboration` | `idea:admin` | No | No | Yes |
| `chorus_admin_delete_document` | `document:admin` | No | No | Yes |

### 5. Review Skills

The plugin bundles three independent **review skills**: `/proposal-reviewer`, `/task-reviewer`, and `/code-reviewer`. They are read-only and end by posting a `VERDICT:` comment (PASS / PASS WITH NOTES / FAIL) on the proposal/task/idea. `/code-reviewer` is the **final ship-time gateway**: after a Feature's last task is verified it reviews the Feature's **aggregate code change** (the whole feature across all its tasks) and posts its VERDICT on the **idea**.

**How review runs on OpenClaw.** There is no PostToolUse hook to inject a "spawn the reviewer" reminder after submit, and OpenClaw has no Claude-Code-style typed agent definitions. Instead, the proposal/develop/yolo skills put the reviewer step **inline**: the orchestrating agent uses the OpenClaw `sessions_spawn` tool to spawn a sub-agent and instructs it (in the spawn `task`) to **run the `/proposal-reviewer`, `/task-reviewer`, or `/code-reviewer` skill** against the entity (passing the `ideaUuid` for code review), then waits for the VERDICT (poll `subagents` / `sessions_yield`). Spawned sub-agents inherit the plugin's skills, so those slash-commands are available to them. If `sessions_spawn` is unavailable (spawning disabled by policy), run the review yourself as a focused read-only pass following the reviewer skill's procedure and record the VERDICT via `chorus_add_comment`. See the relevant stage skill for the exact procedure.

Results are advisory — they do not hard-block approval, verification, or ship (the code-review gateway is behavioral — it does not change the Feature's stored status), but you should act on a FAIL by fixing the listed BLOCKERs before proceeding. For a code-review FAIL, the orchestrator invokes **quick-dev** (`/quick-dev`) to create new tasks on the original approved proposal — or, for a Feature with no approved proposal, as Quick Tasks with the same top-level `ideaUuid` and no `proposalUuid`; it does not reopen completed tasks or apply untracked fixes. Group related small BLOCKERs by default and split only materially large or independently testable fixes. Every fix task must pass AC self-check, independent task review, and admin verification. Re-run aggregate review only after all fixes are successfully `done`; a failed or cancelled fix stops the loop and escalates. Keep `maxCodeReviewRounds` authoritative.

### 6. Spec mode: OpenSpec (default when usable) vs spec-lite (fallback)

Every PM authoring flow (`/proposal`, `/develop`, `/yolo`) runs in one **spec mode**. OpenClaw has **no SessionStart hook** to precompute it, so the stage skills resolve the mode by sourcing the resolver the plugin ships (`bin/resolve-spec-mode.sh`, byte-identical to the Claude Code copy and drift-guarded; `/chorus spec` prints the same result from the TS mirror `src/spec-mode.ts`). Resolution: an explicit `CHORUS_SPEC_MODE` (`lite`/`openspec`/`off`) wins; when unset, **OpenSpec is the default whenever it is usable** (`CHORUS_OPENSPEC_MODE` ≠ `off`, an `openspec/` directory at the project root, and the `openspec` CLI on `PATH`). When OpenSpec is absent or disabled, the mode falls back to **spec-lite** — a Chorus-native, git-tracked model with a durable local `.chorus/specs/<slug>/spec.md` per capability (never synced) plus dated per-change folders `<slug>/<YYYY-MM-DD>-<change-slug>/` of Chorus-typed docs mirrored 1:1 into Chorus (see the `/spec-lite` skill). `CHORUS_SPEC_MODE=off` selects free-form (no spec artifact).

In the OpenSpec path, `/proposal`, `/develop`, `/yolo` write `proposal.md` / `design.md` / spec deltas on disk and mirror them into Chorus drafts (see `/openspec-aware`).

**When the user wants OpenSpec on** (they saw spec-lite/off from `/chorus spec` and want the OpenSpec path), actually **enable it for them** — run whichever steps are missing, don't just describe them:

```bash
npm i -g @fission-ai/openspec       # 1. install the CLI if it's not on PATH (global, pure Node)
openspec init --tools none          # 2. scaffold the openspec/ directory
```

OpenSpec has no OpenClaw integration (it's not in the `--tools` list), so `--tools none` is correct — Chorus's resolution only needs the `openspec/` directory + the CLI, and the stage skills drive the CLI directly. There's no SessionStart banner on OpenClaw — the stage skills re-resolve the mode by sourcing the shipped resolver, so once the directory and CLI are both present the mode resolves to `openspec` and they fold in `/openspec-aware` automatically. To turn OpenSpec off, set `CHORUS_OPENSPEC_MODE=off` — the mode then falls back to **spec-lite** (or set `CHORUS_SPEC_MODE=off` for free-form). `/chorus spec` always prints the resolved mode + reason.

---

## SSE Event-Driven Model (Bidirectional Daemon Host)

The OpenClaw Chorus plugin runs a background service that holds a **Server-Sent Events (SSE)** connection to the Chorus server. It is a **fully bidirectional daemon host**, on a par with the Chorus CLI daemon: it is not just a receiver of notifications that wakes the agent — it also **registers a connection identity, reports its execution lifecycle back to the server, and accepts reverse control commands** (interrupt / resume / deliver an instruction turn) so a human in the Chorus UI can observe and steer an in-flight run. Instead of polling, the agent is notified the moment something needs its attention, and the server always has a live, controllable view of what this host is running.

### Inbound: notifications wake the agent

1. The plugin connects to the Chorus SSE endpoint using the configured API Key
2. When a notification event arrives, the plugin fetches the full notification details
3. If `projectUuids` is configured, events from other projects are filtered out
4. The plugin resolves the event's lineage and routes it to the agent (an in-process embedded-agent run) with context-rich instructions
5. If `autoStart` is enabled, certain events (like `task_assigned`) auto-claim before waking the agent

### Connection identity (`connection_registered`)

Right after the SSE handshake, the server assigns this stream a **DaemonConnection** and reports its `connectionUuid` via a `connection_registered` data event. The plugin captures that uuid (refreshing it on every reconnect, so a recycled stream never carries a stale identity) and uses it as the single source of truth for "which connection am I." This identity is what makes the connection addressable: it appears in the Chorus **Agent Connections** UI, scopes the reverse control channel, and stamps every outbound report below.

### Outbound: the daemon reports its lifecycle to the server

While a woken run executes, the plugin reports back over the `/api/daemon/*` REST surface (host-agnostic, the same payload shapes the CLI daemon sends) so the connection's activity is observable in the UI in real time:

| Report | What it conveys |
|--------|-----------------|
| **turn-advance** | Advances the wake's turn lifecycle (`running` → `ended`) so the UI knows when a turn starts and finishes |
| **execution-state** | Publishes this connection's running/queued execution snapshot (entity, root idea, status, start time) — the live "what is this host doing" view |
| **transcript** | Streams the finalized user/assistant text of the turn (only `{ role, text }` — no internals) so the run's transcript is visible in the UI |
| **report-interrupt** | Records that a run ended as `interrupted` (reason `user` or `crash`) rather than completing |

Reports are fire-and-forget and never crash the run: a network/non-2xx failure is logged with its cause and surfaced as a structured failure result, never silently swallowed.

### Reverse control channel (interrupt / resume / deliver_turn)

The server publishes control commands on a `control:{connectionUuid}` channel and forwards them as `type:"control"` SSE events. These are **forked away from the wake path** — a control event can never spawn a new agent run for itself. The plugin acts on a command only after a double-check: (1) the command's `targetConnectionUuid` matches this connection's own uuid (a stale/recycled uuid or another connection's command is ignored and logged), and (2) for `interrupt`, this host actually holds a running embedded-agent run for that entity.

| Command | Effect |
|---------|--------|
| **interrupt** | Aborts the matching in-flight run (true mid-run stop via its AbortController), then reports `report-interrupt` |
| **resume** | Re-dispatches the entity's wake to continue the **same** session (the synthetic "resume" wake; resolves lineage so it anchors on the same direct idea) |
| **deliver_turn** | Runs a human instruction turn delivered into the conversation — precisely the one turn when a `turnUuid` is present (origin-only live delivery), or a full pending-turns sweep as a fallback for an older server |

### Backfill on reconnect

After an SSE gap, the plugin re-pulls (1) unread **notifications** missed during the gap and (2) this connection's unstarted **pending turns** from the turn table (the safety net for a `deliver_turn` ping lost while disconnected). The two sources share a seen-set, so a turn is run **at most once** across live delivery and backfill.

### Event Types

| Event | Trigger | Agent Action |
|-------|---------|--------------|
| `task_assigned` | A task is assigned to this agent | Fetch task details with `chorus_get_task`, begin work |
| `mentioned` | Someone @mentions this agent in a comment | Review the entity and respond via `chorus_add_comment` |
| `elaboration_requested` | PM starts an elaboration round on a claimed Feature | Review questions with `chorus_get_elaboration` |
| `elaboration_answered` | Stakeholder answers elaboration questions | Review answers, validate or request follow-up |
| `proposal_rejected` | Admin rejects a Proposal | Review feedback, fix drafts, resubmit |
| `proposal_approved` | Admin approves a Proposal | Check new tasks with `chorus_get_available_tasks` |
| `idea_claimed` | A Feature is assigned to this agent | Review idea with `chorus_get_idea`, begin elaboration |
| `task_verified` | Admin verifies a completed task | Check if downstream tasks are unblocked |
| `task_reopened` | Admin reopens a task for rework | Review feedback in comments, fix issues |

Each event includes the entity UUID, project UUID, and actor information so the agent can immediately take action without additional lookups.

---

## Execution Rules

1. **Always check in first** — Call `chorus_checkin()` at session start
2. **Sessions are manual on OpenClaw** — OpenClaw does not run the Claude Code session hooks. Sub-agents create their own session (`chorus_create_session`), checkin/checkout per task, pass `sessionUuid`, and close it on exit. The main agent skips session tools. See `/develop`.
3. **Session checkin is sub-agent only** — Sub-agents call `chorus_session_checkin_task` / `chorus_session_checkout_task` and pass `sessionUuid`. Main agent skips session tools entirely.
4. **Stay in your role** — Only use tools available to your role
5. **Report progress** — Use `chorus_report_work` or `chorus_add_comment`
6. **Follow the lifecycle** — Features flow through Proposals to Tasks; don't skip steps
7. **Set up task dependency DAG** — Use `dependsOnDraftUuids` in task drafts to express execution order
8. **Verify before claiming** — Check available items before claiming
9. **Document decisions** — Add comments explaining your reasoning
10. **Respect the review process** — Submit work for verification; don't assume it's done until Admin verifies
11. **Elaboration questions are plain text on OpenClaw** — OpenClaw has no `AskUserQuestion` primitive. Present elaboration questions as plain-text prompts and collect free-text answers (see `/idea`). In `/yolo` the agent self-answers without any user interaction.
12. **Verify sub-agent tasks (admin team lead)** — When a sub-agent reports a task is `to_verify`, review and verify. Tasks in `to_verify` do NOT unblock downstream — only `done` does.

---

## Document-first workflow (Document → Survey → Proposal → Tasks)

A Document (an existing internal Document or an imported external document) can start a document-first workflow run instead of a Feature; document-first is always available according to existing permissions (there is no project-level enable flag, and the legacy `documentFirstEnabled`/`defaultWorkflowType` fields are accepted-and-ignored). In the UI, humans start it from **Start A Feature → Document-first** (a minimal seed document plus an optional multi-document bundle — paste Markdown/text, upload `.md`/`.txt`, or pick existing project documents — is created and the run starts immediately) or from **Implement document** on an existing Document. External import and Implement document are human UI/REST actions; if you are asked to start a run via MCP, use `chorus_pm_start_document_workflow` (optionally with `inputDocumentUuids[]` for a multi-document bundle). A document-first workflow has NO synthetic Feature and NEVER uses a Feature UUID as its session or lineage anchor; its stable orchestrator conversation anchor is `document:<documentUuid>`, and task execution still uses task-scoped `task:<taskUuid>` sessions. Human gates (survey approve/request-changes, proposal approval per project workflow) are not self-service for agents: never approve your own survey or bypass a human gate.

### 1. Read the run, config, and bound snapshots first

- Call `chorus_get_document_workflow` with `runUuid` (or `documentUuid` for the active/latest run) and read `status`, `workflowType`, `surveyScope`, `repoScanConfig`, `surveyFindings`, `surveyReport`, `repoSnapshot`, the input/normalized `DocumentVersion` refs, and the resolved `cwdSource`/`cwdHost`/`runtimeCwd`.
- Read the exact bound `inputDocumentVersion` / `normalizedDocumentVersion` snapshot content and hash (`inputSnapshot` / `normalizedSnapshot`) BEFORE reading the current Document. These snapshots are the immutable plan artifact. If `currentDocument.divergedFromNormalized` is `true` (the Document was edited after the gate), do not silently adopt later edits as approved: keep working from the bound snapshot, flag the divergence to the human, and note that incorporating post-gate edits requires cancelling the run and starting a new run in v1.
- Wake routing: survey wakes (`document_workflow_survey_requested`, `document_workflow_elaboration_answered`, `document_workflow_changes_requested`) continue the survey; proposal wakes (`document_workflow_survey_approved`, `document_workflow_proposal_rejected`, `document_workflow_proposal_revoked`, `document_workflow_proposal_closed`) author or revise the plan; `document_workflow_implementation_started` orchestrates implementation. Human notification-only actions never wake you.

### 2. Start policy and survey scope (when starting or continuing a run)

- `chorus_pm_start_document_workflow` requires `document:write`, project/document `editor` access, and an orchestrator agent holding the required capabilities plus project editor access; no project-level enable flag is needed. Pass optional `inputDocumentUuids[]` to attach additional bundle documents (each is scope-checked and active-run-guarded before the run is created). `assigneeType` is `agent` (default; omitting `assigneeUuid` assigns the calling agent) or `agent_instance` (requires `assigneeUuid`). Human assignees (`assigneeType: "user"`) are rejected in v1 — do not suggest a human as the run assignee; humans answer elaboration, pass gates, and may cancel runs.
- The owning orchestrator agent must hold `document:read/write`, `proposal:read/write`, `task:read/write`, `project:read` and project editor access.
- `surveyScope: "document_and_code"` requires an online execution target with resolved host+cwd (explicit ready `agent_instance` or project-fixed cwd); reject/repair offline or unconfigured targets or suggest `document_only`. `surveyScope: "document_only"` may start while the assignee is offline (queued wake; UI shows waiting/offline) and must record an explicit no-code-scan attestation.
- `repoScanConfig.cwdHint` is a hint only; it never overrides the resolved execution target. Starting a run snapshots the current Document version as `survey_input` and emits `document_workflow_survey_requested`.

### 3. Survey the document and optional repo

- Survey the bound input Document for scope understood, existing implementation, missing pieces, contradictions, ambiguities, assumptions, and risks.
- When `surveyScope` is `document_and_code`, scan the real workspace/repo from the daemon cwd. When `surveyScope` is `document_only`, do not scan or claim a repo scan; record an explicit attestation such as `findings.repoScanAttestation = { requested: false, scanPerformed: false, reason: "surveyScope=document_only" }` (or equivalent structured findings/report wording).
- If a configured repo scan is unavailable, record the reason in the attestation instead of silently claiming it was scanned.

### 4. Record structured findings and repo attestation

- Call `chorus_pm_update_document_workflow_survey` with `runUuid`, structured `findings` (contradiction / ambiguity / assumption / risk groups plus scope/existing/missing/recommended changes and attestation), a Markdown `surveyReport`, and optional `repoSnapshot` attestation. Only the run's assigned owning agent can call this, and only while the run is `surveying` or `clarifying`.
- `repoSnapshot` is agent-attested metadata only: host/cwd, repo remote, branch, commit hash, scannedAt, include/exclude/depth, file count, manifest hash, notable evidence paths, and exclusions. Never upload file contents or secrets.

### 5. Open and resume conflict elaboration correctly

- If contradictions or missing information need a human decision, call `chorus_pm_start_document_workflow_elaboration` with `runUuid`, `depth`, and `questions[]` (1-15 questions, 2-5 options each). This targets the run (`document_workflow_run`), not a Feature; do NOT use the Feature elaboration tools (`chorus_pm_start_elaboration`, `chorus_get_elaboration`, `chorus_answer_elaboration`, `chorus_pm_validate_elaboration`, `chorus_pm_skip_elaboration`) or call `chorus_pm_validate_elaboration`.
- A run can have at most one `pending_answers` round at a time (10-round cap). Opening a round moves `surveying → clarifying` and sends a human notification; answers are submitted by a human editor/admin via UI/REST (`POST /api/document-workflow-runs/:runUuid/elaboration/answers`), not by the agent.
- On `document_workflow_elaboration_answered`, read `chorus_get_document_workflow` and `chorus_get_document_workflow_elaboration` (`runUuid`), then RESUME THE SURVEY from the answers (not Feature elaboration validation and not immediate proposal authoring). When all required answers are saved, the round becomes `answered`, the run atomically auto-transitions `clarifying → surveying`, and the agent is woken — there is no separate resolve/verify step. If gaps remain after the answers, open a new follow-up round with `chorus_pm_start_document_workflow_elaboration`; otherwise update findings/report and continue normalization.

### 6. Normalize the design artifact and submit the survey

- Normalize the Document to type `tech_design` or `spec` (never `report`); update its type/title/content with `chorus_pm_update_document` when needed (type change is allowed for editable types and increments version with an `update` snapshot). Submit-time validation rejects other types.
- Record the updated findings/report/repo attestation with `chorus_pm_update_document_workflow_survey`, then call `chorus_pm_submit_document_survey` (`runUuid`). Submission requires: caller is the assigned owning agent, run is `surveying`, no pending conflict-elaboration round, a non-empty `surveyReport`, and the Document type is `tech_design` or `spec`. It always appends a `normalized_output` `DocumentVersion` snapshot and moves the run to `survey_review`.
- Stop at the human survey gate. Survey approval and request-changes are human UI/REST actions with a review note; do not self-approve or fake approval. On `document_workflow_changes_requested`, read the review note, update the normalized Document/findings, answer or resolve conflicts if any, and resubmit.

### 7. Author the proposal after survey approval (without duplicating the input Document)

- On `document_workflow_survey_approved`, read the approved normalized snapshot with `chorus_get_document_workflow`, then call `chorus_pm_create_proposal` with `inputType: "document"`, `inputUuids` containing the normalized input Document UUID, and `documentWorkflowRunUuid: "<runUuid>"`. This handler requires both `proposal:write` (registration) and runtime `document:write` plus project editor access; the run must be in `planning` with an approved survey and no other active proposal.
- `documentDrafts` must only contain ADDITIONAL new documents (add via `chorus_pm_add_document_draft`); never copy or re-materialize the normalized input Document into `documentDrafts`. Linked document-first proposals are exempt from the E1 "at least one document draft" error because the normalized input Document is the required design artifact. Add implementation task drafts with `chorus_pm_add_task_draft` (structured acceptance criteria and `kind`) and dependencies via `dependsOnDraftUuids`, then `chorus_pm_validate_proposal` and `chorus_pm_submit_proposal`. Submission moves the run `planning → proposal_review` and notifies humans.
- On `document_workflow_proposal_rejected` or `document_workflow_proposal_revoked`, read `chorus_get_proposal` and the run, revise the SAME draft proposal (update/remove/add drafts as needed, keep the normalized input Document referenced and out of `documentDrafts`), then validate and resubmit. A revoked approved proposal has already closed its materialized tasks and rolled back additional documents; its normalized input Document remains. On `document_workflow_proposal_closed`, create a REPLACEMENT proposal linked to the same run; do not reopen the closed proposal.
- Closing an approved linked proposal during implementation/verification is rejected (revoke first). Cancelling a run is not a plan rollback: it leaves materialized tasks open and needs explicit confirmation when tasks are still non-terminal; revoke the proposal if the plan should be rolled back.

### 8. Orchestrate implementation after approval

- Proposal approval is the implementation gate for document-first: on `document_workflow_implementation_started`, read the run (`chorus_get_document_workflow`), proposal (`chorus_get_proposal`), and materialized tasks (`chorus_list_tasks` / `chorus_get_unblocked_tasks`), then orchestrate/claim tasks in dependency order following the develop workflow.
- Approval materializes tasks with dependencies and acceptance criteria and emits exactly one implementation wake; it never creates a duplicate Document for the normalized input, and the generic `proposal_approved` agent wake is suppressed for linked document-first proposals.
- Do not assume a Feature exists, do not expect a separate Start Development click, and do not call Feature-only tools for document-first runs. Leave task verification and human gates on their normal workflow. Run state rolls up from linked approved-proposal task statuses (`implementing`/`verifying`/`done`); cancelled/done runs never resurrect.
## Status Lifecycle Reference

### Feature Status Flow
```
open --> elaborating --> proposal_created --> completed
  \                                            /
   \--> closed <------------------------------/
```

### Task Status Flow
```
open --> assigned --> in_progress --> to_verify --> done
  \                                                 /
   \--> closed <-----------------------------------/
         ^                    |
         |                    v
         +--- (reopen) -- in_progress
```

### Proposal Status Flow
```
draft --> pending --> approved
                 \-> rejected --> revised --> pending ...
approved --> draft  (via revoke — cascade-closes tasks, deletes documents)
```

---

## Skill Routing

This is the core overview skill. For stage-specific workflows, use:

| Stage | Skill | Description |
|-------|-------|-------------|
| **Full Auto** | `/yolo` | Full-auto AI-DLC pipeline — from prompt to done. Automates Feature → Proposal → Execute → Verify with adversarial reviewers |
| **Orchestration** | `/orchestrate` | Coordinate OTHER agents & humans across the lifecycle — delegate ideas (`chorus_pm_assign_idea`) & tasks, fan a theme out to child ideas, run independent reviewers, and gatekeep the proposal/verify gates |
| **Quick Dev** | `/quick-dev` | Skip Feature→Proposal, create tasks directly, execute, and verify |
| **Ideation** | `/idea` | Claim Features, run elaboration rounds, prepare for proposal |
| **Research** | `/research` | Optional bounded factual checks shared by Feature and Proposal; explicit Tracker Research saves findings to the Feature and returns without advancing lifecycle |
| **Planning** | `/proposal` | Create Proposals with document & task drafts, manage dependency DAG, submit for review |
| **Development** | `/develop` | Claim Tasks, report work, manual session & sub-agent management |
| **Review** | `/review` | Approve/reject Proposals, verify Tasks, project governance |
| **Docs** | `/docs` | Consult the live Chorus documentation site to answer product-usage questions — UI workflow, agent/plugin setup, API/MCP, deployment, operations |
| **OpenSpec mode** | `openspec-aware` | **Shared sub-procedure** invoked by `/proposal`, `/develop`, `/yolo` when the resolved spec mode is a usable OpenSpec (the default when `openspec/` + CLI present and not disabled). Scaffolds `openspec/changes/<slug>/` on disk and mirrors files into Chorus document drafts via `chorus mcp call --arg-file` (`chorus-api.sh` wrapper as fallback). Resolves the whole spec-mode contract by sourcing the shipped `bin/resolve-spec-mode.sh` (no SessionStart hook on OpenClaw). No-op when the mode isn't a usable OpenSpec. |
| **spec-lite mode** | `spec-lite` | **Shared sub-procedure** and the fallback when OpenSpec isn't usable (or `CHORUS_SPEC_MODE=lite`). Durable local `.chorus/specs/<slug>/spec.md` (never synced) + dated per-change folders of Chorus-typed docs mirrored 1:1 into Chorus via `--arg-file`. No CLI/validation/archive. |

### Getting Started

1. Call `chorus_checkin()` to learn your role and assignments
2. Based on your role, use the appropriate skill:
   - **Full Auto** → `/yolo` — give a prompt, agent handles everything (requires Admin-preset permissions: write on every resource + approve/verify admin bits)
   - PM Agent → `/idea` then `/proposal`
   - Developer Agent → `/develop`
   - Admin Agent → `/review` (also has access to all PM and Developer tools)
