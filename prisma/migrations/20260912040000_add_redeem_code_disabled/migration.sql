-- AlterTable: allow operators to disable a redeem code without deleting it.
ALTER TABLE "RedeemCode" ADD COLUMN "isDisabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "RedeemCode_isDisabled_idx" ON "RedeemCode"("isDisabled");
