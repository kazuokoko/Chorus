# Design: Custom Jira-like task workflows with column-bound agent automation

> Retroactive design artifact describing the implementation as it exists at commit `2d70070` on `feature/jira-like-workflow-agent`. Authoritative product/tech intent: `reports/2026-12-21-jira-workflow/specs/{prd,tech_design}.md`.

## Overview

The feature introduces a dedicated workflow layer with two coordinated state planes:

1. **Workflow state plane** — canonical business/board state. `Task.workflowStatusUuid` points to a persisted `WorkflowStatus`; board columns are exactly these statuses; transitions are directed graph edges.
2. **Core lifecycle plane** — the existing fixed `Task.status` (`open | assigned | in_progress | to_verify | done | closed`), still authoritative for verification gates, dependencies, rollups, research eligibility, session observability, and legacy skills.

The workflow transition engine is the **single write authority** for workflow transitions: it validates graph edges, synchronizes both planes transactionally, reuses the legacy core-transition side effects, writes audit/activity rows in the same transaction, and emits automation triggers after commit. Legacy core mutators never bypass the board state — a reverse projection helper runs inside their transactions.

Deliberately avoided: a queue/worker dependency (the existing daemon notification/turn pipeline is sufficient), a long-lived workflow cache (per-request resolution only), MCP configuration tools (human UI/REST-only in v1), and any change to task assignment semantics.

## Data model

All rows are company-scoped and UUID-first (`prisma/schema.prisma`, migration `20261221090000_workflow_foundation`).

### WorkflowTemplate

Company-level reusable template: `uuid`, `companyUuid`, `name`, `description`, `isDefault` (at most one default per company — enforced), `revision` (monotonically incremented on every content change), `createdByUuid`, timestamps.

### WorkflowStatus

Persisted status owned by a template or a project workflow:

- `scopeType` (`template | project`) + `scopeUuid` — ownership.
- `key` — immutable lowercase machine key (`/^[a-z][a-z0-9_]{0,31}$/`), unique within scope.
- `label`, `description`, `color`, `icon`, `sortOrder`.
- `lifecycleCategory` (`todo | in_progress | verification | done | closed`) — compatibility metadata, **not** the board state.
- `enterCoreStatus` — optional exact core status applied on entry; when absent the category default is used unless the current core status already belongs to the target category.
- `isInitial`, `isTerminal`, `isSystemSeeded` (protects migrated default rows), `archivedAt`.

### WorkflowTransition

Directed edge owned by the same scope as its statuses: `key`, `label`, `fromStatusUuid`, `toStatusUuid`, `sortOrder`, `automationPolicy` (`inherit | agent_allowed | manual_only | final_completion_allowed`). Unique `(scopeType, scopeUuid, fromStatusUuid, toStatusUuid)`; self-loops and duplicates rejected by `validateWorkflowGraph`; the graph must keep at least one initial and one terminal status, and edges may not dangle.

### ProjectWorkflowConfig

Per-project inheritance/override state: `projectUuid` unique, `templateUuid`, `mode` (`inherit | override`), `templateRevisionAtOverride` (provenance captured at materialization), `automationMode` (`manual_gates | agent_handoff | full_auto`, default `manual_gates`), `automationMaxConsecutive` (default 8, clamped to 1–20, never disable-able).

### WorkflowStatusAgentBinding

Project-scoped-only binding per status: `primaryAgentUuid`/`primaryAgentInstanceUuid` (exactly one primary target), `backupAgentUuid`/`backupAgentInstanceUuid` (at most one backup target), `instructions` (markdown/text), `enabled`. Unique `(projectUuid, statusUuid)`; targets must belong to the same company and pass project-access validation (`validateBindingTargets`).

### Task change

`Task.workflowStatusUuid` (nullable). `Task.status` is **not** repurposed or removed.

### WorkflowAutomationCircuit

Per-task circuit-breaker row (exactly one per task): `consecutiveAutomatedCount`, `pausedAt`, `lastEntryEventKey`. Persisted state — not prompt-only — so loop protection is deterministic.

### Audit

Existing `Activity` rows; no separate audit table. Actions: `workflow_configured`, `workflow_transitioned`, `workflow_transition_rejected`, `workflow_status_entered` (canonical status-entry event), `workflow_automation_paused`, `workflow_final_completion_auto`, plus legacy `force_status_change` when force is used. `value` carries from/to workflow status UUIDs+keys+labels, transition UUID/key, core from/to statuses, actor type/kind, source, binding snapshot, instructions, outgoing transitions, `entryEventKey`, delivery recipient role (`primary | backup | none`), stalled outcome, automation budget count/max/paused, and rejection reasons. Backup/offline delivery is metadata on `workflow_status_entered`, not separate event names — one taxonomy end to end.

