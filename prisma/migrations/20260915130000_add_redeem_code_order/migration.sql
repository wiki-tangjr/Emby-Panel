-- Upstream's 兑换记录 table shows a 「关联流水 ID」 column (`fund_transaction_id`).
-- Redeeming a code already creates an `activation` Order whose `details` JSON
-- carries the code, so the ledger row exists - it just was never linked back to
-- the RedeemCode. This column makes that link explicit and filterable.

-- AlterTable
ALTER TABLE "RedeemCode" ADD COLUMN "orderId" INTEGER;

-- CreateIndex
CREATE INDEX "RedeemCode_orderId_idx" ON "RedeemCode"("orderId");

-- Backfill: adopt the newest activation order carrying the same code, so
-- redemptions made before this column still show their 关联流水 ID.
UPDATE "RedeemCode"
SET "orderId" = (
    SELECT "o"."id"
    FROM "Order" AS "o"
    WHERE "o"."type" = 'activation'
      AND "o"."userId" = "RedeemCode"."usedBy"
      AND json_extract("o"."details", '$.code') = "RedeemCode"."code"
    ORDER BY "o"."id" DESC
    LIMIT 1
)
WHERE "RedeemCode"."isUsed" = 1
  AND "RedeemCode"."orderId" IS NULL;
