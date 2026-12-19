# Feature ⇄ Idea Alias Layer

**Status:** active — user-facing and domain language uses **Feature**; **Idea** is retained as a deprecated compatibility alias.

## Why

Chorus renamed the planning entity from **Idea** to **Feature** so the UI, documentation, agent instructions, and MCP descriptions describe the work item in product language. The rename is intentionally a language-layer change: database tables/columns, REST routes, permission keys, MCP tool and parameter names, event/activity keys, and i18n key names keep their existing `idea*` identifiers so existing clients, data, and integrations do not break.

## Mapping

| Concept | User-facing / domain name | Canonical API / DB / MCP identifier (unchanged) |
|---------|---------------------------|--------------------------------------------------|
| Planning entity | Feature (plural: Features) | `Idea` Prisma model; `ideaUuid`, `ideaUuid[]` params; `*/ideas/*` REST routes |
| Primary entry point | Start A Feature | — |
| Workflow branch | Feature-first (legacy alias: Idea-first) | `idea_first` workflow type |
| Permission resource | Feature | `idea:read`, `idea:write`, `idea:admin` |
| MCP tools | Feature tools (described as Feature) | `chorus_get_idea`, `chorus_claim_idea`, `chorus_pm_create_idea`, `chorus_edit_idea`, `chorus_move_idea`, `chorus_admin_delete_idea`, `chorus_pm_assign_idea`, and related `*_idea*` tool names |
| Activity / notification keys | Feature wording in labels | `idea_created`, `idea_assigned`, `idea_claimed`, `idea_released`, `idea_status_changed`, `idea_edited`, `idea_reparented` |
| i18n message keys | Feature wording in values | keys such as `ideas.*`, `ideaTracker.*`, `activity.ideaCreated` remain unchanged |
| Completion report | Feature completion report | `Document` with `type="report"` linked to a Proposal |
| Session anchors / review type | Feature session / whole-Feature code review | `idea:<ideaUuid>`, `review:idea:<ideaUuid>`, `targetType: "idea"` |

## Locale terminology

| Locale | Feature | Former term |
|--------|---------|-------------|
| `en` | Feature / Features | Idea / Ideas |
| `vi` | Chức năng | Idea / ý tưởng |
| `zh` | 功能 | 想法 / Idea |
| `ja` | 機能 | 着想 / アイデア / Idea |
| `ko` | 기능 | 아이디어 / Idea |

## Deprecation window

- **Idea** as a compatibility alias remains supported for the current `v0.24.x` release line and throughout all `v0.x` releases — **no earlier than 90 days / two minor releases after 2026-12-18**.
- No breaking removal of `idea*` API routes, DB models/columns, permission keys, MCP tool/parameter names, event keys, or i18n keys is planned before **v1.0.0**. Any future rename/removal must be announced with a migration path and deprecation warning period.
- New code and user-facing copy should say **Feature**. When referring to a canonical identifier or API field, keep the `idea*` name and document the Feature ⇄ Idea mapping where it could confuse readers.
