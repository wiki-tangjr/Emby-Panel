-- AlterTable: plan tier metadata required to match the upstream pricing page.
ALTER TABLE "Plan" ADD COLUMN "yearlyPrice" REAL;
ALTER TABLE "Plan" ADD COLUMN "summary" TEXT;
ALTER TABLE "Plan" ADD COLUMN "cnOptimized" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Plan" ADD COLUMN "isFamily" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Plan" ADD COLUMN "memberQuota" INTEGER NOT NULL DEFAULT 0;
