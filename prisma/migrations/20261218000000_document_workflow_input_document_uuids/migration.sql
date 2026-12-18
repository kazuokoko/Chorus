-- Additive multi-document bundle inputs for document-first runs.
-- Primary document remains `DocumentWorkflowRun.documentUuid`; additional
-- attached documents are referenced by UUID list. Legacy runs default to [].
ALTER TABLE "DocumentWorkflowRun" ADD COLUMN "inputDocumentUuids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