## Effective workflow resolution (`workflow.service.ts`)

`getEffectiveWorkflow(companyUuid, projectUuid, db?)`:

1. Load `ProjectWorkflowConfig` (created lazily by `ensureProjectWorkflowConfig`, default `inherit` against the company default template).
2. `inherit` → read template-scoped statuses/transitions live; `override` → read project-scoped rows.
3. Load project-scoped bindings keyed by status UUID. Because bindings key to the **effective** status UUIDs, `materializeProjectOverride` remaps each binding from template status UUIDs to the copied project status UUIDs during copy.
4. Return one immutable snapshot: statuses ordered by `sortOrder`, transitions, bindings, automation mode/budget, provenance. Request-scoped only — no long-lived cache.

`materializeProjectOverride` copies statuses+transitions+remapped bindings transactionally on first local edit, recording `templateRevisionAtOverride`. Subsequent template edits do not touch the override. Reset-to-template is a separate destructive operation with an explicit status migration map.

Lazy resolution: `lazyResolveTaskWorkflowStatus` / `resolveTaskWorkflowStatusUuid` repair null/dangling `workflowStatusUuid` on read/write using the lifecycle-category fallback chain (`closed` falls back through `done`/`todo` — the migrated default board intentionally has no separate Closed column). `backfillProjectTaskWorkflowStatuses` performs bulk backfill.

## Transition engine (`workflow-transition.service.ts`)

`transitionTaskWorkflow(input)` — input: `companyUuid`, `projectUuid`, `taskUuid`, optional `targetStatusUuid`/`transitionUuid`/`expectedWorkflowStatusUuid` (stale-source guard), `actorType`, `actorUuid`, `actorKind` (`human | assignee_agent | workflow_agent | system`), `force`, `source` (`board | task_api | mcp | automation | migration`), session attribution.

Algorithm (single transaction):

1. Lock in deterministic order — research project lock first (same lock as legacy core transitions), then `SELECT ... FOR UPDATE` on the task row.
2. Load effective workflow inside the transaction; lazily repair null/dangling workflow state (part of workflow authority).
3. `expectedWorkflowStatusUuid` mismatch → reject `stale_source`, no state changes or wakes.
4. Resolve the outgoing edge. Fan-out is explicit: a single outgoing edge may be inferred for legacy convenience, but multiple outgoing edges require `targetStatusUuid` or `transitionUuid` (`explicit_target_required`) — automation never chooses a business path implicitly.
5. Authorize the actor (lanes below); failures are audited as `workflow_transition_rejected` (403) without leaking cross-company existence.
6. Dependency gate: entering an execution-like core target (`in_progress`) runs the existing `checkDependenciesResolved`; force remains restricted to `user`/`super_admin` exactly as before, audited as `force_status_change`.
7. Acceptance gate: entering `done` non-automatically uses the existing acceptance-criteria verification gate unchanged. Automated final completion uses the evidence contract below.
8. Automation circuit: upsert the circuit row; if paused and the transition is automated, reject `automation_paused`. Increment the counter for automated transitions; reset it (and clear `pausedAt`/`lastEntryEventKey`) for manual human (`user`/`super_admin`) transitions. Reaching the budget sets `pausedAt` and writes `workflow_automation_paused`.
9. Write `Task.workflowStatusUuid` first, then — when the derived core status differs — run the shared `applyTaskUpdateInTx` core update with `skipWorkflowProjection: true` so reverse projection cannot override the exact chosen workflow target. Core derivation: `enterCoreStatus` if configured → else keep current core status if it already belongs to the target category → else category default.
10. Write `workflow_transitioned` + `workflow_status_entered` (+ `workflow_final_completion_auto` / `workflow_automation_paused` when applicable) in the same transaction; publish events after commit.

Domain rejections commit their audit row and return; infrastructure failures throw and roll back everything (state, audit, circuit).

`entryEventKey` (`taskUuid:transitionUuid:targetStatusUuid:count:uuid`) makes duplicate delivery of a committed entry idempotent downstream — the notification listener drops already-seen keys (`markWorkflowEntrySeen`), and duplicates never consume budget twice.

## Reverse projection (`workflow-projection.service.ts`)

`projectCoreStatusChangeIntoWorkflow` is invoked inside the same transaction as every legacy core transition (`updateTask` paths, assign/release, submit-for-verify, verify/reopen):

- If the current workflow status already belongs to the resulting lifecycle category, leave it untouched.
- Otherwise select the category's initial/default workflow status; prefer a target reachable through the configured directed graph (BFS `hasWorkflowPath`).
- If no configured path exists, still move the pointer directly — this is a **system compatibility migration**, not a user/agent edge bypass — and record a compatibility audit warning.

The module deliberately avoids importing `task.service.ts` to prevent a service dependency cycle.

