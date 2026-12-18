# Xác minh — Docs: design.pen + MCP_TOOLS/skill docs + alias & release notes (2026-12-18)

> Ngày: 2026-12-18 | Task: `6903f761-9580-4a73-80d5-f5270747650b` | Nhánh: `task-6903f761-docs` (base `4ff628ea`)

## 1. Tổng quan

Task hoàn tất tài liệu cho proposal `fbe14673-0c28-4aeb-b2ee-27b0940a8ac5`: cập nhật `docs/design.pen` bằng Pencil CLI/MCP cho các màn hình Start A Feature (2 nhánh, light + dark), Project Settings/Create Project không còn workflow section, Project Overview có section active Document Workflow Runs; đồng bộ MCP/skill docs với contract mới (bỏ gate `documentFirstEnabled`/`defaultWorkflowType`, thuật ngữ Feature, `inputDocumentUuids[]`); ghi release/migration note cho D2 và alias Feature ⇄ Idea.

## 2. Thay đổi chính

| Hạng mục | File | Nội dung |
|---|---|---|
| Design frames | `docs/design.pen` | Thêm 7 frame mới + xoá frame cũ `Chorus - Project Settings Document-First` (gate đã bỏ), cập nhật CTA `New idea` → `Start A Feature` trong `Chorus - Project Overview`, sửa 2 fill `transparent` không hợp lệ thành `#00000000`. Tất cả frame mới có light + dark (riêng Create Project có light). |
| MCP/skill docs | `public/skill/chorus/SKILL.md`, `public/chorus-plugin/skills/chorus/SKILL.md`, 6 bản port (`packages/chorus-dsh`, `chorus-hermes`, `chorus-pi`, `openclaw-plugin`, `plugins/chorus`, `public/kiro-plugin`) | Bỏ mô tả gate `documentFirstEnabled`; nêu rõ document-first always-on theo quyền, entrypoint Start A Feature → Document-first / Implement document, optional `inputDocumentUuids[]`; giữ tool split và gate người dùng. `docs/MCP_TOOLS.md` đã có contract mới từ task rename, chỉ chỉnh câu "project default" còn sót. |
| Domain docs | `docs/ARCHITECTURE.md`, `docs/PRD_Chorus.md` | Cập nhật Project model/start transition/user journeys/Project configuration/rollout: gate bỏ, fields deprecated accept-and-ignore, preselect localStorage, multi-doc bundle, active runs overview; thêm link alias `FEATURE_ALIAS.md`. |
| Release/migration note | `docs/deployment/document-first-workflow.md`, `CHANGELOG.md` | Ghi rõ gỡ gate `documentFirstEnabled` mở document_first cho mọi project kể cả project từng tắt cố ý — rủi ro chấp nhận theo D2; bổ sung migration `20261218000000_document_workflow_input_document_uuids` (`DocumentWorkflowRun.inputDocumentUuids`); cập nhật rollout/rollback/checklist. |
| Alias note | `docs/FEATURE_ALIAS.md` (đã có từ task rename) + link từ README, `CLAUDE.md`, `docs/ARCHITECTURE.md`, `docs/PRD_Chorus.md`, `docs/MCP_TOOLS.md` | Mapping Feature ⇄ Idea alias layer và deprecation window (v0.24.x + tối thiểu 90 ngày / 2 minor sau 2026-12-18; không breaking trước v1.0.0). |
| Evidence | `docs/verification/assets/start-feature-design/*.png` | 9 ảnh export 1x từ `design.pen` bằng Pencil Export. |

## 3. Bảng đối chiếu Acceptance Criteria

