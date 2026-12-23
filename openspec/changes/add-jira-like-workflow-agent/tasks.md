# Tasks: add-jira-like-workflow-agent

> Retroactive checklist mirroring the approved Chorus proposal DAG. Tasks 1–6 are implemented and verified on `feature/jira-like-workflow-agent` (through commit `2d70070`); task 7 is completed by this documentation change, while task 8 remains open. Branch/commit evidence noted per task.

## 1. Workflow data model, default template seed, and migration foundation
- [x] 1.1 Prisma models `WorkflowTemplate`, `WorkflowStatus`, `WorkflowTransition`, `ProjectWorkflowConfig`, `WorkflowStatusAgentBinding`, `WorkflowAutomationCircuit`; `Task.workflowStatusUuid` (migration `20261221090000_workflow_foundation`)
- [x] 1.2 `workflow.service.ts` foundations: key/graph validation, lifecycle-category mapping helpers, default template seeds (`DEFAULT_WORKFLOW_STATUSES`/`TRANSITIONS`), `ensureCompanyDefaultTemplate`, `ensureProjectWorkflowConfig`
- [x] 1.3 Backfill + lazy resolution of existing tasks into matching workflow statuses (`open`/`assigned → todo`, `in_progress → in_progress`, `to_verify → to_verify`, `done`/`closed → done`) without changing core lifecycle status
- [x] 1.4 Unit tests for seeding, validation, backfill (commit `86c5e03`, hardened in `b3e2a1c`)

## 2. Company workflow template management APIs and workspace settings UI
- [x] 2.1 `workflow-template.service.ts`: atomic template update with monotonic revision increments, inheriting-project live reads, override isolation
- [x] 2.2 Migration-protected archive/delete across all inheriting projects (`archiveTemplateStatus`, `deleteTemplateStatus`, lifecycle-compatible migration targets, system-seeded protection)
- [x] 2.3 REST: `GET/PUT /api/settings/workflow-template`, status archive/delete routes (workspace administrator)
- [x] 2.4 Workspace Settings UI `workflow-template-settings.tsx` following the document-type pattern; i18n en+zh; light/dark compliance
- [x] 2.5 Unit/integration tests for revision propagation, override isolation, in-use blocking/migration (commits `9a0976e`, `c65144e`)

## 3. Transactional workflow transition engine and core lifecycle projection
- [x] 3.1 `workflow-transition.service.ts`: single write authority — row locking, stale-source guard, directed-edge resolution with explicit fan-out, dependency/acceptance gates, in-transaction audit, post-commit events
- [x] 3.2 Core synchronization: `enterCoreStatus` / category-default derivation, shared `applyTaskUpdateInTx` reuse with `skipWorkflowProjection`
- [x] 3.3 Reverse projection `workflow-projection.service.ts` wired into legacy core mutators with configured-path preference and compatibility-warning fallback
- [x] 3.4 Actor authorization lanes (human editor, assignee agent, workflow-bound primary/backup agent, system), automation policy evaluation per mode
- [x] 3.5 Automated final completion evidence gate (`devStatus=passed` + non-empty evidence for every required criterion) + `workflow_final_completion_auto` audit
- [x] 3.6 Automation circuit breaker: per-task counter, budget default 8 (1–20, never disabled), `workflow_automation_paused`, resume endpoint, duplicate-event idempotency
- [x] 3.7 Unit/integration tests for graph validation, projection, authorization, final-completion cases, circuit increment/reset/pause/resume (commit `fcc6e2c`, integrated in `add6f85`)

