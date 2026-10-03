CREATE TABLE "housekeeping_reports" ("taskId" TEXT PRIMARY KEY, "roomId" TEXT NOT NULL, "phase" TEXT NOT NULL, "occurredAt" TIMESTAMP(3) NOT NULL, "report" JSONB NOT NULL);
CREATE INDEX "housekeeping_reports_roomId_occurredAt_idx" ON "housekeeping_reports"("roomId", "occurredAt");
