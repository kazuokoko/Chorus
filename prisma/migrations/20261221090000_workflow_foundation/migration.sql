-- Workflow engine persistence foundation (Jira-like workflow feature).
-- Adds the workflow state plane (template/status/transition/project-config/
-- agent-binding/automation-circuit) layered over the fixed core lifecycle
-- (Task.status is preserved unchanged). `relationMode = "prisma"` means
-- relations are application-level; no DB foreign keys here.
--
-- Seed rows use deterministic md5-derived UUIDs so the migration is
-- idempotent-safe when re-applied and rows are traceable:
--   template   = md5('workflow-template:' || companyUuid)
--   status     = md5('workflow-status:'   || companyUuid || ':' || key)
--   transition = md5('workflow-transition:' || companyUuid || ':' || key)
--   config     = md5('workflow-config:'   || projectUuid)

-- CreateTable
CREATE TABLE "WorkflowTemplate" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdByUuid" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowStatus" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "scopeType" TEXT NOT NULL,
    "scopeUuid" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "color" TEXT,
    "icon" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "lifecycleCategory" TEXT NOT NULL,
    "enterCoreStatus" TEXT,
    "isInitial" BOOLEAN NOT NULL DEFAULT false,
    "isTerminal" BOOLEAN NOT NULL DEFAULT false,
    "isSystemSeeded" BOOLEAN NOT NULL DEFAULT false,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowStatus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowTransition" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "scopeType" TEXT NOT NULL,
    "scopeUuid" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT,
    "fromStatusUuid" TEXT NOT NULL,
    "toStatusUuid" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "automationPolicy" TEXT NOT NULL DEFAULT 'inherit',
    "createdByUuid" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowTransition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectWorkflowConfig" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "projectUuid" TEXT NOT NULL,
    "templateUuid" TEXT,
    "mode" TEXT NOT NULL DEFAULT 'inherit',
    "templateRevisionAtOverride" INTEGER,
    "automationMode" TEXT NOT NULL DEFAULT 'manual_gates',
    "automationMaxConsecutive" INTEGER NOT NULL DEFAULT 8,
    "createdByUuid" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectWorkflowConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowStatusAgentBinding" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "projectUuid" TEXT NOT NULL,
    "statusUuid" TEXT NOT NULL,
    "primaryAgentUuid" TEXT,
    "primaryAgentInstanceUuid" TEXT,
    "backupAgentUuid" TEXT,
    "backupAgentInstanceUuid" TEXT,
    "instructions" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowStatusAgentBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkflowAutomationCircuit" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "taskUuid" TEXT NOT NULL,
    "consecutiveAutomatedCount" INTEGER NOT NULL DEFAULT 0,
    "pausedAt" TIMESTAMP(3),
    "lastEntryEventKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkflowAutomationCircuit_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "Task" ADD COLUMN "workflowStatusUuid" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowTemplate_uuid_key" ON "WorkflowTemplate"("uuid");
