# Verify — Custom Project Document Types (2026-12-18)

Evidence for task `caf50672-d239-4889-a7f4-f81a8e3a8dab` — end-to-end verification
for project-scoped custom document types.

> **Superseded scope note (2026-12-19):** this file is historical evidence for
> the original project-scoped implementation. Custom document types are now
> workspace-wide, managed from global Settings and shared by every project;
> cross-project isolation assertions below describe the pre-global behavior.

## 1. Integration branch / worktree

| Item | Value |
|---|---|
| Worktree | `/home/ma/Shared/chorus-self/dev/chorus-wt-verify-doc-types` |
| Branch | `task-caf50672-doc-types-verify` |
| Base | `3a91eeb5` (`task-78a417de-doc-types`, registry + service + REST) |
| Integrated MCP/document validation | `661169ca` (`task-7d4214d1-doc-types-mcp`) |
| Integrated UI/catalog | `153b3446` (`task-0f4feb95-doc-types-ui`) |
| Integration merge commit | `06ffc127e586cc5e45557af329bc3114ba09365b` |
| E2E verification test commit | `60aeb4a00bafd9f3f5c44c99bfcee961f99bc8ca` |

The merges were clean (no conflicts). Nothing was merged into `main`, pushed, or
shipped.

## 2. Summary

| Check | Result |
|---|---|
| New combined E2E database test | 1 file / 4 tests passed (`document-types.e2e.database.test.ts`) |
| Targeted custom-type feature suites | 9 files / 257 tests passed |
| Full suite with `--maxWorkers=4` | 597 files passed, 11 skipped; 13,273 tests passed, 246 skipped |
| `tsc --noEmit` | 0 errors |
| `eslint .` | 0 errors (181 existing warnings) |
| `next build` | Passed (both document-types API routes compiled) |

> Initial full-suite run at default parallelism hit 10 unrelated test
> timeouts/flakes across 7 files (CLI/SSE and unrelated UI/database tests).
> All 7 files passed when re-run individually (185/185 tests), and the full
> suite passed cleanly with `--maxWorkers=4`.

## 3. End-to-end coverage added

`src/services/__tests__/document-types.e2e.database.test.ts` drives the real
REST route handlers, UI client helpers (`src/lib/document-types-client.ts`),
MCP tool handlers (with the real `enablePresence` access gate), and services
against an isolated PGlite PostgreSQL database with all migrations applied.
Only auth extraction, event-bus transport, and logger output are mocked.

| Acceptance criterion | E2E assertions |
|---|---|
| Create via UI/API/MCP, use on document + proposal draft, filter/display, disable, safe delete + shared 409 contract | UI client creates (`Integration_Req` → `integration_req`), REST/MCP list metadata, REST + MCP create documents with custom type, REST + MCP filter, MCP update document, MCP add proposal draft, UI catalog/choice helpers render metadata/exclude `report`, UI client disables, effective vs management catalogs (REST + MCP), delete used type returns 409 `usageCount:2` + disable hint through REST, UI client parser, and MCP error text; unused types delete via REST, MCP, and UI client. |
| Regression: built-ins, report restrictions, normalized `tech_design`/`spec`, existing documents | Built-in order fixed and locked (PATCH/DELETE 404, MCP not-found); reserved keys (`prd`, `report`, `tech_design`) rejected 400 REST / MCP error; normal `report` writes rejected REST/MCP while `createSystemReportDocument` and MCP filter accept it; legacy unknown-type documents remain readable/editable; W1 warning remains built-in-`tech_design` only (custom draft triggers W1, `tech_design` clears it). Existing `document-workflow.integration-checkpoint.test.ts` re-run passed (9/9), covering document-first normalized `tech_design`/`spec` flows. |
| Lifecycle: non-type updates on disabled/deleted types, reject type changes, approval revalidation | REST/MCP title edits succeed while custom type is disabled; explicit unchanged custom type update succeeds; changing a PRD document to disabled/deleted type returns 400/`isError` with actionable text. Draft title edit succeeds after disable; draft type change to deleted type rejected; REST approval and MCP admin approval both block pending proposals with `E-DOC-DRAFT-TYPE`-based actionable error naming both disabled and deleted draft types, proposal stays `pending`, no documents materialized; legacy document of a deleted type remains editable by title. |
| Security: cross-project/cross-company denied REST + MCP, viewer mutation 403 | Same-company project B routes cannot read/update/delete project A's type (404 REST, MCP not-found). Foreign-company user gets 404 on list/create/update; MCP project lookup returns "Project not found". Viewer GET type catalog 200, but type create/update/delete and document create/update return 403; viewer-owner MCP agent with `document:write` is blocked by central project access gate ("Insufficient project access"); read-only agent never gets management tools registered. |
| Relevant suites | New E2E test, targeted feature suites, full suite, typecheck, lint, and production build all pass (commands below). |

## 4. UI verification

- Existing component suites passed in the integrated branch:
  `document-types-tab.test.tsx` (create/edit/reorder/disable/delete and 409
  conflict dialog), `doc-types-display.test.tsx` (dialog choices/purpose and
  display), `proposal-custom-types.test.tsx` (custom/disabled draft display),
  `document-panel-custom-types.test.tsx`, `node-status-custom.test.ts`,
  `document-types-data.test.ts`, `lib/__tests__/document-types.test.ts`.
- The new E2E test additionally exercises the UI client actions
  (`createProjectDocumentType`, `fetchProjectDocumentTypes`,
  `updateProjectDocumentType`, `deleteProjectDocumentType`) against the real
  REST handlers, including parsing the 409 `usageCount` + `hint`, and validates
  the shared UI catalog/presentation/filter helpers.

## 5. Commands to reproduce

```bash
cd /home/ma/Shared/chorus-self/dev/chorus-wt-verify-doc-types
prisma generate
vitest run src/services/__tests__/document-types.e2e.database.test.ts
vitest run src/services/__tests__/document-type.service.test.ts \
  src/app/api/projects/\[uuid\]/document-types/__tests__/route.test.ts \
  src/mcp/__tests__/document-type-tools.test.ts \
  src/services/__tests__/document.service.custom-types.test.ts \
  src/services/__tests__/proposal.service.test.ts \
  src/lib/__tests__/document-types.test.ts \
  'src/app/(dashboard)/projects/[uuid]/dashboard/__tests__/document-types-tab.test.tsx' \
  'src/app/(dashboard)/projects/[uuid]/documents/__tests__/doc-types-display.test.tsx' \
  'src/app/(dashboard)/projects/[uuid]/proposals/[proposalUuid]/__tests__/proposal-custom-types.test.tsx'
vitest run --maxWorkers=4
tsc --noEmit
eslint .
next build
```

## 6. Notes

- No product-code defects were found in the integrated branch.
- Deployment/live-DB smoke was not performed (task scope: local branch
  integration and test verification; no push/deploy allowed).
