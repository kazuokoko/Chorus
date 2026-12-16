CREATE TABLE "ProjectAssignedAgentTeam" (
  "uuid" TEXT NOT NULL,
  "companyUuid" TEXT NOT NULL,
  "projectUuid" TEXT NOT NULL,
  "teamUuid" TEXT NOT NULL,
  "ownerUuid" TEXT NOT NULL,
  "assignedByUuid" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectAssignedAgentTeam_pkey" PRIMARY KEY ("uuid")
);

CREATE UNIQUE INDEX "ProjectAssignedAgentTeam_projectUuid_teamUuid_key" ON "ProjectAssignedAgentTeam"("projectUuid", "teamUuid");
CREATE INDEX "ProjectAssignedAgentTeam_companyUuid_projectUuid_idx" ON "ProjectAssignedAgentTeam"("companyUuid", "projectUuid");
CREATE INDEX "ProjectAssignedAgentTeam_companyUuid_teamUuid_idx" ON "ProjectAssignedAgentTeam"("companyUuid", "teamUuid");
CREATE INDEX "ProjectAssignedAgentTeam_ownerUuid_idx" ON "ProjectAssignedAgentTeam"("ownerUuid");
