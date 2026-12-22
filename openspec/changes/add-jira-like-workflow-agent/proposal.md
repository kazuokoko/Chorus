# Proposal: Custom Jira-like task workflows with column-bound agent automation

> Retroactive artifact: this feature was implemented on `feature/jira-like-workflow-agent` (through commit `2d70070`). This proposal reflects the approved scope as built, consistent with the ratified PRD/Tech Design in `reports/2026-12-21-jira-workflow/specs/`.

## Why

Chorus hard-codes the task board and lifecycle in several places:

- `Task.status` is a fixed string lifecycle: `open | assigned | in_progress | to_verify | done | closed`.
- The Kanban board has four fixed visual columns with hard-coded drag/drop status mapping (`kanban-board.tsx`, `tasks/actions.ts`).
- REST and MCP enforce fixed transitions through `TASK_STATUS_TRANSITIONS` in `task.service.ts`.
- Agent wake routing is driven by fixed notification actions (`task_assigned`, `task_verified`, …) in `notification-listener.ts` / `notification-turn.ts`.

Users need a Jira-like board where workflow columns can be added, ordered, connected by directed transitions, and bound to agents — so that when a task enters an agent-bound column, that agent is woken to process it and move it onward. Crucially, the existing six-state core lifecycle must be **preserved** as the compatibility/safety plane for legacy APIs, verification gates, rollups, and skills: custom workflow state is layered on top with explicit lifecycle mapping, not substituted for it.

## What Changes

- **Dynamic workflow statuses/columns.** Persisted `WorkflowStatus` rows (template- or project-scoped) with immutable machine key, editable label, color/icon metadata, sort order, lifecycle-category mapping (`todo | in_progress | verification | done | closed`), optional `enterCoreStatus`, initial/terminal flags, and archival. Each board column is exactly one real workflow status — not a visual alias.
- **Directed transition graph.** `WorkflowTransition` directed edges `fromStatusUuid -> toStatusUuid`, with multiple outgoing edges, reopen/backward loops, duplicate- and self-edge rejection, and per-edge `automationPolicy` (`inherit | agent_allowed | manual_only | final_completion_allowed`). Every manual or agent move is validated against the effective graph.
- **Core lifecycle compatibility plane.** `Task.status` remains authoritative for core gates; tasks gain `workflowStatusUuid`. The workflow engine synchronizes both planes transactionally, and legacy core transitions are reverse-projected into workflow state (`workflow-projection.service.ts`).
- **Company template + copy-on-override project workflow.** A company default `WorkflowTemplate` with monotonically increasing `revision`; projects `inherit` it live until the first local customization materializes a project-local copy (`ProjectWorkflowConfig.mode = override`) with provenance (`templateUuid`, `templateRevisionAtOverride`). Template edits never silently mutate overrides; template status deletion/archival is blocked while in use unless a migration target is supplied, applied across all inheriting projects in one audited operation. Reset-to-template is explicit and destructive.
- **Dynamic Kanban.** The board renders columns from the effective project workflow, groups tasks by `workflowStatusUuid`, uses workflow status UUIDs as droppable IDs, and routes drag/drop through the workflow transition engine with stale-source protection. Dependency blocking and acceptance-criteria gates are preserved.
- **Settings UI.** A Workflow tab in the project settings modal (status list, edge editor, agent binding editor, automation mode, inherit/override/reset) plus company template management in workspace Settings following the document-type settings pattern.
- **Trigger-only column agent binding.** `WorkflowStatusAgentBinding` binds a primary agent-or-instance, optional backup agent-or-instance, optional instructions, and an enabled flag per status. Entering the column **wakes** the agent but **never changes `Task.assigneeType`/`assigneeUuid`** — trigger-only semantics.
- **Offline notify-only + backup routing (`1 + 4`).** An offline (or hard-pinned offline) primary is notified persistently and never silently rerouted to an arbitrary online instance; when the primary is offline or no eligible primary exists, a distinct configured backup receives its own wake according to its own binding type and liveness. If neither is reachable the task sits in the column with visible automation state and audit entries — no silent failure.
- **Automation modes and loop guard.** Per-project `automationMode`: `manual_gates` (default), `agent_handoff`, `full_auto`. A persisted per-task `WorkflowAutomationCircuit` counts consecutive automated transitions (budget default 8, configurable 1–20, never disable-able in v1); reaching the budget writes `workflow_automation_paused`, suppresses further automated wakes, and requires explicit human/manual recovery. Re-entry re-triggers intentionally; duplicate delivery is idempotent.
- **Scoped MCP tools.** `chorus_get_task_workflow` (read effective workflow + caller-specific transition authority) and `chorus_workflow_transition_task` (execute a scoped transition as the active workflow-bound or assignee agent). **Workflow configuration is human UI/REST-only in v1** — no MCP configuration tools, so agents cannot enlarge their own automation authority.
- **Migration/backfill.** Existing companies receive a seeded default template matching the current four-column board; existing tasks are backfilled/lazily resolved into matching workflow statuses without changing their core lifecycle status; legacy REST/MCP transitions keep working via reverse projection.