CREATE INDEX "WorkflowTemplate_companyUuid_idx" ON "WorkflowTemplate"("companyUuid");
CREATE UNIQUE INDEX "WorkflowTemplate_companyUuid_isDefault_key" ON "WorkflowTemplate"("companyUuid") WHERE "isDefault" = true;

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowStatus_uuid_key" ON "WorkflowStatus"("uuid");
CREATE UNIQUE INDEX "WorkflowStatus_scopeType_scopeUuid_key_key" ON "WorkflowStatus"("scopeType", "scopeUuid", "key");
CREATE INDEX "WorkflowStatus_companyUuid_idx" ON "WorkflowStatus"("companyUuid");
CREATE INDEX "WorkflowStatus_scopeType_scopeUuid_idx" ON "WorkflowStatus"("scopeType", "scopeUuid");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowTransition_uuid_key" ON "WorkflowTransition"("uuid");
CREATE UNIQUE INDEX "WorkflowTransition_scopeType_scopeUuid_fromStatusUuid_toSta" ON "WorkflowTransition"("scopeType", "scopeUuid", "fromStatusUuid", "toStatusUuid");
CREATE INDEX "WorkflowTransition_companyUuid_idx" ON "WorkflowTransition"("companyUuid");
CREATE INDEX "WorkflowTransition_scopeType_scopeUuid_idx" ON "WorkflowTransition"("scopeType", "scopeUuid");
CREATE INDEX "WorkflowTransition_fromStatusUuid_idx" ON "WorkflowTransition"("fromStatusUuid");
CREATE INDEX "WorkflowTransition_toStatusUuid_idx" ON "WorkflowTransition"("toStatusUuid");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectWorkflowConfig_uuid_key" ON "ProjectWorkflowConfig"("uuid");
CREATE UNIQUE INDEX "ProjectWorkflowConfig_projectUuid_key" ON "ProjectWorkflowConfig"("projectUuid");
CREATE INDEX "ProjectWorkflowConfig_companyUuid_idx" ON "ProjectWorkflowConfig"("companyUuid");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowStatusAgentBinding_uuid_key" ON "WorkflowStatusAgentBinding"("uuid");
CREATE UNIQUE INDEX "WorkflowStatusAgentBinding_projectUuid_statusUuid_key" ON "WorkflowStatusAgentBinding"("projectUuid", "statusUuid");
CREATE INDEX "WorkflowStatusAgentBinding_companyUuid_idx" ON "WorkflowStatusAgentBinding"("companyUuid");
CREATE INDEX "WorkflowStatusAgentBinding_statusUuid_idx" ON "WorkflowStatusAgentBinding"("statusUuid");

-- CreateIndex
CREATE UNIQUE INDEX "WorkflowAutomationCircuit_uuid_key" ON "WorkflowAutomationCircuit"("uuid");
CREATE UNIQUE INDEX "WorkflowAutomationCircuit_taskUuid_key" ON "WorkflowAutomationCircuit"("taskUuid");
CREATE INDEX "WorkflowAutomationCircuit_companyUuid_idx" ON "WorkflowAutomationCircuit"("companyUuid");

-- CreateIndex
CREATE INDEX "Task_workflowStatusUuid_idx" ON "Task"("workflowStatusUuid");

-- ===== Seed: one default template per existing company =====
-- Deterministic UUID helper (md5 hex reformatted as a UUID string).
CREATE OR REPLACE FUNCTION pg_temp.wf_uuid(seed TEXT) RETURNS TEXT AS $$
    SELECT substr(md5(seed), 1, 8)  || '-' ||
           substr(md5(seed), 9, 4)  || '-' ||
           substr(md5(seed), 13, 4) || '-' ||
           substr(md5(seed), 17, 4) || '-' ||
           substr(md5(seed), 21, 12);
$$ LANGUAGE SQL IMMUTABLE;

INSERT INTO "WorkflowTemplate"
    ("uuid", "companyUuid", "name", "description", "isDefault", "revision", "createdAt", "updatedAt")
SELECT
    pg_temp.wf_uuid('workflow-template:' || c."uuid"),
    c."uuid",
    'Default Workflow',
    'System-seeded default workflow matching the original four-column board.',
    true,
    1,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Company" c
WHERE NOT EXISTS (
    SELECT 1 FROM "WorkflowTemplate" wt
    WHERE wt."companyUuid" = c."uuid" AND wt."isDefault" = true
);

-- ===== Seed: four statuses per company template =====
-- todo -> initial, preserves open/assigned through enterCoreStatus=null.
-- done -> terminal. Rows are isSystemSeeded to protect against destructive
-- deletion without an explicit migration target.
INSERT INTO "WorkflowStatus"
    ("uuid", "companyUuid", "scopeType", "scopeUuid", "key", "label", "color",
     "sortOrder", "lifecycleCategory", "enterCoreStatus",
     "isInitial", "isTerminal", "isSystemSeeded", "createdAt", "updatedAt")
SELECT
    pg_temp.wf_uuid('workflow-status:' || wt."companyUuid" || ':' || s."key"),
    wt."companyUuid",
    'template',
    wt."uuid",
    s."key",
    s."label",
    s."color",
    s."sortOrder",
    s."lifecycleCategory",
    NULL,
    s."isInitial",
    s."isTerminal",
    true,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "WorkflowTemplate" wt
