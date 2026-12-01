-- Coupon redemption history is the audit trail for who used which code on which order.
-- Keep usage rows when a coupon is hard-deleted; the API returns 409 for used codes.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_CouponUsage" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "couponId" INTEGER NOT NULL,
    "couponCode" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "userName" TEXT NOT NULL,
    "orderId" INTEGER,
    "originalAmount" REAL NOT NULL DEFAULT 0,
    "discountPercent" REAL NOT NULL DEFAULT 100,
    "discountAmount" REAL NOT NULL DEFAULT 0,
    "payableAmount" REAL NOT NULL DEFAULT 0,
    "planId" INTEGER,
    "planName" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CouponUsage_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "Coupon" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_CouponUsage" ("couponCode", "couponId", "createdAt", "discountAmount", "discountPercent", "id", "orderId", "originalAmount", "payableAmount", "planId", "planName", "userId", "userName")
SELECT "couponCode", "couponId", "createdAt", "discountAmount", "discountPercent", "id", "orderId", "originalAmount", "payableAmount", "planId", "planName", "userId", "userName" FROM "CouponUsage";
DROP TABLE "CouponUsage";
ALTER TABLE "new_CouponUsage" RENAME TO "CouponUsage";
CREATE INDEX "CouponUsage_couponId_idx" ON "CouponUsage"("couponId");
CREATE INDEX "CouponUsage_userId_idx" ON "CouponUsage"("userId");
CREATE INDEX "CouponUsage_orderId_idx" ON "CouponUsage"("orderId");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
