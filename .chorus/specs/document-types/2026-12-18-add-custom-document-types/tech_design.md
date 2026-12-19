---
title: "Tech Design: Custom Project Document Types"
spec: ../spec.md
proposalUuid: 37245fd3-08f8-4d07-87bb-359643030112
documentUuid:
---

> **Superseded scope note (2026-12-19):** this document records the original project-scoped design. The active specification in `../spec.md` supersedes it: custom types are workspace-wide, managed from global Settings, with legacy project-scoped API paths retained only as compatibility wrappers.

# Tech Design: Custom Project Document Types

## Approach
Add a project-scoped `ProjectDocumentType` registry rather than storing unstructured JSON on `Project`. The model stores a stable `key`, display `label`, `description`/purpose, optional `color`, `icon`, `sortOrder`, `enabled`, and audit fields, with indexes for `companyUuid + projectUuid` and project-scoped enabled/ordering reads. `Document.type`, `DocumentVersion.documentType`, and proposal draft `type` remain strings; validation resolves them against built-in constants plus the project's custom registry. This preserves existing rows and avoids a risky enum migration.

Introduce a `document-type.service` that owns key normalization/validation, built-in-vs-custom rules, effective type listing, dependency checks, and CRUD. REST routes under `/api/projects/[uuid]/document-types` allow `viewer` reads and `editor` mutations. Server actions and MCP tools call the same service so UI, REST, and agents share one contract. MCP list/management tools return the same metadata and errors as REST; document-write MCP tools validate through the service instead of hard-coded `z.enum` values.

### Canonical type contract
This is the single source for document-type keys:

- Normalize input by trimming and lowercasing before validation; the stored `key` is the normalized value.
- A custom key must match `^[a-z][a-z0-9_]{0,31}$` (1-32 chars: leading lowercase letter, then lowercase letters/digits/underscore).
- Reserved keys are exactly `adr`, `design`, `guide`, `note`, `other`, `prd`, `report`, `spec`, and `tech_design`. Built-ins are fixed system types and cannot be created as custom rows, edited, deleted, or re-keyed. `report` is the system-authored pseudo-type: it is valid for report generation/filtering but cannot be set through normal document create/update or proposal draft flows.
- `external_paste` and `external_upload` are `Document.sourceType` values, not `Document.type` keys, and are not part of this taxonomy.
- Custom keys must be unique per project after normalization.

### Effective catalog and write semantics
`listEffectiveDocumentTypes(companyUuid, projectUuid)` returns built-ins in their fixed order followed by enabled custom types ordered by `sortOrder` then `key`. Settings/admin listing may include disabled custom rows with their `enabled` flag. Document create and document type changes accept only built-ins allowed for that operation or enabled custom types; `report` remains excluded from normal writes. Document-list filter tabs resolve registered custom types including disabled rows, but include a built-in or custom type only when its current project document count is greater than zero; unknown legacy keys are appended under the same count greater-than-zero rule. Existing-document rendering still resolves registered custom types including disabled rows so history remains usable, with `doc-type-config`/i18n as the built-in fallback and a deterministic default for unknown legacy strings.

Update semantics are deliberately narrow: an update that does not change `Document.type` (the field is omitted or equals the current value) succeeds even when the current type is disabled or its registry row was deleted. A type change to a disabled, deleted, unknown, malformed, or reserved key is rejected. This keeps existing documents editable without weakening validation for new choices.

### Lifecycle and proposal drafts
Delete checks `Document` usage in the same project. If usage exists, the service throws a `409 Conflict` carrying `usageCount` and a hint to disable the type; there is no silent cascade or reassign flow in this change. UI, REST, and MCP surface the same error contract. Disabling is the supported retirement path for used types.

Proposal document drafts are validated when added/updated, but pending drafts are not materialized until approval. `validateProposal`/`approveProposal` must revalidate every draft `type` against the current project registry inside the approval path; a custom type disabled or deleted after draft creation blocks approval with an actionable error naming the affected drafts. The existing missing-`tech_design` warning (`W1`) remains keyed to the literal built-in `tech_design` only; custom types never satisfy or trigger it. Document-first normalized output remains limited to built-in `tech_design`/`spec`.

### Performance and tenancy
The effective catalog is read on document writes and type-management operations. Resolution must use one indexed query per project (`companyUuid` + `projectUuid`, plus enabled/sort fields) per operation; request-scoped memoization is allowed, per-document lookups and unbounded caching are not. Registry mutations must invalidate any request cache. Every read/write is scoped by `companyUuid` and `projectUuid`; cross-project or cross-company keys resolve as not found/forbidden according to the existing access layer.

## Notes
- Because `Document.type` is already a string, no data migration is required for existing documents; unknown legacy values keep rendering through the fallback path.
- Multi-tenancy remains enforced by `companyUuid` + `projectUuid` on every registry read/write and document-type validation.
- MCP schemas should accept `z.string()` for document type inputs and rely on service validation so custom keys do not require schema changes.