JOIN (VALUES
    ('todo',       'To Do',      '#6B7280', 0, 'todo',         true,  false),
    ('in_progress','In Progress','#2563EB', 1, 'in_progress',  false, false),
    ('to_verify',  'To Verify',  '#D97706', 2, 'verification', false, false),
    ('done',       'Done',       '#16A34A', 3, 'done',         false, true)
) AS s("key", "label", "color", "sortOrder", "lifecycleCategory", "isInitial", "isTerminal")
  ON true
WHERE wt."isDefault" = true
  AND NOT EXISTS (
    SELECT 1 FROM "WorkflowStatus" ws
    WHERE ws."scopeType" = 'template' AND ws."scopeUuid" = wt."uuid" AND ws."key" = s."key"
);

-- ===== Seed: transitions matching the original drag/drop behavior =====
INSERT INTO "WorkflowTransition"
    ("uuid", "companyUuid", "scopeType", "scopeUuid", "key", "label",
     "fromStatusUuid", "toStatusUuid", "sortOrder", "automationPolicy",
     "createdAt", "updatedAt")
SELECT
    pg_temp.wf_uuid('workflow-transition:' || wt."companyUuid" || ':' || t."key"),
    wt."companyUuid",
    'template',
    wt."uuid",
    t."key",
    t."label",
    pg_temp.wf_uuid('workflow-status:' || wt."companyUuid" || ':' || t."fromKey"),
    pg_temp.wf_uuid('workflow-status:' || wt."companyUuid" || ':' || t."toKey"),
    t."sortOrder",
    'inherit',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "WorkflowTemplate" wt
JOIN (VALUES
    ('start',   'Start',    'todo',      'in_progress', 0),
    ('submit',  'Submit',   'in_progress','to_verify',  0),
    ('verify',  'Verify',   'to_verify', 'done',        0),
    ('reopen',  'Reopen',   'to_verify', 'in_progress', 1)
) AS t("key", "label", "fromKey", "toKey", "sortOrder")
  ON true
WHERE wt."isDefault" = true
  AND NOT EXISTS (
    SELECT 1 FROM "WorkflowTransition" wtr
    WHERE wtr."scopeType" = 'template' AND wtr."scopeUuid" = wt."uuid"
      AND wtr."fromStatusUuid" = pg_temp.wf_uuid('workflow-status:' || wt."companyUuid" || ':' || t."fromKey")
      AND wtr."toStatusUuid"   = pg_temp.wf_uuid('workflow-status:' || wt."companyUuid" || ':' || t."toKey")
);

-- ===== Seed: inherit-mode config for every existing project =====
INSERT INTO "ProjectWorkflowConfig"
    ("uuid", "companyUuid", "projectUuid", "templateUuid", "mode",
     "automationMode", "automationMaxConsecutive", "createdAt", "updatedAt")
SELECT
    pg_temp.wf_uuid('workflow-config:' || p."uuid"),
    p."companyUuid",
    p."uuid",
    pg_temp.wf_uuid('workflow-template:' || p."companyUuid"),
    'inherit',
    'manual_gates',
    8,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "Project" p
WHERE NOT EXISTS (
    SELECT 1 FROM "ProjectWorkflowConfig" pwc WHERE pwc."projectUuid" = p."uuid"
);

-- ===== Backfill: map existing core lifecycle state onto workflow statuses =====
-- open/assigned -> todo, in_progress -> in_progress, to_verify -> to_verify,
-- done/closed -> done. Task.status is never modified.
UPDATE "Task" tk
SET "workflowStatusUuid" = pg_temp.wf_uuid(
    'workflow-status:' || tk."companyUuid" || ':' ||
    CASE
        WHEN tk."status" IN ('open', 'assigned') THEN 'todo'
        WHEN tk."status" = 'in_progress' THEN 'in_progress'
        WHEN tk."status" = 'to_verify' THEN 'to_verify'
        ELSE 'done'
    END
)
WHERE tk."workflowStatusUuid" IS NULL;