| AC | Nội dung | Bằng chứng |
|---|---|---|
| AC1 | `docs/design.pen` cập nhật bằng Pencil MCP cho: popup Start A Feature (2 nhánh), Project Settings/Create Project không còn workflow section, Project Overview active runs section | Các frame trong `docs/design.pen`: `Chorus - Start A Feature Dialog (Feature-first)` (`ipywZ`), `... (Document-first)` (`DFbZW`), `... (Feature-first, Dark)` (`dc4Tw`), `... (Document-first, Dark)` (`Z2gNzs`), `Chorus - Project Settings (No Workflow Section)` (`XBCqe`) + Dark (`YGXyW`), `Modal - Create Project (No Workflow Section)` (`TiofN`), `Chorus - Project Overview Active Document Workflow Runs` (`cMSxa`) + Dark (`TQzVQ`). Frame gate cũ `g2xCAs` đã xoá. Ảnh: `docs/verification/assets/start-feature-design/`. |
| AC2 | `docs/MCP_TOOLS.md` + `public/skill/` + `public/chorus-plugin/skills/chorus/` phản ánh contract mới (bỏ gate fields, thuật ngữ Feature) nếu MCP surface đổi | `docs/MCP_TOOLS.md` (từ task rename `b92b7169`) mô tả document-first always-on by permission, `documentFirstEnabled`/`defaultWorkflowType` deprecated accepted-and-ignored, `inputDocumentUuids[]` multi-doc + per-doc active-run guard. Cả 8 bản `chorus/SKILL.md` (và Kiro steering) được cập nhật đồng nhất; `grep documentFirstEnabled` chỉ còn câu mô tả deprecated/accept-and-ignore. |
| AC3 | Tài liệu domain ghi rõ mapping Feature ⇄ Idea alias layer và deprecation note | `docs/FEATURE_ALIAS.md` (mapping bảng + locale table + deprecation window) và note học thuật ở đầu `docs/ARCHITECTURE.md`, `docs/PRD_Chorus.md`, `README.md`, `docs/MCP_TOOLS.md`, `CLAUDE.md`. |
| AC4 | Release/migration note ghi rõ gỡ gate `documentFirstEnabled` mở document_first cho mọi project, kể cả project từng tắt cố ý — rủi ro chấp nhận theo D2 | `CHANGELOG.md` mục `[Unreleased]` (gạch đầu dòng "Workflow settings removed / permission-based Document-first" nêu rõ D2), `docs/deployment/document-first-workflow.md` callout đầu trang + §4 + rollback + checklist. |

## 4. Design frames (Pencil)

| Frame ID | Tên frame | Ảnh export |
|---|---|---|
| `ipywZ` | Chorus - Start A Feature Dialog (Feature-first) | `start-a-feature-feature-first-light.png` |
| `DFbZW` | Chorus - Start A Feature Dialog (Document-first) | `start-a-feature-document-first-light.png` |
| `dc4Tw` | Chorus - Start A Feature Dialog (Feature-first, Dark) | `start-a-feature-feature-first-dark.png` |
| `Z2gNzs` | Chorus - Start A Feature Dialog (Document-first, Dark) | `start-a-feature-document-first-dark.png` |
| `XBCqe` | Chorus - Project Settings (No Workflow Section) | `project-settings-no-workflow-light.png` |
| `YGXyW` | Chorus - Project Settings (No Workflow Section, Dark) | `project-settings-no-workflow-dark.png` |
| `TiofN` | Modal - Create Project (No Workflow Section) | `create-project-no-workflow-light.png` |
| `cMSxa` | Chorus - Project Overview Active Document Workflow Runs | `project-overview-active-runs-light.png` |
| `TQzVQ` | Chorus - Project Overview Active Document Workflow Runs, Dark | `project-overview-active-runs-dark.png` |

Kiểm tra bằng Pencil: không còn layout problem/clipping trên các frame mới; document.pen mở không còn lỗi validate `transparent` fill; nội dung frame khớp E2E evidence `docs/verification/start-feature-tests-e2e-2026-12-18.md` (Start A Feature 2 nhánh, 3 tài liệu attached, toast link View document/View run, Document Workflow Runs • New checkout • Surveying).

## 5. Kiểm tra tài liệu

```bash
# Không còn mô tả gate hiệu lực (chỉ còn deprecated/accept-and-ignore hoặc lịch sử verification)
grep -rn "documentFirstEnabled\|defaultWorkflowType" docs public packages plugins --exclude=design.pen | grep -v "docs/verification"

# Pencil: liệt kê frame mới + export ảnh
#   pen interactive --in docs/design.pen
#   execute({ input: '...' })
```
