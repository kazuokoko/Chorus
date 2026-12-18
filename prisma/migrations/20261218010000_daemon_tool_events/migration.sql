-- Daemon tool-event log: one row per (turn, callId) capturing tool name, redacted +
-- 64 KiB-capped input/output, and status. Additive and application-trimmed, exactly
-- like DaemonTranscriptMessage: no existing table/row changes and no data-mutating
-- backfill. `relationMode = "prisma"` means no DB foreign key is emitted here.
--
-- `seq` is a per-turn counter shared with DaemonTranscriptMessage (the service reads
-- the max from both tables) so both event kinds form one ordered timeline.

-- CreateTable
CREATE TABLE "DaemonToolEvent" (
    "id" SERIAL NOT NULL,
    "uuid" TEXT NOT NULL,
    "turnUuid" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "input" TEXT,
    "output" TEXT,
    "status" TEXT NOT NULL DEFAULT 'running',
    "seq" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DaemonToolEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DaemonToolEvent_uuid_key" ON "DaemonToolEvent"("uuid");

-- CreateIndex
CREATE UNIQUE INDEX "DaemonToolEvent_turnUuid_callId_key" ON "DaemonToolEvent"("turnUuid", "callId");

-- CreateIndex
CREATE INDEX "DaemonToolEvent_turnUuid_seq_idx" ON "DaemonToolEvent"("turnUuid", "seq");