## 4. Agent trigger pipeline with offline backup routing
- [x] 4.1 Canonical `workflow_status_entered` activity payload (statuses, transition, binding snapshot, instructions, outgoing transitions, provenance, recipient role, budget state, `entryEventKey`)
- [x] 4.2 Lockstep taxonomy: `notification-listener` → notification action → `notification-turn` trigger `workflow_status` → `TURN_TRIGGERS` → `cli/event-router.mjs` → `cli/prompts.mjs` (+ plugin/OpenClaw parity)
- [x] 4.3 `1 + 4` routing: hard-pinned/offline primary notify-only, never silently rerouted; distinct configured backup woken when the primary is offline or ineligible, per its own binding/liveness; both-unavailable stalled visibility
- [x] 4.4 Daemon prompt contract: trigger-only semantics, no assignee change, column instructions, allowed outgoing transitions, budget/paused state, comment-when-blocked
- [x] 4.5 Lockstep tests: activity → notification → turn → prompt parity, primary/backup/offline routing, duplicate delivery, paused suppression (commit `25b09e7`, Chorus task `a142c68b-ff0c-42b1-8917-4ff52bd1b951`)

## 5. Dynamic Kanban and project workflow settings UI
- [x] 5.1 Board columns generated from effective workflow statuses; workflow status UUID droppable IDs; grouping by `workflowStatusUuid`; migrated-default visual equivalence
- [x] 5.2 Drag/drop routed through the workflow transition API/engine with stale-source protection; localized invalid-drop errors; dependency/acceptance blocked dialogs preserved
- [x] 5.3 Project settings Workflow tab (`project-workflow-tab.tsx`): status add/rename/reorder/archive/delete, directed-edge + automation policy editor, inherit/override/reset with provenance
- [x] 5.4 Primary/backup agent binding editor with instructions
- [x] 5.5 Task detail observability: workflow vs core lifecycle status, binding/offline/backup state, automation-paused state + recovery affordance, transition history
- [x] 5.6 i18n (`workflowBoard.*`, `projectSettings.workflow.*`) en+zh, shadcn/ui, light/dark verification, `docs/design.pen` update
- [x] 5.7 Focused frontend tests (commit `ab33043`, merged in `a34ee8c`; Chorus task `c2d32251-de4e-4c24-9e6c-7742b9c6a46f`)

## 6. Scoped workflow MCP tools
- [x] 6.1 `chorus_get_task_workflow` (public registration, `task:read` gate, viewer project access) — effective workflow, task state, outgoing transitions, caller-specific authority
- [x] 6.2 `chorus_workflow_transition_task` (`task:write` gate) — executes through the shared engine with assignee-agent vs workflow-agent runtime authorization
- [x] 6.3 Permission map + collection contract updates; configuration deliberately absent from MCP (human UI/REST-only in v1)
- [x] 6.4 MCP tool tests (commit `2d70070`)

## 7. Documentation and skill updates
- [x] 7.1 Retroactive OpenSpec artifacts (this change directory) traceable to the approved Chorus proposal
- [x] 7.2 `docs/MCP_TOOLS.md` final verification pass for both workflow tools, including example payloads and stale-source failure shape
- [x] 7.3 Skill documentation across all host surfaces (standalone, Claude plugin, Codex/TRAE, OpenClaw, Kiro, Pi, dsh, Hermes): workflow-status wake workflow, transition tool usage, trigger-only assignment semantics, offline/backup behavior, loop-guard recovery, full-automation boundaries
- [x] 7.4 Architecture, `docs/design.pen`, and migration/rollout/troubleshooting documentation for dynamic Kanban, workflow settings, template administration, agent binding, automation-paused states, and task-detail changes

## 8. End-to-end verification and hardening
- [ ] 8.1 Full-stack E2E: configure custom column + edges + bindings → drag task into agent-bound column → primary wake → agent transitions onward → next column agent triggered
- [ ] 8.2 E2E offline/backup: pinned offline primary produces notify-only record + backup wake; both-offline stalled visibility
- [ ] 8.3 E2E full-auto final completion with dev-passed+evidence criteria succeeds with audit; missing/failed evidence stops visibly; manual_gates human verification unchanged
- [ ] 8.4 E2E cyclic workflow reaches automation budget and enters visible paused state; editor resume recovers
- [ ] 8.5 Regression: existing projects/tasks unchanged under default migrated workflow; legacy `in_progress`/`to_verify` agents unaffected; light/dark + both-locale sweep
