-- Additive foundation for document-first workflows (tech design §4 / §10).
-- Everything here is additive: no existing idea-first table or row changes
-- semantics. `relationMode = "prisma"` keeps relations application-level, so the
-- two new tables carry no DB foreign keys.

-- AlterTable
ALTER TABLE "Document" ADD COLUMN     "sourceType" TEXT NOT NULL DEFAULT 'internal',
ADD COLUMN     "sourceMetadata" JSONB;

-- AlterTable
ALTER TABLE "Proposal" ADD COLUMN     "workflowType" TEXT NOT NULL DEFAULT 'idea_first',
ADD COLUMN     "documentWorkflowRunUuid" TEXT;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "defaultWorkflowType" TEXT NOT NULL DEFAULT 'idea_first',
ADD COLUMN     "documentFirstEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
-- `targetType` ships with the idea default; `targetUuid` is added nullable first
-- so legacy rows can be backfilled, then tightened to NOT NULL.
ALTER TABLE "ElaborationRound" ADD COLUMN     "targetType" TEXT NOT NULL DEFAULT 'idea',
ADD COLUMN     "targetUuid" TEXT;

-- Backfill every legacy ElaborationRound row to target the idea it already
-- referenced (idea-first mirror), preserving the original ideaUuid value.
UPDATE "ElaborationRound" SET "targetUuid" = "ideaUuid" WHERE "targetUuid" IS NULL;

-- ideaUuid becomes nullable (document_workflow_run rounds have no idea), while
-- targetUuid is now required for every new row.
ALTER TABLE "ElaborationRound" ALTER COLUMN "ideaUuid" DROP NOT NULL;
ALTER TABLE "ElaborationRound" ALTER COLUMN "targetUuid" SET NOT NULL;

-- CreateTable
CREATE TABLE "DocumentVersion" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "projectUuid" TEXT NOT NULL,
    "documentUuid" TEXT NOT NULL,
    "documentTitle" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "content" TEXT,
    "contentHash" TEXT NOT NULL,
    "snapshotReason" TEXT NOT NULL,
    "createdByType" TEXT NOT NULL,
    "createdByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DocumentVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DocumentWorkflowRun" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "projectUuid" TEXT NOT NULL,
    "documentUuid" TEXT NOT NULL,
    "workflowType" TEXT NOT NULL DEFAULT 'document_first',
    "status" TEXT NOT NULL DEFAULT 'surveying',
    "surveyScope" TEXT NOT NULL,
    "repoScanConfig" JSONB,
    "assigneeType" TEXT NOT NULL,
    "assigneeUuid" TEXT NOT NULL,
    "cwdSource" TEXT,
    "cwdHost" TEXT,
    "runtimeCwd" TEXT,
    "inputDocumentVersion" INTEGER NOT NULL,
    "inputDocumentVersionUuid" TEXT NOT NULL,
    "inputContentHash" TEXT NOT NULL,
    "normalizedDocumentVersion" INTEGER,
    "normalizedDocumentVersionUuid" TEXT,
    "surveyFindings" JSONB,
    "surveyReport" TEXT,
    "repoSnapshot" JSONB,
    "proposalUuid" TEXT,
    "surveyReviewedByUuid" TEXT,
    "surveyReviewedAt" TIMESTAMP(3),
    "surveyReviewNote" TEXT,
    "revisionCount" INTEGER NOT NULL DEFAULT 0,
    "failureReason" TEXT,
    "cancelledByUuid" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "createdByType" TEXT NOT NULL,
    "createdByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocumentWorkflowRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DocumentVersion_uuid_key" ON "DocumentVersion"("uuid");
CREATE INDEX "DocumentVersion_companyUuid_projectUuid_idx" ON "DocumentVersion"("companyUuid", "projectUuid");
CREATE INDEX "DocumentVersion_projectUuid_idx" ON "DocumentVersion"("projectUuid");
CREATE INDEX "DocumentVersion_documentUuid_version_idx" ON "DocumentVersion"("documentUuid", "version");
CREATE INDEX "DocumentVersion_documentUuid_snapshotReason_idx" ON "DocumentVersion"("documentUuid", "snapshotReason");

-- CreateIndex
CREATE UNIQUE INDEX "DocumentWorkflowRun_uuid_key" ON "DocumentWorkflowRun"("uuid");
CREATE INDEX "DocumentWorkflowRun_companyUuid_projectUuid_idx" ON "DocumentWorkflowRun"("companyUuid", "projectUuid");
CREATE INDEX "DocumentWorkflowRun_projectUuid_idx" ON "DocumentWorkflowRun"("projectUuid");
CREATE INDEX "DocumentWorkflowRun_companyUuid_documentUuid_status_idx" ON "DocumentWorkflowRun"("companyUuid", "documentUuid", "status");
CREATE INDEX "DocumentWorkflowRun_proposalUuid_idx" ON "DocumentWorkflowRun"("proposalUuid");
CREATE INDEX "DocumentWorkflowRun_assigneeUuid_idx" ON "DocumentWorkflowRun"("assigneeUuid");

-- CreateIndex
CREATE INDEX "Proposal_documentWorkflowRunUuid_idx" ON "Proposal"("documentWorkflowRunUuid");

-- CreateIndex
CREATE INDEX "ElaborationRound_targetType_targetUuid_idx" ON "ElaborationRound"("targetType", "targetUuid");

-- Raw-SQL partial unique index (Prisma schema cannot express a partial index):
-- at most ONE non-terminal run may exist per (project, document). Terminal runs
-- (done/cancelled) are excluded, so a finished run never blocks a new run.
-- Non-terminal statuses match the state machine (§5): surveying, clarifying,
-- survey_review, planning, proposal_review, implementing, verifying.
CREATE UNIQUE INDEX "document_workflow_run_one_active" ON "DocumentWorkflowRun" ("projectUuid", "documentUuid") WHERE "status" IN ('surveying', 'clarifying', 'survey_review', 'planning', 'proposal_review', 'implementing', 'verifying');
