# Verify — Task detail collapsible + Project Activity filters (2026-12-18)

Tài liệu ghi lại kết quả bổ sung test và verify end-to-end cho task
`2259b464-2ffd-49d9-95e8-b8ed70875c0a` (bổ sung từ review round 1/2 của các task
`ceca4e95`, `8ec3825a`, `d4f32f77`).

## 1. Tóm tắt

| Hạng mục | Kết quả |
|---|---|
| Unit/component tests liên quan | 21 file, 187 test pass |
| Toàn bộ suite (`vitest run`) | 564 file pass, 12.927 test pass (11 file / 246 test skip) |
| `eslint` | 0 error (182 warning cũ, không phát sinh mới) |
| `npx tsc --noEmit` | 0 error |
| Browser verification (Chromium headless qua CDP) | 42/42 check pass |
| Theme light + dark | Đạt (ảnh chụp trong `.playwright-mcp/`) |
| Locale `en`/`zh`/`ko`/`ja`/`vi` | Đạt (parity + UI thật) |

## 2. Thay đổi trong task này

| File | Nội dung |
|---|---|
| `src/app/(dashboard)/projects/[uuid]/tasks/task-detail-panel.tsx` | Thêm `cursor-pointer` cho `CollapsibleTrigger` (N1-collapsible-trigger-cursor) |
| `src/app/(dashboard)/projects/[uuid]/tasks/__tests__/task-detail-collapsible.test.tsx` | Test đổi `task.uuid` reset expanded sections + active tab; Comments tabpanel `hidden` khi sang tab Activity (N1-task-switch-reset-untested) |
| `src/app/api/projects/__tests__/project-scoped-access.test.ts` | Thêm `GET /api/projects/[uuid]/activity/options` vào ma trận `project-access.service` thật (N1-options-route-not-in-access-matrix) |
| `src/services/activity.service.ts` | Entity option search theo **title hoặc UUID** (PRD §8); JSDoc mô tả rõ hợp đồng shared `search` (N1-entity-search-title-only, N1-shared-search-across-slices) |
| `src/app/(dashboard)/projects/[uuid]/activity/activity-filters.tsx` | Bỏ fetch entity trùng khi đổi `targetType` — để SSR `initialOptions` phụ trách (N1-duplicate-entity-options-fetch-on-type-change) |
| `src/app/(dashboard)/projects/[uuid]/activity/__tests__/activity-pagination.test.tsx` | Test mới: Next/Previous đổi `page`, về trang 1 xoá param, giữ filter khác, disable đúng biên (N1-pagination-navigation-untested) |
| `src/lib/__tests__/activity-filters.test.ts` | Test whitespace-only date inputs + trim biên ngày (N1-whitespace-date-input) |
| `src/lib/__tests__/messages-locale-parity.test.ts` | Test mới: key set và ICU placeholder parity cho 5 locale + toàn bộ key của feature |
| `src/app/(dashboard)/projects/[uuid]/activity/actions.ts`, `src/app/api/projects/[uuid]/activity/options/route.ts` | Cập nhật doc hợp đồng `search` dùng chung |

## 3. Quyết định thiết kế

### 3.1 `search` dùng chung cho cả 3 slice

Giữ nguyên hợp đồng cũ (`search` áp cho entity title/UUID, action substring và tên
actor) và **document rõ** trong JSDoc của `getActivityFilterOptions`. Caller chỉ
quan tâm entity (Project Activity page) chỉ đọc slice `entities` và giữ nguyên
actor/action list đang có — đã có test UI xác nhận (`searches entities through the
options action without overwriting actor/action lists`). Lý do không tách per-slice:
chưa caller nào cần search actor/action riêng, tách param sẽ mở rộng API mà không
có nhu cầu thực tế.

### 3.2 Bỏ fetch entity trùng khi đổi `targetType`

`handleTargetTypeChange` trước đây vừa `router.push` (SSR fetch lại
`getActivityFilterOptions` theo `targetType` mới) vừa gọi server action
`fetchEntities` với cùng tham số → 2 request giống nhau. Nay chỉ điều hướng; danh
sách entity mới đến từ `initialOptions` của lần render server kế tiếp. Đánh đổi:
select hiển thị “No options” trong lúc chờ RSC thay vì giữ list cũ sai loại.
Test mới khẳng định không còn gọi options action và list được thay khi props mới
đến.

## 4. Browser verification

Môi trường: dev server từ worktree (`next dev`, webpack, cổng 8638) trỏ vào PGlite
local; đăng nhập default-auth; dự án `d5ec52cd-8334-4530-9d37-c4d5a56e90b6`.

```mermaid
sequenceDiagram
  participant A as Agent (CDP)
  participant UI as Chorus UI
  participant API as /api/activity/options
  A->>UI: /login + default-login
  A->>UI: /projects/P/tasks?panel=TASK
  UI-->>A: sections collapsed, Comments tab active, không cần scroll
  A->>UI: click tab Activity
  UI-->>A: Comments tabpanel hidden=true, Activity visible
  A->>UI: /projects/P/activity?actor&entity&action&date
  UI-->>A: 3 rows, đúng actor/entity/action/date
  A->>API: options?targetType=task&search=<uuid-prefix>
  API-->>A: entity resolve đúng title (UUID search)
  A->>UI: click Next/Previous/Reset
  UI-->>A: page=2 → page param bị xoá; reset → URL sạch
```

Các nhóm check chính:

| Nhóm | Số check | Nội dung |
|---|---|---|
| Task detail | 14 | Collapse mặc định, pointer cursor, Comments tab mặc định, không scroll, chuyển tab, expand section |
| Filter options API | 2 | UUID search trả đúng entity; prefix UUID match |
| Activity filters | 10 | Actor/entity type/entity/action/date áp từ URL, rows thật, mọi row đúng actor + Task |
| Date boundary | 3 | 1 ngày chứa activity, ngày kề không chứa, range quá khứ → empty state |
| Validation/reset | 2 | Range đảo → lỗi inline; Reset xoá toàn bộ param |
| Pagination | 4 | Tổng + Previous disabled trang 1, Next → `page=2`, Previous → xoá `page` |
| Theme | 3 | `.dark` + nền tối; light trả nền sáng |
| Locale | 5 | `en` Filters, `zh` 筛选, `ko` 필터, `ja` フィルター, `vi` Bộ lọc |

Ảnh chụp nằm tại `docs/verification/assets/task-panel-activity/`:

- `task-detail-light.png` — panel: Description/Source/Dependencies/Acceptance/References
  collapsed, Activity & Comments mở, tab Comments hiển thị trong viewport đầu.
- `task-detail-activity-tab.png` — sau khi chuyển tab Activity.
- `task-detail-dark.png` — cùng panel ở dark theme.
- `activity-filtered-light.png` — 3 activity rows đúng filter
  (Chorus-Admin · commented · Task · 01/12→18/12/2026).
- `activity-filtered-dark.png` — cùng filter ở dark theme.

![Task detail — light](../assets/task-panel-activity/task-detail-light.png)

![Activity filters — light](../assets/task-panel-activity/activity-filtered-light.png)

![Activity filters — dark](../assets/task-panel-activity/activity-filtered-dark.png)

## 5. Lệnh tái lập

```bash
pnpm test                       # 564 files / 12.927 tests
npx tsc --noEmit                # 0 error
pnpm lint                       # 0 error
# Browser: skill e2e-verification (Playwright MCP) hoặc script CDP dùng trong task này
```
