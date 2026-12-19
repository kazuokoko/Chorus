---
slug: document-types
title: Custom Document Types
status: active
created: 2026-12-18
---

# Custom Document Types

## Intent
Let each Chorus workspace extend the built-in document taxonomy with reusable custom types shared by every project. A custom type has a stable machine key plus human-facing label, purpose description, optional presentation metadata, and ordering so both people and agents can choose the right document kind.

## Requirements
Document types are workspace-scoped customizations layered on fixed system types. Workspace users and authorized agents can create, update, disable, and safely delete unused custom types through the global Settings UI and API/MCP surfaces, and every project uses the same catalog. Every custom type exposes its purpose to document creators and agents so automation can select an appropriate type. Built-in types remain immutable system types for compatibility with existing documents, workflows, proposal validation, and document-first normalization. Strict validation rejects unknown, malformed, duplicate, or reserved type keys while allowing registered enabled custom keys for new writes. Creation, import, and proposal-draft selectors expose the complete manual-authorship catalog regardless of current usage, while document-list filter tabs are occurrence-driven and show only types that currently have documents. Existing documents remain editable when their type is later disabled or deleted, as long as the update does not change the type. Deleting a type still used by documents in any project returns a consistent conflict with usage count and a disable hint. Pending proposal drafts are revalidated at approval so a type retired after drafting cannot silently materialize. Existing proposal warnings and document-first normalized-output requirements remain limited to built-in types. Registry reads stay company-scoped and indexed so document writes do not pay per-document lookup costs.

- [x] A workspace can define custom document types with key, label, purpose, optional color/icon/order, and enabled state; all projects share the same catalog.
- [x] Custom types can be managed from global Settings UI and through REST/MCP APIs; legacy project-scoped API paths remain compatibility aliases.
- [x] Document create/update surfaces and MCP schemas accept registered enabled custom types and expose their metadata; document filter tabs resolve all registered custom types but appear only for types with existing documents, including disabled rows with existing documents.
- [x] Unknown, malformed, duplicate, or reserved type keys are rejected with clear errors.
- [x] Built-in types cannot be deleted or re-keyed; existing type-dependent workflows keep their current behavior.
- [x] Deleting or disabling a type with existing documents is blocked or handled without orphaning document data.
- [x] Updates that leave an existing document's type unchanged still succeed when that type is disabled or deleted.

## Non-goals
- Editing built-in type semantics or document-first normalized-output eligibility.
- Per-document-type content templates or schema enforcement.
- Migrating historical documents to new types as part of this capability.
