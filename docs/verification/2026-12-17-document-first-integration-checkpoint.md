# Báo cáo integration checkpoint document-first workflow

> Ngày: 2026-12-17 | Task: `5c03bb65-d7d7-46af-94ca-07a5aabb39e3` | Nhánh: `task-5c03bb65-doc-first-e2e` (base `aa49238b`)

## 1. Tổng quan

Đã chạy integration checkpoint end-to-end cho workflow document-first trên môi trường local/test cô lập bằng PostgreSQL in-memory (PGlite), dùng real Prisma client, migrations thật, service layer, REST route handlers, notification listener/chokepoint và daemon turn router thật. Kết quả: **6/6 acceptance criteria đạt (PASS)**, không phát hiện defect blocking/high. Bổ sung 1 file integration checkpoint mới (`8 tests`) và 3 UI assertions cho panel (`offline/waiting`, `no-code-scan attestation`, `snapshot binding note`). Toàn bộ test suite hiện tại pass: **569 files / 13,002 tests passed, 246 skipped**.

## 2. Môi trường và lệnh đã chạy

| Hạng mục | Giá trị |
|---|---|
| OS | Linux (local workspace) |
| Node.js | v24.18.0 |
| pnpm | 12.29.0 |
| Vitest | 4.1.0 |
| Prisma | 7.10.0 |
| PGlite | `@electric-sql/pglite` 0.4.4 + `@electric-sql/pglite-socket` |
| Worktree | `/home/ma/Shared/chorus-self/dev/chorus-wt-5c03bb65` |
| Branch / commit base | `task-5c03bb65-doc-first-e2e` tại `aa49238b` |
| Prisma client | `DATABASE_URL='postgresql://x@localhost/x?sslmode=disable' npx prisma generate` → exit 0 |

| Lệnh | Kết quả |
|---|---|
| `npx vitest run src/services/__tests__/document-workflow.integration-checkpoint.test.ts --maxWorkers=1` | **8/8 tests passed**, exit 0 (~3.4s) |
| `npx vitest run src/components/documents/__tests__/document-workflow-panel.test.tsx --maxWorkers=1` | **9/9 tests passed**, exit 0 |
| `npx tsc --noEmit` | exit 0 |
| `pnpm lint` | exit 0, 0 errors, 181 pre-existing warnings (không có warning mới từ file checkpoint) |
| `npx vitest run src/services/__tests__/document-workflow.lifecycle.database.test.ts src/services/__tests__/document-workflow.data-model.database.test.ts src/services/__tests__/document-workflow.start-policy.test.ts src/services/__tests__/document-workflow-wake.test.ts src/services/__tests__/document-workflow-listener.test.ts src/services/__tests__/document-workflow-wake-parity.integration.test.ts src/app/api/__tests__/document-workflow-routes.test.ts src/mcp/__tests__/document-workflow-tools.test.ts src/services/__tests__/resource-graph.service.test.ts src/lib/__tests__/workflow-settings.test.ts cli/__tests__/document-workflow-backfill.test.mjs --maxWorkers=4` (11 files) | **149/149 tests passed**, exit 0 |
| `npx vitest run --maxWorkers=4` | **569 files passed / 11 skipped; 13,002 tests passed / 246 skipped**, exit 0 (132.97s) |

Ghi chú: 11 file bị skip là các DB integration suite yêu cầu `DATABASE_URL`/Postgres ngoài (không liên quan regression của checkpoint này).

## 3. Seed data và kiến trúc checkpoint

Mỗi test seed fixture công ty/project public mới hoàn toàn trong PGlite (không dùng chung dữ liệu giữa các test), gồm:

| Thực thể | Giá trị seed |
|---|---|
| Company / User / Project | Company + User creator/reviewer; Project `visibility=public`, `documentFirstEnabled=true`, `defaultWorkflowType=document_first` |
| Agent orchestrator | `roles=["developer"]`, đủ 7 quyền: `document:read/write`, `proposal:read/write`, `task:read/write`, `project:read`; owner là User creator |
| Online target | `AgentInstance(host=host-e2e, cwd=/work/<label>-<suffix>)` + `DaemonConnection(status=online, lastSeenAt=now, agentInstanceUuid=instance)` cho kịch bản online |
| Offline target | Không tạo `DaemonConnection`/`AgentInstance` cho kịch bản offline |
| Documents | External `.md` import qua REST route; internal document tạo bằng `createDocument`; normalized design `tech_design`/`spec`; snapshot append-only đủ reason `import/create/update/survey_input/normalized_output` |

