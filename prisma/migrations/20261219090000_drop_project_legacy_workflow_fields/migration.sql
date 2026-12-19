-- Destructive removal of the deprecated Project workflow columns. Document-first
-- is always available according to existing permissions; there is no
-- project-level workflow flag or default. Dropped values are only recoverable
-- from a backup taken before this migration runs.
ALTER TABLE "Project"
DROP COLUMN "defaultWorkflowType",
DROP COLUMN "documentFirstEnabled";
