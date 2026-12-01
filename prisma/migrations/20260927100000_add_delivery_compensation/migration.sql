-- Keep compensation state separate from delivery state so a confirmed remote
-- failure can be rolled back locally without replaying the upstream mutation.
ALTER TABLE "UpstreamDeliveryTask" ADD COLUMN "compensationStatus" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "UpstreamDeliveryTask" ADD COLUMN "compensationNote" TEXT;
ALTER TABLE "UpstreamDeliveryTask" ADD COLUMN "compensatedAt" DATETIME;

CREATE INDEX "UpstreamDeliveryTask_compensationStatus_updatedAt_idx"
ON "UpstreamDeliveryTask"("compensationStatus", "updatedAt");