## Actor authorization lanes

`authorizeWorkflowActor` — narrower than `task:admin`, scoped to the current task/status/binding:

| Lane | Rule |
|---|---|
| `system` | Always allowed (migration/projection). |
| `human` | `super_admin` allowed; `user` requires project **editor** access. |
| `assignee_agent` | Caller must be the task's assignee logical agent; project visibility (`viewer`) + `task:write` capability enforced by transport. |
| `workflow_agent` | Caller must resolve to the **primary or backup logical agent of the enabled binding on the current status** (instance pins resolve to owning agent); project visibility + `task:write`. |

Edge policy evaluation for agents: `manual_only` always denied; protected final transitions (terminal/`done`-like targets, including custom terminals mapping to `closed`) require `full_auto` mode **and** policy `final_completion_allowed` or `inherit`; otherwise `agent_allowed` edges pass, and `inherit` edges pass only in `agent_handoff`/`full_auto` modes. Humans use the board/editor lane regardless of edge automation policy. **Task assignment is never changed** by any workflow transition.

Automation modes:

- `manual_gates` (default): agents execute only `agent_allowed` edges; verification/done remain human-gated.
- `agent_handoff`: agents execute all non-final configured edges from their active bound status; finals remain human-gated.
- `full_auto`: `agent_handoff` plus automated final completion on `final_completion_allowed`/`inherit` edges, subject to the evidence gate.

## Automated final completion evidence gate

Before any automated protected-final transition, `checkAutomatedFinalCriteria` loads all required acceptance criteria in the same transaction. The transition is rejected (`acceptance_criteria_not_ready`, visible, task stays put) unless **every required criterion has `devStatus = passed` with non-empty developer evidence**. On success the engine writes `workflow_final_completion_auto` with actor, transition, and a criteria snapshot/evidence references — a narrowly scoped configured override of the human verification gate, not a blanket `task:admin` grant. Manual/human completion uses the pre-existing acceptance gate unchanged; dependencies are never bypassed; force semantics are not expanded.

## Automation circuit / loop guard

Cyclic graphs are legal; automation is bounded. The per-task `WorkflowAutomationCircuit` increments on every automated transition, resets on manual human transitions or explicit resume (`POST /api/tasks/[uuid]/workflow-automation/resume` → `resumeWorkflowAutomation`, project editor). At the budget (default 8, configurable 1–20 per project, never disabled in v1) the engine sets `pausedAt`, writes `workflow_automation_paused`, emits the entry with `deliveryRecipientRole: "none"` / `stalledOutcome: "automation_paused"` — the listener suppresses wakes — and rejects further automated transitions with `automation_paused` until recovery. Re-entering a status after leaving it intentionally re-triggers the agent, but every automated re-entry counts toward the budget, so `A → B → A` configurations terminate in a visible paused state. Duplicate delivery never double-counts.

## Template revision propagation & migration protection (`workflow-template.service.ts`)

- `updateCompanyDefaultTemplate` replaces metadata/statuses/transitions atomically in one transaction and increments `revision`. Inheriting projects read the new revision live; materialized overrides are untouched (copy-on-override).
- `archiveTemplateStatus` / `deleteTemplateStatus` refuse while any task in any **inheriting** project uses the status (`TemplateStatusInUseError`) unless a migration target is supplied. The target must be lifecycle-compatible (`assertLifecycleCompatibleTarget`); migration is applied across all affected inheriting projects in one audited operation (`migrateStatusUsage`). System-seeded rows are protected from destructive deletion without migration. `assertGraphRemainsValid` keeps the post-edit graph valid (initial/terminal presence, no dangling edges).
- Workspace admins manage the template from workspace Settings (`workflow-template-settings.tsx`), following the document-type settings pattern.

## Trigger pipeline (lockstep)

The existing notification → daemon turn pipeline is reused; no parallel scheduler.

1. Transition commit emits `workflow_status_entered` activity carrying task/project/statuses/transition/binding snapshot/instructions/outgoing transitions/actor/provenance/recipient role/budget state/`entryEventKey`.
2. `notification-listener.ts` maps `task:workflow_status_entered` → notification action `workflow_status_entered`. Recipient resolution: primary first; backup is added **only** when the primary is offline (and is not the exact same target), or when no eligible primary exists. Recipients are filtered by project access; the transitioning agent does not wake itself. Paused automation short-circuits before any notification.
3. `notification-turn.ts` maps the action to turn trigger `workflow_status`; `TURN_TRIGGERS` includes `workflow_status`.
4. `cli/event-router.mjs` maps `workflow_status_entered → workflow_status`; `cli/prompts.mjs` builds the wake prompt: task/project UUIDs, status key/label, causing transition, primary-vs-backup role, **trigger-only semantics — never change task assignment**, column instructions, automation budget/paused state, required next step (`chorus_get_task` + `chorus_get_task_workflow`, do the column work, then `chorus_workflow_transition_task`; comment and end the turn when blocked).
5. Plugin/OpenClaw parity surfaces updated for the same taxonomy.

