---
title: "PRD: Custom Project Document Types"
spec: ../spec.md
proposalUuid: 37245fd3-08f8-4d07-87bb-359643030112
documentUuid:
---

> **Superseded scope note (2026-12-19):** this document records the original project-scoped design. The active specification in `../spec.md` supersedes it: custom types are workspace-wide, managed from global Settings, with legacy project-scoped API paths retained only as compatibility wrappers.

# PRD: Custom Project Document Types

## Intent
Chorus currently exposes a fixed set of document kinds, but real projects need domain-specific document categories such as general project requirements, integration requirements, implementation guides, and operational handbooks. This change adds a project-scoped registry for custom document types so teams and agents can classify documents consistently and understand what each type is for.

## Requirements
The product must let an authorized project editor manage custom document types from project settings and programmatically through REST/MCP. Each custom type has a stable lowercase key, display label, purpose description, optional color/icon/order metadata, and an enabled state. Document creation/import dialogs, proposal document drafts, and MCP document tools must use the same complete effective type list for the project. Document-list filter tabs use the same type metadata for labels, but are occurrence-driven: a type tab appears only when at least one project document currently uses that type. MCP responses and tool descriptions must expose enough metadata for agents to choose the right type, including the purpose text.

Built-in types remain system-managed and cannot be deleted, re-keyed, or have their semantics changed. Custom type keys follow the canonical key contract in the tech design and cannot collide with built-in/system keys or each other. Type lifecycle behavior must be explicit and identical across UI, REST, and MCP: deleting an unused custom type is allowed, while deleting a type still used by project Documents returns `409 Conflict` with a `usageCount` and a hint to disable the type instead. Disabling removes a type from new-document choices while preserving existing documents. Updating title/content or other non-type fields on an existing document whose type is disabled or whose registry row was deleted must still succeed when the document type is unchanged; only document creation and type changes require an enabled valid type.

Strict validation is required at service and API boundaries: unknown, malformed, duplicate, or reserved custom keys are rejected instead of silently stored. Proposal document drafts may reference custom types while pending, but approval must revalidate every draft type against the current registry; a type disabled or deleted after draft creation blocks approval with an actionable error until the draft is updated. The existing proposal `tech_design` warning remains built-in-only, and the document-first workflow remains limited to its normalized `tech_design`/`spec` contract.

The effective type catalog must be cheap enough for every document write: one indexed project-scoped registry read per operation, with request-scoped reuse allowed but no per-document lookups. All registry and document-type validation paths must enforce company/project scope, and viewers must not be able to mutate types or documents.

- [ ] Project editors can create, edit, reorder/disable, and safely delete unused custom document types from project settings.
- [ ] Each custom type stores key, label, purpose, optional presentation metadata, ordering, enabled state, and audit timestamps.
- [ ] REST and MCP APIs expose list/create/update/delete operations with project-scoped authorization and validation.
- [ ] Document creation, type changes, proposal drafts, and MCP document writes accept only built-in or registered enabled custom types; filter tabs appear only for types with existing documents while continuing to resolve disabled rows with existing documents, and unchanged-type updates still succeed for disabled or deleted types.
- [ ] Deleting a used custom type returns the same `409` usage-count/disable-hint contract through UI, REST, and MCP.
- [ ] UI and MCP consumers can read type label, purpose, color/icon/order metadata for display and agent guidance.
- [ ] Existing documents and document-first workflow rules continue to work unchanged for built-in types.
- [ ] Cross-project and cross-company access is denied, and viewer-role mutation attempts return `403`.

## Non-goals
- Company-wide type libraries or inheritance across projects.
- Built-in type customization, deletion, or re-keying.
- Bulk reassignment or deletion of existing documents when retiring a custom type.
- Custom document templates, required fields, or content validation.
- Making arbitrary custom types eligible for document-first survey normalization.
