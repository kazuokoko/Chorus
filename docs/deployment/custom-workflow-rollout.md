# Custom Jira-like workflow rollout and migration

This note covers deploying the additive custom task-workflow feature: database migration, deterministic seed and backfill behavior, Prisma Client generation, template revision/override/reset semantics, rollback constraints, and operational troubleshooting. For design details see [ARCHITECTURE.md §7.6](../ARCHITECTURE.md#76-custom-jira-like-task-workflows-and-agent-automation); for the agent-facing MCP surface see [MCP_TOOLS.md](../MCP_TOOLS.md) (`chorus_get_task_workflow`, `chorus_workflow_transition_task`).

## 1. What ships

The migration is `prisma/migrations/20261221090000_workflow_foundation/migration.sql`. It is fully additive and preserves all existing task data and lifecycle semantics (`Task.status` is never modified):

| Object | Change |
| --- | --- |
| `WorkflowTemplate` | New table: company-scoped named workflow templates with `isDefault` flag and monotonically increasing `revision` |
| `WorkflowStatus` | New table: statuses scoped by `(scopeType, scopeUuid)` (`template` or `project` scope), with immutable `key`, `lifecycleCategory`, `enterCoreStatus`, `isInitial`/`isTerminal`, `archivedAt` |
| `WorkflowTransition` | New table: directed edges `(fromStatusUuid → toStatusUuid)` per scope with `automationPolicy` |
| `ProjectWorkflowConfig` | New table: one row per project (`mode`, `templateUuid`, `templateRevisionAtOverride`, `automationMode`, `automationMaxConsecutive`) |
| `WorkflowStatusAgentBinding` | New table: per `(projectUuid, statusUuid)` primary/backup agent or agent-instance bindings plus `instructions` |
| `WorkflowAutomationCircuit` | New table: exactly one row per task (`consecutiveAutomatedCount`, `pausedAt`, `lastEntryEventKey`) |
| `Task` | Adds `workflowStatusUuid TEXT` (nullable, weak scalar pointer) plus `Task_workflowStatusUuid_idx` |

Key indexes created by the migration:

- `WorkflowTemplate_companyUuid_isDefault_key` — partial unique index on `(companyUuid) WHERE "isDefault" = true` (at most one default template per company).
- `WorkflowStatus_scopeType_scopeUuid_key_key` — unique `(scopeType, scopeUuid, key)`.
- `WorkflowTransition_scopeType_scopeUuid_fromStatusUuid_toSta…` — unique `(scopeType, scopeUuid, fromStatusUuid, toStatusUuid)` (no duplicate edges).
- `ProjectWorkflowConfig_projectUuid_key`, `WorkflowAutomationCircuit_taskUuid_key`, `WorkflowStatusAgentBinding_projectUuid_statusUuid_key` — unique singletons per project/task/binding.
- Plus `uuid` unique indexes and `companyUuid`/scope lookup indexes on every table.

The project uses Prisma `relationMode = "prisma"` (application-level relations), so the new tables intentionally carry no database foreign keys; the partial unique default-template index is expressible here because it is raw SQL in the migration.

### Deterministic seed UUIDs

Seed rows written by the migration use deterministic md5-derived UUIDs (formatted as UUID strings), so re-applied seeds are idempotent and rows are traceable:

- template: `md5('workflow-template:' || companyUuid)`
- status: `md5('workflow-status:' || companyUuid || ':' || key)`
- transition: `md5('workflow-transition:' || companyUuid || ':' || key)`
- project config: `md5('workflow-config:' || projectUuid)`

Note this applies **only to migration-seeded rows**. Companies and projects created after the migration are materialized lazily at runtime by `ensureCompanyDefaultTemplate`/`ensureProjectWorkflowConfig` with regular random UUIDs — do not expect deterministic UUIDs for them.

## 2. Seed and backfill behavior

The migration performs all of the following in one pass, each step idempotent-guarded (`WHERE NOT EXISTS` / deterministic UUIDs):

1. **Default template per company**: one `Default Workflow` template (`isDefault=true`, `revision=1`) for every existing company that does not already have one. Description: "System-seeded default workflow matching the original four-column board."
2. **Four statuses per template** (`isSystemSeeded=true`): `todo` (initial, grey `#6B7280`), `in_progress` (blue `#2563EB`), `to_verify` (amber `#D97706`, lifecycleCategory `verification`), `done` (terminal, green `#16A34A`). All have `enterCoreStatus = NULL` — the core status is derived from the lifecycle category at transition time; `todo` in particular preserves the `open`/`assigned` distinction according to assignment state. There is intentionally **no separate Closed column**: closed tasks group in Done.
3. **Four transitions per template** matching the original drag/drop behavior: `start` (todo→in_progress), `submit` (in_progress→to_verify), `verify` (to_verify→done), `reopen` (to_verify→in_progress), all `automationPolicy='inherit'`.
4. **Inherit-mode config per project**: every existing project gets `mode='inherit'`, `automationMode='manual_gates'`, `automationMaxConsecutive=8`, pointing at its company template.
5. **Task backfill**: every existing task's `workflowStatusUuid` is set from its current core status —
   `open`/`assigned` → `todo`, `in_progress` → `in_progress`, `to_verify` → `to_verify`, `done`/`closed` → `done` (the `ELSE` branch, so any other legacy value also lands on `done`). `Task.status` is never modified.

New companies/projects/tasks created after deploy are covered lazily: the template/config are materialized on first access, and null or dangling task pointers are repaired onto the category-appropriate status inside the transition engine or read paths (never persisted by reads).

## 3. Required migration and client generation steps

Run migrations and regenerate the Prisma Client whenever this server build is deployed.

**Docker / self-host container**: the image build runs `prisma generate` and `docker-entrypoint.sh` runs `prisma migrate deploy` on startup before launching the app. Restart the container/app after upgrade.

**Local/dev or manual server deployment**:

```sh
# Apply the additive migration (set DATABASE_URL to the target database first)
pnpm db:migrate
# or: pnpm exec prisma migrate deploy

# Regenerate the Prisma Client from the updated schema
pnpm db:generate
```

`pnpm db:generate` is **required** before starting the server or any script that imports `@/lib/prisma`; otherwise the generated client lacks the six new workflow models and the `Task.workflowStatusUuid` field. **Restart the dev server and any long-running Node processes/daemons after generating** — running processes keep the previously generated Prisma Client in memory.

Suggested upgrade order:

1. Back up the database.
2. Apply the migration (`pnpm db:migrate`; Docker handles this automatically on startup).
3. Run `pnpm db:generate` and restart the server/dev process.
4. Deploy the server build and verify (see §7). Legacy four-column behavior is unchanged; no per-project enablement step is needed.
5. Upgrade CLI daemons/agents before relying on workflow automation wakes (`workflow_status_entered` trigger, workflow-aware prompts). Older daemons do not know this trigger; human board usage is unaffected.

## 4. Template revision, project override, and reset semantics

Operational rules to understand before changing workflows in production:

- **Template revision propagation**: every successful `PUT /api/settings/workflow-template` save is one atomic transaction and increments `WorkflowTemplate.revision` by exactly one. Inherit-mode projects read the live template rows directly, so template edits propagate to them automatically with no per-project write. There is no asynchronous propagation job and nothing to drain.
- **Copy-on-first-override**: the first project-local workflow edit copies the template's active statuses/transitions into project scope (immutable keys preserved), remaps bindings and task pointers onto the copies, and records `templateRevisionAtOverride`. From then on the project is fully isolated: template edits, status deletions, and cross-project migrations explicitly exclude override-mode projects and never mutate their rows.
- **Template status delete/archive**: blocked with 409 `STATUS_IN_USE` (with structured `usageCount`/`projectCount`) while tasks in inheriting projects use the status, unless a migration target is supplied. The target must be lifecycle-compatible — same `lifecycleCategory` and same `enterCoreStatus` — because migration moves only the workflow pointer, never `Task.status`. Migration is applied across all affected inheriting projects in the same transaction with audited before/after activity rows. Unused removals still clean up dangling bindings in inheriting projects.
- **Project reset**: `POST /api/projects/:uuid/workflow/reset` requires `confirm=true` and a `migrationMap` covering every in-use project-scoped status, targeted at an active template status **in the same lifecycle category** (closed columns may use a done column when the template has no closed one). `GET` on the same path previews task counts, allowed targets and blockers; the UI disables the reset while any blocker remains. The reset transaction remaps tasks, then irreversibly deletes all project-scoped statuses/transitions/bindings and returns the project to `mode='inherit'`. There is no undo — the custom graph must be rebuilt manually if needed again.

## 5. Rollback constraints

Treat this migration as forward-only in production once the feature is adopted:

- **Application rollback before any workflow customization** is low risk: the schema is additive, the seeded default workflow exactly mirrors the legacy four-column board, and legacy REST/MCP status flows reverse-project into it automatically. Older server code simply ignores the new tables/column. Keep the generated Prisma Client matched to the deployed build (regenerate + restart).
- **After adoption** (custom statuses, project overrides, agent bindings, automated transitions), rolling back to a pre-workflow server build strands business state: old code cannot read `workflowStatusUuid`, cannot enforce directed transitions, and reverse projection no longer runs — the board plane and core plane will silently diverge for anything edited under the new system. Finish or manually reconcile in-flight automated work first.
- **Do not drop the new tables or `Task.workflowStatusUuid` via a manual down migration while data exists.** Workflow transition history is embedded in the append-only `Activity` stream (`workflow_transitioned`, `workflow_status_entered`, `workflow_transition_rejected`, `workflow_automation_paused`/`_resumed`, `workflow_final_completion_auto`, `workflow_compatibility_projection`) and references status/transition UUIDs that become meaningless if the tables are dropped. If a schema rollback is unavoidable, export the workflow tables and relevant activities first and restore from the pre-migration backup only with explicit data-retention approval.
- **Never run `prisma migrate reset` or `prisma db push` against production** for this change: reset destroys data, and `db push` does not reproduce the raw-SQL partial unique index `WorkflowTemplate_companyUuid_isDefault_key`, opening the door to duplicate default templates.
- Leaving the additive schema in place is harmless to older code paths and required for audit/traceability — prefer code rollback with schema retained.

## 6. Operational troubleshooting

| Symptom | Explanation / action |
| --- | --- |
| Task has null or dangling `workflowStatusUuid` | Expected after legacy edits or template changes; it is lazily repaired. The transition engine re-resolves it inside the transaction (category fallback chain; `closed` falls back `closed → done → todo`) and persists the repair. Reads (`GET` workflow endpoints, `chorus_get_task_workflow`) resolve it only for the response (`workflowStatusResolvedLazily`) without writing. If the effective workflow has no status for the task's category at all, transitions reject with `workflow_status_unresolvable` — repair the workflow graph first. |
| Missing template or project config | Both are lazily and idempotently materialized (`ensureCompanyDefaultTemplate` / `ensureProjectWorkflowConfig`) on first read or write; a missing row is self-healing, not an error. If `template_not_found` surfaces on reset/override, the config references a deleted template — check `ProjectWorkflowConfig.templateUuid` and re-point or reset the project. |
| Automation loop paused (`automation_paused` rejections) | The per-task circuit pauses when `consecutiveAutomatedCount` reaches the project budget (default 8, clamped 1-20, never disable-able). This is the intended runaway-loop protection. A manual human move resets the counter, or a project editor explicitly resumes via `POST /api/tasks/:uuid/workflow-automation/resume`. Agents cannot self-resume. Investigate the ping-ponging transitions before resuming. |
| Bound agent not woken on status entry | Check, in order: (1) automation paused for the task suppresses delivery entirely; (2) the binding exists, is `enabled`, and belongs to the **entered** status (bindings are trigger-only on entry); (3) the acting agent is never woken for its own move; (4) the recipient must pass project access filtering; (5) an instance-pinned target is a hard pin — offline means notify-only, never re-routed to another host; (6) the backup is only additionally notified when the primary is offline (or alone when no eligible primary exists) — a silent backup while the primary is online is by design. Duplicate `entryEventKey` deliveries are deduped. |
| `stale_source` conflicts | The caller passed `expectedWorkflowStatusUuid` that no longer matches (another actor moved the task first, or a legacy core-status edit reverse-projected the pointer). Re-read the task workflow (`chorus_get_task_workflow` / `GET /api/projects/:uuid/workflow` + task detail) and retry with the current status UUID. This is optimistic-concurrency protection, not data corruption. |
| Automated final completion rejected (`acceptance_criteria_not_ready`) | In `full_auto`, an automated transition into a terminal/done/closed target requires **every required acceptance criterion dev-passed with non-empty evidence**. Have the agent record evidence through the normal acceptance-criteria flow and retry. In `manual_gates`/`agent_handoff`, final transitions are always human-gated (`final_completion_human_gate`) regardless of evidence. |
| Template status deletion/archive blocked | 409 `STATUS_IN_USE` with `usageCount`/`projectCount` means tasks in inheriting projects still use the status. Supply a migration target that is lifecycle-compatible (same `lifecycleCategory` **and** same `enterCoreStatus`); incompatible targets are rejected with `incompatible_migration_target` because migration never touches `Task.status`. Override projects are excluded by design — if usage appears stuck, check whether override projects use their own copied status (they do not count and do not block). |
| Reset rejected | `confirm=true` is mandatory. `missing_status_migration` means a task uses a project status with no `migrationMap` entry; `invalid_migration_target` means the target is not an active template status in the same lifecycle category. Build the map from the effective workflow snapshot before calling reset. |
| Legacy four-column compatibility questions | Legacy REST/MCP status writes still work unchanged: they mutate `Task.status` through the shared service path and reverse-project into the workflow plane in the same transaction (category-initial status preferred, configured-path reachability preferred). When no directed path exists the pointer still moves and a `workflow_compatibility_projection` audit warning is written — this is a compatibility migration, not an edge bypass, and indicates the custom graph does not model the legacy transition. The seeded default board reproduces the original four columns exactly, so uncustomized workspaces observe no behavioral change. |

## 7. Verification checklist

- [ ] `pnpm db:migrate` (or container startup) applied `20261221090000_workflow_foundation` with no error; `prisma migrate status` clean.
- [ ] `pnpm db:generate` completed and server/worker processes restarted.
- [ ] Partial unique index `WorkflowTemplate_companyUuid_isDefault_key` present; exactly one default template per company; no duplicate `(scopeType, scopeUuid, key)` statuses.
- [ ] Every company has a default template with the four seeded statuses (`todo`/`in_progress`/`to_verify`/`done`) and four transitions (`start`/`submit`/`verify`/`reopen`); every project has an `inherit`-mode config.
- [ ] Existing tasks have `workflowStatusUuid` matching their core status mapping (`open`/`assigned`→todo … `done`/`closed`→done); `Task.status` values unchanged.
- [ ] Legacy regression: a plain REST/MCP status change (`in_progress`/`to_verify`/`done`) still works and the board column follows (reverse projection).
- [ ] Dynamic Kanban renders the effective workflow columns; project settings workflow tab and workspace template settings load for human editors/admins.
- [ ] Authorization spot-checks: agent `PUT /api/settings/workflow-template` is rejected even with admin-level permission bits; non-workspace-admin users are rejected; `POST /api/projects/:uuid/workflow/reset` without `confirm=true` returns 400.
- [ ] Automation smoke test in a non-production project: bind an agent to a status, move a task into it, confirm the `workflow_status_entered` wake is delivered to the primary (and backup only when primary is offline), and confirm the circuit pauses at the configured budget and resumes only via the explicit editor resume.
