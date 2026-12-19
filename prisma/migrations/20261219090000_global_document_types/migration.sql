-- Convert the custom document type registry from project-scoped to
-- company-scoped. Duplicate keys across projects represent the same logical
-- type after this change, so deterministic metadata is retained from the most
-- recently updated row while the merged row stays enabled when any project had
-- it enabled and keeps the earliest ordering. Document rows store only the type
-- key; because one row per (companyUuid, key) survives, existing documents keep
-- resolving a label instead of losing their registry metadata.

-- Normalize legacy keys before de-duplicating. Application writes already trim
-- and lowercase keys; this guards rows created outside the application.
UPDATE "ProjectDocumentType"
SET "key" = lower(btrim("key"))
WHERE "key" <> lower(btrim("key"));

WITH chosen AS (
    SELECT DISTINCT ON ("companyUuid", "key")
        "id", "companyUuid", "key"
    FROM "ProjectDocumentType"
    ORDER BY "companyUuid", "key", "updatedAt" DESC, "createdAt" DESC, "id" DESC
), aggregated AS (
    SELECT
        "companyUuid",
        "key",
        MIN("sortOrder") AS "sortOrder",
        BOOL_OR("enabled") AS "enabled"
    FROM "ProjectDocumentType"
    GROUP BY "companyUuid", "key"
)
UPDATE "ProjectDocumentType" AS pdt
SET "sortOrder" = aggregated."sortOrder",
    "enabled" = aggregated."enabled"
FROM chosen
JOIN aggregated
  ON aggregated."companyUuid" = chosen."companyUuid"
 AND aggregated."key" = chosen."key"
WHERE pdt."id" = chosen."id";

WITH chosen AS (
    SELECT DISTINCT ON ("companyUuid", "key")
        "id"
    FROM "ProjectDocumentType"
    ORDER BY "companyUuid", "key", "updatedAt" DESC, "createdAt" DESC, "id" DESC
)
DELETE FROM "ProjectDocumentType" AS pdt
WHERE NOT EXISTS (
    SELECT 1 FROM chosen WHERE chosen."id" = pdt."id"
);

-- Drop project-scoped indexes and ownership before recreating company-scoped
-- uniqueness/catalog indexes.
DROP INDEX IF EXISTS "ProjectDocumentType_companyUuid_projectUuid_key_key";
DROP INDEX IF EXISTS "ProjectDocumentType_projectUuid_idx";
DROP INDEX IF EXISTS "ProjectDocumentType_catalog_idx";

ALTER TABLE "ProjectDocumentType" DROP COLUMN "projectUuid";

CREATE UNIQUE INDEX "ProjectDocumentType_companyUuid_key_key"
    ON "ProjectDocumentType"("companyUuid", "key");
CREATE INDEX "ProjectDocumentType_catalog_idx"
    ON "ProjectDocumentType"("companyUuid", "enabled", "sortOrder");
