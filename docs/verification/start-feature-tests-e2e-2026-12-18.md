# Xác minh — Tests unit/integration + Playwright E2E cho Start A Feature & document_first always-on (2026-12-18)

> Ngày: 2026-12-18 | Task: `6e97acce-5bae-491d-ba23-c8fe6b582eaf` | Nhánh: `task-6e97acce-start-feature-tests`

## 1. Tổng quan

Task bổ sung lớp kiểm thử unit/integration còn thiếu và chạy Playwright E2E thật trên dev server cho luồng **Start A Feature** (cả nhánh Feature-first và Document-first) cùng các regression quan trọng (`derive-child` form-only, Conversation chỉ khi daemon online, offline/cwd policy). Nhánh tích hợp được merge từ 5 task đã `done` của proposal `fbe14673-0c28-4aeb-b2ee-27b0940a8ac5`: popup `99684ff6`, document-first start `7f2df94e`, backend bỏ gate `f1cfe3c0`, Project Overview `e0b8a1c3`, Feature rename `43b8dffa`, cùng follow-up rollback fix `bafa979a` (task `f8206e90`, đã `done`).

Kết quả: **592 file test pass** (11 file skip; 13.205 test pass / 246 skip), `tsc --noEmit` sạch, `pnpm lint` 0 error, Playwright E2E **33/33 check pass** trên dev server với PGlite sạch, xác nhận cả light và dark theme.

## 2. Thay đổi trong task này

| File | Nội dung |
|---|---|
| `src/app/(dashboard)/projects/[uuid]/dashboard/__tests__/start-feature-journey.test.tsx` | Integration test mới: render **NewIdeaDialog thật + DocumentFirstPane thật**; đi trọn journey chuyển nhánh → thêm multi-doc (paste + existing) → submit → toast link → đóng dialog → nhớ preselect; nhánh Feature-first tạo Idea qua POST `/ideas`; derive-child form-only không có workflow switcher. |
| `src/app/(dashboard)/projects/[uuid]/dashboard/__tests__/document-first-pane.test.tsx` | Bổ sung 2 test: submit bundle nhiều tài liệu (pasted + uploaded + existing) trong 1 action; offline/cwd policy chặn submit `document_and_code` khi chưa có target online, cảnh báo `cwdRequirementError`, và mở lại khi chọn `document_only`. |
| `src/app/(dashboard)/projects/[uuid]/documents/__tests__/start-document-first-action.test.ts` | Bổ sung test no-orphan: policy validation fail (offline/cwd) **không tạo** seed/extra document và không gọi start run. |
| `src/app/(dashboard)/projects/[uuid]/dashboard/document-first-pane.tsx` | Sửa nhỏ hiển thị toast từ E2E: thêm `whitespace-nowrap` / `shrink-0` cho action links để “View document” và “View run” không bị bẻ dòng giữa từ trong toast hẹp. |
| `docs/verification/assets/start-feature/*.png` | 8 ảnh chụp Playwright cho dialog (Feature-first/Document-first), toast link, Project Overview active runs ở light/dark. |

## 3. Bảng đối chiếu Acceptance Criteria

| AC | Nội dung | Bằng chứng |
|---|---|---|
| AC1 | Unit/integration: start-run không gate `documentFirstEnabled`; quyền-based availability; no-orphan guard; multi-doc input; preselect remember-last | `document-workflow.start-policy.test.ts` (gate false vẫn start; đủ 7 quyền + project access; cwd policy; candidates); `document-workflow.lifecycle.database.test.ts` (multi-doc bundle + active-run guard + legacy disabled); `start-document-first-action.test.ts` (+2 test mới); `document-first-pane.test.tsx` (+2 test mới); `start-feature-journey.test.tsx` (mới); `workflow-choice-preference.test.ts`; `start-feature-dialog.test.tsx`. |
| AC2 | Playwright/UI E2E trên dev server: mở Start A Feature → preselect → Document-first → thêm nhiều tài liệu → submit → toast link → run ở Project Overview; Idea-first vẫn tạo Idea | Kịch bản Playwright headless chạy trên Next dev server cổng 8640 + PGlite sạch cổng 5434: **33/33 check pass** (§4). |
| AC3 | Regression: derive-child form-only; Conversation chỉ khi daemon online; offline/cwd policy enforce; `pnpm test` + `lint` + `tsc --noEmit` xanh | `start-feature-journey.test.tsx` (derive-child + offline Conversation disabled); `new-idea-dialog.test.tsx` (online/offline/fixed target); `document-first-pane.test.tsx` (offline/cwd policy); `pnpm test`: 592 pass + 11 skip (13.205 test); `pnpm lint`: 0 error (181 warning cũ); `npx tsc --noEmit`: 0 error. |
| AC4 | Verify cả light và dark theme cho màn hình mới/sửa | Ảnh chụp dialog Feature-first, dialog Document-first, Project Overview active runs ở cả `.dark` và nền sáng; kiểm tra computed `documentElement.classList.contains('dark')` và màu nền tối (`rgb(33, 30, 28)`). |

