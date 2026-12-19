# Document-first workflow rollout and migration

This note covers deploying the additive document-first workflow: database migration and backfill behavior, Prisma Client generation, permission-based rollout (`document_first` always-on), agent/CLI ordering, and rollback constraints. For design details see [ARCHITECTURE.md §7.5](../ARCHITECTURE.md#75-document-first-workflow-document--survey--proposal--tasks) and [PRD_Chorus.md §F5.1](../PRD_Chorus.md#f51-document-first-workflow-document--survey--proposal--tasks); for MCP surface changes see [MCP_TOOLS.md](../MCP_TOOLS.md).

> **Release/migration note — `document_first` always-on (decision D2):** this release removes the `documentFirstEnabled` project gate. Document-first becomes available to every project according to existing permissions (`document:write`, project/document editor access, and a capable orchestrator agent holding the required capabilities + project editor access), including projects that previously had `documentFirstEnabled=false` on purpose. That exposure is an accepted risk per decision D2; the legacy `documentFirstEnabled`/`defaultWorkflowType` fields are accepted-and-ignored on REST/MCP input and kept only as deprecated columns. Project Settings/Create Project no longer expose workflow configuration, and in-flight runs are unaffected.

## 1. What ships

The original migration is `prisma/migrations/20261216010000_document_first_workflow/migration.sql`; the multi-document bundle addition is `prisma/migrations/20261218000000_document_workflow_input_document_uuids/migration.sql`. Both are additive and preserve all existing idea-first data and semantics:

| Object | Change |
| --- | --- |
| `Document` | Adds `sourceType TEXT NOT NULL DEFAULT 'internal'` and `sourceMetadata JSONB` |
| `Proposal` | Adds `workflowType TEXT NOT NULL DEFAULT 'idea_first'` and `documentWorkflowRunUuid TEXT` (+ index) |
| `Project` | Adds `defaultWorkflowType TEXT NOT NULL DEFAULT 'idea_first'` and `documentFirstEnabled BOOLEAN NOT NULL DEFAULT false` (both now deprecated and no longer read as gate/default) |
| `ElaborationRound` | Adds `targetType TEXT NOT NULL DEFAULT 'idea'` and `targetUuid TEXT`, backfills `targetUuid = ideaUuid`, makes `ideaUuid` nullable, makes `targetUuid` `NOT NULL` (+ index on `(targetType, targetUuid)`) |
| `DocumentVersion` | New append-only snapshot table (weak `documentUuid` scalar reference; no foreign key) |
| `DocumentWorkflowRun` | New run/state/audit table (weak `documentUuid`/`proposalUuid` scalar references; no foreign keys); adds `inputDocumentUuids TEXT[] NOT NULL DEFAULT '[]'` for optional multi-document bundles (empty for legacy runs) |
| Partial unique index | Raw-SQL `document_workflow_run_one_active` on `DocumentWorkflowRun ("projectUuid", "documentUuid") WHERE "status" IN ('surveying', 'clarifying', 'survey_review', 'planning', 'proposal_review', 'implementing', 'verifying')` |

The project uses Prisma `relationMode = "prisma"` (application-level relations, no database FKs), so the two new tables intentionally carry no DB foreign keys. `DocumentVersion` has no cascade relationship to `Document`: deleting a Document must not delete its audit snapshots.

## 2. Backfill behavior

- **`ElaborationRound` (performed in the migration)**: every existing row gets `targetType = 'idea'` (column default) and `targetUuid = ideaUuid` via `UPDATE ... WHERE targetUuid IS NULL`, preserving the legacy `ideaUuid` mirror. `targetUuid` is then tightened to `NOT NULL`, and `ideaUuid` becomes nullable so document-workflow rounds can have `ideaUuid = NULL`. New rows must always supply `targetType` and `targetUuid`.
- **`Project`**: existing projects keep `documentFirstEnabled = false` and `defaultWorkflowType = 'idea_first'` as schema defaults for backward compatibility only; both columns are deprecated and no longer read as a gate/default. Document-first is available to every project by permission; no backfill or per-project enablement is required.
- **`Proposal`**: existing proposals default to `workflowType = 'idea_first'` with `documentWorkflowRunUuid = NULL`; their behavior is unchanged.
- **`Document`**: existing documents default to `sourceType = 'internal'` with `sourceMetadata = NULL`.
- **`DocumentVersion`**: the shipped migration does **not** backfill snapshot rows for existing documents (no full history reconstruction). Existing documents acquire a snapshot on the next `create`/`update`/`import` service call, or at document-workflow boundaries (`survey_input` at run start, `normalized_output` at survey submit, `proposal_materialized` for newly materialized additional documents). The schema reserves `snapshotReason = 'backfill_current'` if an operator later chooses to add a baseline snapshot via a separate, explicitly reviewed data script; no such script is shipped here.
- **`DocumentWorkflowRun`**: no rows are backfilled; existing work is idea-first only.

The migration is idempotent at the data-backfill level (`WHERE "targetUuid" IS NULL`), but as with any Prisma migration it should be applied once through the normal migration history. Do not run it twice manually.

### Partial unique active-run index

Prisma schema cannot express a partial index, so `document_workflow_run_one_active` exists only in the raw SQL of the migration. It guarantees at most one non-terminal (`surveying`, `clarifying`, `survey_review`, `planning`, `proposal_review`, `implementing`, `verifying`) run per `(projectUuid, documentUuid)`; terminal runs (`done`, `cancelled`) are excluded so a finished/cancelled run never blocks a new run. Service transactions also lock the Document row before checking/inserting, giving two layers of protection.

Operations notes:

- Apply schema changes with `prisma migrate deploy` (or `pnpm db:migrate`), not `prisma db push`, because `db push` cannot reproduce this partial index.
- After deploy, verify the index exists in PostgreSQL (`\d "DocumentWorkflowRun"` or query `pg_indexes` for `document_workflow_run_one_active`). `relationMode = "prisma"` only removes DB foreign keys; it does not disable this index.
- If an index creation fails because an environment already contains duplicate active runs for a document, resolve the duplicates (cancel or complete the extra runs under the new code/rollback procedure) before re-applying the migration.

## 3. Required migration and client generation steps

Run migrations and regenerate the Prisma Client whenever this server build is deployed.

**Docker / self-host container**: the image build runs `prisma generate` (see `package.json` `build`) and `docker-entrypoint.sh` runs `prisma migrate deploy` on startup before launching the app. Restart the container/app after upgrade.

**Local/dev or manual server deployment**:

```sh
# Apply the additive migration (set DATABASE_URL to the target database first)
pnpm db:migrate
# or: pnpm exec prisma migrate deploy

# Regenerate the Prisma Client from the updated schema
pnpm db:generate
# or (when no database is reachable for generate): DATABASE_URL='postgresql://x@localhost/x?sslmode=disable' pnpm exec prisma generate
```

`npx prisma generate` / `pnpm db:generate` is **required** before starting the new dev server or any script that imports `@/lib/prisma`; otherwise the generated client lacks the `DocumentVersion` and `DocumentWorkflowRun` models as well as the new `Document`/`Proposal`/`Project`/`ElaborationRound` fields. **Restart the dev server (and any long-running Node processes/daemons) after generating** — Next.js dev servers and worker processes keep the previously generated Prisma Client in memory. If you run a separate worker/daemon process, restart it too.

Suggested upgrade order:

1. Back up the database.
2. Apply the migration (`pnpm db:migrate`; Docker handles this automatically on startup).
3. Run `pnpm db:generate` and restart the server/dev process.
4. Deploy the server build. Verify `prisma migrate status` reports both migrations applied and the partial index exists. Document-first is now available to every project according to existing permissions; idea-first behavior is unchanged.
5. Upgrade CLI daemons/agents before using document-first (see §4). No per-project enablement step is needed.
6. Smoke-test externally and internally if desired:

```sh
# Run the document-first integration checkpoint (requires a local DB or PGlite test setup as in the repo)
npx vitest run src/services/__tests__/document-workflow.integration-checkpoint.test.ts --maxWorkers=1
```

## 4. Always-on permission-based rollout and agent/CLI ordering

### Start A Feature entrypoint and deprecated project fields

Document-first is available to every project according to existing permissions (decision D2, accepted risk):

- **No project gate**: start authorization is permission-based only — caller needs `document:write`, project/document `editor` access, and a capable orchestrator assignee. There is no `Document-first workflow is disabled for this project` rejection path for new runs, including projects that previously had `documentFirstEnabled=false` intentionally.
- **UI**: Project Settings and Create Project no longer have a workflow section; ProjectGroup has no workflow config. The Project Overview CTA opens the unified **Start A Feature** dialog with two always-enabled branches:
  - **Feature-first** (`idea_first`): keeps the existing Form + Conversation tabs (Conversation only when a daemon is online; derive-child remains form-only).
  - **Document-first** (`document_first`): form-only; feature title + short description plus an optional multi-document bundle (paste Markdown/text, upload `.md`/`.txt`, pick existing project documents; active-run documents are marked/locked). Submit validates everything first (no-orphan guard + per-document active-run guard), creates/imports the seed and bundle documents, starts the run, closes the dialog, and shows a toast with **View document** / **View run** links. On success the Project Overview **Document Workflow Runs** section lists the active run with a status badge and link.
- **Preselect**: the last workflow branch chosen is remembered per browser in `localStorage` under `chorus:lastWorkflowChoice:{companyUuid}:{userUuid}` (default Feature-first), across projects. This is UI-only and not an API/DB default.
- **Deprecated columns**: `Project.documentFirstEnabled` and `Project.defaultWorkflowType` remain in Prisma for backward compatibility but are not read or written as effective config. REST/MCP payloads (`POST/PATCH /api/projects`, `chorus_admin_create_project`, `chorus_pm_start_document_workflow`, etc.) accept and ignore both fields without validation errors; storing them does not gate or preselect anything. Run in-flight is unaffected.
- **Multi-doc contract**: `StartDocumentWorkflowRunParams` / `chorus_pm_start_document_workflow` accept optional additive `inputDocumentUuids[]`; each attached document is scope-checked (same project) and active-run-guarded before the run is created (no partial start), persisted on `DocumentWorkflowRun.inputDocumentUuids`.
- **`Proposal.workflowType`** is a snapshot at creation time and does not change later.

### Agent-only run assignee decision (v1)

A document-first run assignee is always an agent-backed orchestrator: `assigneeType` is `agent` or `agent_instance` (an instance resolves to its owning agent). Human assignees are **not supported in v1**:

- Service rejects `assigneeType = "user"` / missing assignee (`400 Document workflow runs require an agent assignee; assigneeType=user is not supported`).
- REST start route validates `surveyScope` and `assigneeType` (`422` validation error; does not accept `user`).
- MCP `chorus_pm_start_document_workflow` schema exposes only `agent` | `agent_instance`; when `assigneeUuid` is omitted for `agent`, it defaults to the calling agent. `assigneeUuid` is required for `agent_instance`.

Rationale: survey/repo attestation and implementation orchestration are agent-owned in v1; humans still answer conflict elaboration, approve/request-changes survey, approve/reject/revoke/close proposals, cancel runs, and may edit documents outside the workflow.

The resolved owning agent must hold the minimum orchestrator capabilities `document:read`, `document:write`, `proposal:read`, `proposal:write`, `task:read`, `task:write`, `project:read` and project `editor` access. Calling agent needs `document:write` and project/document editor access for start.

### Cwd / offline policy

- `surveyScope = "document_and_code"`: start requires an online (`availability=ready`) execution target with resolved non-null `host` and `cwd` — either an explicit registered `agent_instance` or a project-fixed cwd target resolved through the existing `resolveProjectAgentCwdTarget`. `unconfigured` online-first is insufficient. Resolved `cwdSource`/`cwdHost`/`runtimeCwd` are persisted on the run; `repoScanConfig.cwdHint` is only a hint and never overrides the target. Offline/unresolved targets are rejected with a clear error and the user can pick another instance/cwd or use `document_only`.
- `surveyScope = "document_only"`: run can be created while the assignee is offline according to the existing offline policy (UI shows waiting/offline; wake is queued/backfillable on reconnect and UI shows the no-code-scan attestation requirement). No code scan is performed or claimed.

### CLI daemon / agent upgrade ordering

Upgrade the server first, then CLI daemons/agents, **before using document-first** (document-first is available immediately by permission after deploy):

- New wake routing uses the canonical `document_workflow` trigger and `document:<documentUuid>` session anchor, with action-specific prompts for the eight agent-actionable `document_workflow_*` actions. The updated CLI (`cli/event-router.mjs`, `cli/prompts.mjs`, `cli/session-anchor.mjs`) recognizes these.
- An older daemon ignores the server-delivered `sessionId` field and falls back to legacy Feature/entity routing, and does not know the `document_workflow` trigger/action prompts; wake delivery/interpretation may be degraded for document-first runs. Agents on old CLI builds should stay on idea-first until upgraded.
- The agent-facing operating instructions are shipped in the core `chorus` skill on every host surface (`public/skill/`, `public/chorus-plugin/skills/`, Codex/OpenClaw/Kiro/Pi/dsh/Hermes ports); refresh installed skills so agents read the document-first section (snapshot binding, tool split, no input-document duplication, post-approval orchestration).
- Server-side compatibility: generic `proposal_approved` / `proposal_rejected` agent wakes are suppressed for linked document-first proposals in favor of document-workflow-specific actions; idea-first proposal wakes are unchanged.
- Existing CLI daemons that were already deployed with session-anchor support retain their behavior for idea-first; reinstall/update CLI clients to get document-workflow support.

## 5. Rollback constraints

Treat this migration as forward-only in production:

- **Application rollback before using document-first** is low risk: the schema change is additive, so pre-document-first server code ignores the new columns/tables and idea-first continues to work. Even so, keep the generated Prisma Client matched to the deployed schema/code (regenerate and restart after changing the build).
- **Before rolling back to a pre-document-first server build**: stop creating new document-first runs (the new build cannot re-close the gate — `documentFirstEnabled` is accepted-and-ignored and always-on by permission), and finish or cancel active runs first. Do not leave active document-first runs expecting old code to advance them: old code cannot process `DocumentWorkflowRun` state, elaboration `targetType=document_workflow_run`, or document-workflow wake actions. After rollback, the older build's gate default (`documentFirstEnabled=false`) blocks new starts until it is re-enabled by an operator.
- **Do not drop the new tables, columns, or partial index via a manual down migration while data exists.** `DocumentWorkflowRun` is the state/audit root and `DocumentVersion` is the append-only audit/snapshot ledger (weak references intentionally survive Document deletion). Dropping `DocumentVersion`/`DocumentWorkflowRun` destroys approved-plan traceability and can break references held by `Proposal.documentWorkflowRunUuid`, `DocumentWorkflowRun.inputDocumentVersionUuid`/`normalizedDocumentVersionUuid`, and normalized input snapshots. If a schema rollback is unavoidable, archive/export `DocumentWorkflowRun` and `DocumentVersion` rows and restore from the pre-migration backup only after confirming the audit/snapshot retention requirement (or obtain explicit data-retention approval).
- **Never run `prisma migrate reset` or `prisma db push` against production** for this change: reset drops data; `db push` does not create the raw-SQL partial unique index `document_workflow_run_one_active`.
- **Rolling back CLI daemons independently**: older CLI behavior for idea-first remains supported; however, do not expect old daemons to consume `document_workflow` wakes or the `document:<documentUuid>` anchor. Keep a compatible server deployed until any in-flight document-workflow turns have drained/been cancelled, and do not rewrite terminal turn history.
- **Data retained for audit**: even after cancelling runs, keep the additive schema in place; leaving the columns/tables/index in the database is harmless to old code paths and required for audit/traceability.

## 6. Verification checklist

- [ ] `pnpm db:migrate` (or container startup) applied `20261216010000_document_first_workflow` and `20261218000000_document_workflow_input_document_uuids` with no error.
- [ ] `pnpm db:generate` completed and server/worker processes restarted.
- [ ] Partial unique index `document_workflow_run_one_active` present on `DocumentWorkflowRun`; `inputDocumentUuids` column present with default `{}`.
- [ ] Legacy elaboration rounds have `targetType='idea'` and `targetUuid=ideaUuid`; no `ElaborationRound` row has a null `targetUuid`.
- [ ] Deprecated project columns are no longer effective: a project with `documentFirstEnabled=false` can still start a document-first run when permissions allow; `documentFirstEnabled`/`defaultWorkflowType` in REST/MCP payloads are accepted and ignored; Project Settings/Create Project show no workflow section.
- [ ] Start A Feature dialog offers both branches always enabled, remembers the last choice per user in `localStorage`, and Document-first supports a multi-document bundle with toast links (View document / View run) and active runs on Project Overview.
- [ ] Feature-first regression suites still pass and document-first tests pass (`npx vitest run src/services/__tests__/document-workflow.integration-checkpoint.test.ts --maxWorkers=1`).
- [ ] CLI daemons upgraded before using document-first; run a smoke start/import in a test project and confirm the assignee agent receives `document_workflow_survey_requested` under the `document:<documentUuid>` session anchor.