```mermaid
sequenceDiagram
    participant H as Human (REST/service)
    participant WF as document-workflow.service
    participant DB as PGlite (Prisma + migrations)
    participant ACT as activity.service
    participant LST as notification-listener
    participant NTF as notification.service
    participant TRN as notification-turn
    participant AG as Agent daemon (connection online)

    H->>WF: import .md / start document_and_code (pinned agent_instance)
    WF->>DB: tạo run + survey_input snapshot
    WF->>ACT: document_workflow_survey_requested
    ACT->>LST: activity event (deterministic replay)
    LST->>NTF: notification agent + chokepoint
    NTF->>TRN: createTurnAndResolveTarget
    TRN->>DB: DaemonSession(document:doc) + Turn(trigger=document_workflow)
    TRN->>AG: directed deliverTurnPing(connection)
    H->>WF: human answer conflict elaboration (REST)
    WF->>ACT: document_workflow_elaboration_answered
    ACT->>LST: activity event
    LST->>NTF: notification agent
    NTF->>TRN: auto-resume wake -> Turn seq+1
    H->>WF: approve survey / submit proposal / approve proposal
    WF->>DB: normalized_output snapshot, proposal, tasks/deps/AC
    WF->>ACT: document_workflow_implementation_started
    ACT->>LST: activity event (+ generic proposal approved bị suppress)
    LST->>NTF: đúng 1 implementation wake
```

## 4. Kết quả theo acceptance criteria

| AC | Mô tả | Kết quả | Bằng chứng cụ thể |
|---|---|---|---|
| AC-1 (required) | External-document journey end-to-end | **PASS** | `document-workflow.integration-checkpoint.test.ts` test 1: import `.md` qua `POST /api/projects/:uuid/documents/import` → `sourceMetadata.originalFileName=external-payments.md`, snapshot `import`; start `document_and_code` qua REST với `assigneeType=agent_instance` online → `cwdSource=registered_instance`, `cwdHost=host-e2e`, `runtimeCwd=/work/...`; agent ghi findings + repo attestation + mở conflict elaboration; human trả lời qua REST `/elaboration/answers` → `runStatus=surveying`, notification `document_workflow_elaboration_answered`, Turn thứ 2 `trigger=document_workflow` (auto-resume wake); normalize `prd→tech_design` tạo snapshot `update`, submit survey tạo snapshot `normalized_output` v2; human approve survey qua REST → `planning` + wake thứ 3; tạo proposal `inputType=document`, `workflowType=document_first`, validate valid, submit → `proposal_review`; approve proposal qua REST → `implementing`, 2 tasks materialize có dependency `dependent.dependsOn=[root]` và AC (2 AC + 1 AC); đúng **1** notification implementation wake (`document_workflow_implementation_started`), không có `proposal_approved`; tổng 4 agent turn `document_workflow`. |
| AC-2 (required) | Internal existing Document, `document_only`, no-code-scan attestation, survey_review không elaboration, offline waiting/UI | **PASS** | Test 2: document internal (`sourceType=internal`) chạy `document_only` với agent offline → thành công, notification `document_workflow_survey_requested` là plain record, **0 daemon turn**, không ping; `resolveDocumentWorkflowAssigneeView().online=false`; agent ghi `findings.repoScanAttestation={requested:false, scanPerformed:false, reason:'surveyScope=document_only — code scan not requested'}`; normalize `spec` + submit → `survey_review`, snapshot `normalized_output`; **0 elaboration round**, 0 turn. `loadDocumentWorkflowPanelData` trả đúng assignee offline + findings attestation. UI test mới: `panel.assigneeWaiting`, `panel.offlineQueueNote`, `panel.assigneeOffline`, `panel.offlineDocumentAndCodeNote`, `repoAttestation.noCodeScan`, `repoAttestation.agentAttested`; binding note khi snapshot diverge. |
| AC-3 (required) | Negative paths | **PASS** | Test 3 + 4 + 5: `document_and_code` không có host+cwd online bị reject `/requires an online execution target/i`, không tạo run/activity; `assigneeType=user` reject ở service `/assigneeType=user is not supported/i` và REST route trả **422**; duplicate active run reject service + REST route trả **409**; submit survey bị block khi type là `prd` (`/tech_design or spec/i`, không có snapshot `normalized_output`) và khi elaboration required pending (`/Cannot submit survey from status 'clarifying'/i`); request-changes qua REST trả `status=surveying, revisionCount=1` + thêm turn `document_workflow` + notification `document_workflow_changes_requested`; second active proposal reject `/active proposal already exists/i`; reject/close/revoke proposal qua REST đều trả run về `planning` kèm đúng wake `document_workflow_proposal_rejected` / `_closed` / `_revoked` (và không có generic `proposal_rejected`). |
| AC-4 (required) | Lifecycle/audit edge cases | **PASS** | Test 6: revoke approved linked proposal → `closedTasks` 2 task thành `closed`, `deletedDocuments=[]`, run về `planning`, `projectDocumentWorkflowTaskRollup` trên task closed không đưa run thành `done`, 0 activity `document_workflow_done`; Test 7: cancel khi `implementing` không có `confirm=true` trả **409**, có `confirm=true` → run `cancelled` nhưng 2 task vẫn `open`; sau đó set task `done` + updateTask không resurrect run (`cancelled`); Test 8: delete Document giữa run → document null, run `cancelled`, `failureReason=document_deleted`, `currentDocument=null` nhưng `inputSnapshot` và `normalizedSnapshot` vẫn đọc được đủ title/content/reason; Test 1: approve proposal không tạo document trùng cho normalized input (`projectDocs` vẫn chỉ 1 document = input, `document.count({proposalUuid})=0`), không có duplicate `proposal_approved` wake. |
| AC-5 (required) | Traceability, no synthetic Idea, compact graph, bound normalized snapshot | **PASS** | Test 1: `db.idea.count({companyUuid})=0`; REST trace `GET /api/document-workflow-runs/:runUuid` trả `documentUuid`, `proposalUuid`, `workflowType=document_first`, snapshots; `GET .../workflow-runs/current` trả đúng run; `GET /api/proposals/:uuid` trả `inputType=document`, `workflowType=document_first`, `documentWorkflowRunUuid`, `inputUuids=[doc]`; `getProjectResourceGraph` không có node `idea`/`document_workflow_run`, có edge `Document → Proposal (derive)`, `Proposal → root task (derive)` và `root task → dependent task (depends)`. Sau khi edit document post-gate lên v3, run detail vẫn bind `normalizedSnapshot` v2 content cũ, `currentDocument.divergedFromNormalized=true`; UI test xác nhận `snapshots.bindingNote` và `snapshots.currentVersion`. |
| AC-6 (required) | Báo cáo integration cuối với commands/env/seed/evidence/defects | **PASS** | Chính file báo cáo này. |