Offline/backup routing (`1 + 4`): instance-pinned offline primary → notify-only persistent wake record, never silently rerouted to another instance of the same agent. A configured backup gets its own notification/wake following its own binding type and liveness. Bare primary with no online daemon → same notify + backup policy (no arbitrary online-first routing). Both unavailable → notification persists, automation surfaces as stalled; no queue/retry beyond the existing reconnect notification-backfill.

## REST surface

- `GET/PUT /api/settings/workflow-template` — read/atomically update the company default template (workspace admin; revision increments).
- `POST /api/settings/workflow-template/statuses/[statusUuid]/archive`, `DELETE .../statuses/[statusUuid]` — migration-protected archival/deletion.
- `GET /api/projects/[uuid]/workflow` — effective workflow (viewers).
- `PUT /api/projects/[uuid]/workflow/override`, `POST .../workflow/reset` — materialize/update override; reset-to-template with migration map (editors).
- `POST/PATCH/DELETE /api/projects/[uuid]/workflow/statuses[/statusUuid]`, `PUT .../workflow/transitions` — override graph management.
- `PUT .../workflow/statuses/[statusUuid]/agent-binding` — primary/backup/instructions binding.
- `POST /api/tasks/[uuid]/workflow-transitions` — execute a validated transition (human board path or authorized workflow/assignee agent).
- `POST /api/tasks/[uuid]/workflow-automation/resume` — explicit circuit recovery (project editor).

All mutations scope by company/project and enforce project access in the service layer.

## MCP surface (scoped)

- `chorus_get_task_workflow` (`public.ts`, `task:read`) — effective workflow, current task workflow/core state, allowed outgoing transitions, active binding/instructions, and caller-specific transition authority (`workflow-agent.service.ts`).
- `chorus_workflow_transition_task` (`developer.ts`, `task:write`) — execute a transition through the same engine; runtime authorization decides assignee-agent vs workflow-agent lane.

**V1 keeps workflow configuration human UI/REST-only** — no MCP configuration mutation, so an automated agent cannot enlarge its own automation authority. Permission map, collection contract, `docs/MCP_TOOLS.md`, and both skill trees updated.

## UI surfaces

- **Dynamic Kanban** (`kanban-board.tsx`, `tasks/actions.ts`): columns from the effective workflow in configured order; droppable IDs are workflow status UUIDs; tasks grouped by `workflowStatusUuid`; invalid drops rejected client-side with localized explanation and revalidated server-side; dependency/acceptance blocked dialogs preserved; migrated default projects render identically to the old four-column board.
- **Project settings Workflow tab** (`project-workflow-tab.tsx`): ordered status list with add/rename/color/archive/delete, directed-edge editor with automation policy, primary/backup agent binding editor with instructions, automation mode + final-completion opt-in display, inherit/override/reset with provenance badge.
- **Workspace template settings** (`workflow-template-settings.tsx`): template metadata/statuses/transitions with revision semantics and migration-target flows.
- **Task detail**: workflow status label/key vs core lifecycle status shown distinctly; current binding/instructions, offline/backup state, automation-paused state + recovery affordance, and recent transition history.
- All strings i18n'd in `en` + `zh` (`workflowBoard.*`, `projectSettings.workflow.*` namespaces); shadcn/ui throughout; light/dark theme rules; `docs/design.pen` updated via Pencil.

## Migration / backfill / rollback

1. Migration `20261221090000_workflow_foundation` adds the six models + `Task.workflowStatusUuid`.
2. `ensureCompanyDefaultTemplate` seeds one default template per company matching the legacy board: `todo` (category `todo`, preserves open/assigned), `in_progress`, `to_verify` (verification), `done` (terminal) — no separate Closed column; `closed` projects into `done` via the fallback chain. Transitions seeded: `todo → in_progress`, `in_progress → to_verify`, `to_verify → done`, `to_verify → in_progress` (reopen).
3. Backfill maps existing tasks by core status (`open`/`assigned → todo`, `in_progress → in_progress`, `to_verify → to_verify`, `done`/`closed → done`); lazy resolution covers stragglers on read/write.
4. Existing projects default to `inherit` and behave exactly like the pre-feature board; legacy REST/MCP core transitions remain valid and project into the workflow layer.

**Rollback limitation**: dropping the new tables is only safe before any project override is materialized. After adoption, rollback would require preserving/mapping workflow history and is intentionally out of scope for a simple revert migration — documented, not silently partial.