## Capabilities

### New Capabilities

- `workflow-engine`: effective workflow resolution (inherit/override), the transactional directed-graph transition authority with core lifecycle synchronization, reverse projection, actor authorization lanes, automation policy evaluation, and the automation circuit breaker.
- `workflow-template-admin`: company default template management — atomic metadata/status/transition editing with revision increments, migration-protected archival/deletion across inheriting projects.
- `workflow-agent-automation`: trigger-only column bindings, the `workflow_status_entered` wake pipeline (activity → notification → turn → daemon prompt) in lockstep across server, CLI, and plugin surfaces, offline notify-only + backup routing, and automated final completion behind the evidence gate.
- `workflow-board-and-settings-ui`: dynamic Kanban, project workflow settings tab, workspace template settings, and task-detail workflow observability.

### Modified Capabilities

- `task-lifecycle`: legacy core transitions now reverse-project into workflow state; `updateTask` side effects are reused transactionally by the workflow engine. Core verification/acceptance/dependency semantics are unchanged.
- `daemon-session-conversation`: `TURN_TRIGGERS` gains `workflow_status`; daemon prompts gain a workflow-status case.

## Impact

- **Schema**: new models `WorkflowTemplate`, `WorkflowStatus`, `WorkflowTransition`, `ProjectWorkflowConfig`, `WorkflowStatusAgentBinding`, `WorkflowAutomationCircuit`; `Task.workflowStatusUuid` added. Migration `20261221090000_workflow_foundation` plus seed/backfill.
- **Backend**: `src/services/workflow.service.ts` (resolution, validation, materialization, backfill, circuit helpers), `workflow-transition.service.ts` (transition authority, authorization, final-completion evidence gate, resume), `workflow-projection.service.ts` (reverse projection), `workflow-template.service.ts` (template admin + cross-project migration), `workflow-agent.service.ts` (MCP-facing read/execute), `workflow-ui.service.ts`; `notification-listener.ts` / `notification-turn.ts` workflow wake wiring; REST routes under `/api/settings/workflow-template/*`, `/api/projects/[uuid]/workflow/*`, `/api/tasks/[uuid]/workflow-transitions`, `/api/tasks/[uuid]/workflow-automation/resume`.
- **MCP**: `chorus_get_task_workflow` (public registration, `task:read`), `chorus_workflow_transition_task` (`task:write`); permission map, collection contract, and tests updated. `docs/MCP_TOOLS.md` and skill docs updated.
- **Frontend**: `kanban-board.tsx` / `tasks/actions.ts` / task detail (dynamic columns, workflow transition drag/drop, observability), `project-workflow-tab.tsx` in project settings, `workflow-template-settings.tsx` in workspace settings; i18n keys in `en` + `zh`; light/dark theme compliance; `docs/design.pen` updated.
- **Daemon client**: `cli/event-router.mjs`, `cli/prompts.mjs` lockstep `workflow_status` trigger + prompt; plugin parity surfaces.
- **Backward compat**: fully additive for existing projects — the migrated default workflow renders and behaves like the previous fixed board; legacy agents using only `in_progress`/`to_verify` keep working.

## Out of Scope

- Manual ordering/ranking of tasks inside a column.
- Removing or redesigning the core lifecycle (`open`, `assigned`, `in_progress`, `to_verify`, `done`, `closed`).
- Silent rerouting of hard-pinned offline agents to arbitrary online instances.
- MCP-driven workflow configuration (human UI/REST-only in v1 by design).
- Automatic propagation of template edits into materialized project overrides (copy-on-override semantics).
- Bypassing project access, task dependencies, acceptance criteria, or audit logging; workflow automation never grants broad `task:admin` and never changes task assignment.
- A general-purpose rules engine, time-based SLA automation, webhooks, or external Jira import.
- Rollback migration after overrides are adopted (documented limitation — see design.md).