## 5. Thay đổi trong checkpoint

| File | Nội dung |
|---|---|
| `src/services/__tests__/document-workflow.integration-checkpoint.test.ts` (mới) | 8 test end-to-end: external journey; internal document_only offline + no-code-scan; negative path policy/gate; gate submit + request-changes; proposal reject/close/revoke + second active proposal; revoke audit; manual cancel; delete Document snapshot retention. Chạy trên PGlite với migrations thật, real Prisma, real routes/services/listener/notification/turn/resource graph. Chỉ mock external side effects: EventBus transport (capture activity để replay deterministic), `deliverTurnPing`, auth extraction cho REST route, logger. |
| `src/components/documents/__tests__/document-workflow-panel.test.tsx` | Thêm 3 test UI: offline waiting/document_only + no-code-scan; offline `document_and_code` target; normalized snapshot binding note khi diverge. |
| `docs/verification/2026-12-17-document-first-integration-checkpoint.md` (mới) | Báo cáo integration checkpoint này. |

Không thay đổi production code trong task này.

## 6. Residual defects / limitations

| ID | Mức độ | Mô tả | Trạng thái / xử lý |
|---|---|---|---|
| R-1 | Low (non-blocking) | Chưa chạy live browser/daemon subprocess thật (headless environment); checkpoint chứng minh routing/wake bằng real listener → notification → `createTurnAndResolveTarget` → `DaemonSessionTurn` trên PGlite, còn việc daemon subprocess thực nhận SSE/ping và chạy agent nằm ngoài phạm vi headless. | Chấp nhận theo AC "automated or scripted checkpoint"; đã có `cli/__tests__/document-workflow-backfill.test.mjs` và wake suites bổ trợ. |
| R-2 | Low (non-blocking) | 11 file DB integration suite khác bị skip trong `npx vitest run` vì cần `DATABASE_URL`/Postgres ngoài; không thuộc document-first checkpoint. | Ghi nhận, không ảnh hưởng acceptance của task này. |
| N1 | Low (non-blocking, inherited) | 3 note còn lại từ review Round 2 task `46e48c03`: test `otherFx` dùng `"missing-doc"`, `session-anchor.test.mjs` dùng `entityType:"document"`, thiếu test offline pin riêng cho bare-agent hard-cwd. | Không chặn checkpoint; giữ nguyên và ghi nhận để task docs/follow-up xử lý nếu cần. |

**Kết luận:** Không có defect blocking/high/medium. Feature document-first đạt integration checkpoint end-to-end và sẵn sàng cho bước verify/admin gate.
