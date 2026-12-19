-- Project-scoped custom document type registry (additive; Document.type remains
-- a plain string so existing rows need no data migration). `relationMode =
-- "prisma"` means relations are application-level; no DB foreign keys here.

-- CreateTable
CREATE TABLE "ProjectDocumentType" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "companyUuid" TEXT NOT NULL,
    "projectUuid" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "color" TEXT,
    "icon" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdByUuid" TEXT NOT NULL,
    "updatedByUuid" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectDocumentType_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ProjectDocumentType_uuid_key" ON "ProjectDocumentType"("uuid");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectDocumentType_companyUuid_projectUuid_key_key" ON "ProjectDocumentType"("companyUuid", "projectUuid", "key");

-- CreateIndex
CREATE INDEX "ProjectDocumentType_catalog_idx" ON "ProjectDocumentType"("companyUuid", "projectUuid", "enabled", "sortOrder");

-- CreateIndex
CREATE INDEX "ProjectDocumentType_projectUuid_idx" ON "ProjectDocumentType"("projectUuid");