## 4. Playwright E2E

Môi trường cô lập: worktree nhánh `task-6e97acce-start-feature-tests`, `next dev` (webpack) cổng **8640**, PGlite sạch cổng **5434** (`prisma db push`), đăng nhập default-auth, seed sẵn 1 project public (`Start A Feature E2E`), 1 agent `pm_agent` (`E2E Orchestrator`) và 1 document có sẵn (`Existing E2E Spec`).

```mermaid
sequenceDiagram
    participant PW as Playwright (Chromium headless)
    participant UI as Chorus UI (dev 8640)
    participant ACT as Server Actions / API
    participant DB as PGlite
    PW->>UI: Login default-auth → /projects
    PW->>UI: Mở project → click "Start A Feature"
    UI-->>PW: Dialog 2 nhánh; lần đầu chọn Feature-first; Conversation disabled (offline)
    PW->>UI: Chuyển Document-first
    UI-->>PW: localStorage chorus:lastWorkflowChoice:{company}:{user} = document_first
    PW->>UI: Nhập title/mô tả + paste + upload + chọn Existing
    PW->>UI: Chọn orchestrator → submit
    UI->>ACT: startDocumentFirstWorkflowAction (seed + 3 docs)
    ACT->>DB: Tạo documents + DocumentWorkflowRun (surveying)
    UI-->>PW: Toast "Documents created and workflow run started" + link View document / View run
    PW->>UI: Project Overview
    UI-->>PW: Section "Document Workflow Runs" (New checkout · Surveying)
    PW->>UI: Mở lại dialog
    UI-->>PW: Preselect Document-first (đã nhớ)
    PW->>UI: Chuyển Feature-first → nhập title → Create
    UI->>ACT: POST /api/projects/{uuid}/ideas
    UI-->>PW: Feature mới trong danh sách Overview; preselect lưu idea_first
```

Các nhóm check (tổng 33/33):

| Nhóm | Số check | Nội dung |
|---|---|---|
| Login & Overview ban đầu | 3 | Login → `/projects`; CTA `Start A Feature` hiển thị; chưa có section active runs |
| Dialog lần đầu | 7 | Tiêu đề; 2 tab workflow enabled; preselect Feature-first; localStorage rỗng; Conversation tab disabled offline + hint; dark theme class/nền |
| Document-first form | 6 | Persist `document_first`; pane hiển thị; không còn tab Conversation/Form; thêm paste; upload auto-fill title; đủ 3 tài liệu attached |
| Orchestrator & submit | 4 | Capability feedback eligible; submit enabled; toast có link View document; toast có link View run |
| Sau submit | 7 | Dialog đóng; Overview có active run New checkout + badge Surveying; dark theme; mở được run page từ link; mở lại dialog preselect Document-first; Idea-first tạo Feature (dialog đóng, feature hiển thị trong Overview list, lưu `idea_first`) |
| Lỗi console | 1 | Không có uncaught pageerror / console error (bỏ qua 401 trước đăng nhập) |

Ảnh chụp trong `docs/verification/assets/start-feature/`:

- `dialog-feature-first-light.png`, `dialog-feature-first-dark.png`
- `dialog-document-first-light.png`, `dialog-document-first-dark.png`
- `toast-links-light.png`
- `overview-active-runs-light.png`, `overview-active-runs-dark.png`
- `overview-after-idea-first-light.png`

![Start A Feature — Document-first, light](../assets/start-feature/dialog-document-first-light.png)

![Start A Feature — Document-first, dark](../assets/start-feature/dialog-document-first-dark.png)

![Toast có link document/run](../assets/start-feature/toast-links-light.png)

![Project Overview — active Document Workflow Runs, light](../assets/start-feature/overview-active-runs-light.png)

![Project Overview — active Document Workflow Runs, dark](../assets/start-feature/overview-active-runs-dark.png)

## 5. Lệnh tái lập

```bash
# Unit + integration + regression (toàn bộ suite)
pnpm test                       # 592 passed, 11 skipped / 13.205 tests passed, 246 skipped
npx tsc --noEmit                # 0 error
pnpm lint                       # 0 error (181 warning cũ)

# E2E: chạy dev server nhánh này trên PGlite cô lập rồi dùng Playwright
CHORUS_USE_PGLITE=1 DATABASE_URL='postgresql://postgres:postgres@localhost:5434/postgres?sslmode=disable' \
  npx next dev --port 8640
# Sau đó chạy kịch bản Playwright headless: login default-auth → Start A Feature → Document-first
# → thêm nhiều tài liệu → submit → toast link → Overview active runs → reopen preselect → Feature-first.
```

Ghi chú: `prisma generate` cần chạy trong worktree mới vì schema có migration additive `inputDocumentUuids` từ task `9fa03c8c`.
