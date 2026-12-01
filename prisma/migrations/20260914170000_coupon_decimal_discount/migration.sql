-- Upstream lets an admin type a fractional discount percent (step 0.01, e.g.
-- 25.5 means 打 74.5 折). SQLite has no ALTER COLUMN, so rebuild both tables.
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

-- RedefineTables
CREATE TABLE "new_Coupon" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "code" TEXT NOT NULL,
    "discountPercent" REAL NOT NULL DEFAULT 100,
    "totalCount" INTEGER NOT NULL DEFAULT 100,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "applicablePlanIds" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Coupon" ("applicablePlanIds", "code", "createdAt", "discountPercent", "id", "isActive", "totalCount", "updatedAt", "usedCount")
SELECT "applicablePlanIds", "code", "createdAt", "discountPercent", "id", "isActive", "totalCount", "updatedAt", "usedCount" FROM "Coupon";
DROP TABLE "Coupon";
ALTER TABLE "new_Coupon" RENAME TO "Coupon";
CREATE UNIQUE INDEX "Coupon_code_key" ON "Coupon"("code");
CREATE INDEX "Coupon_isActive_idx" ON "Coupon"("isActive");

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
    CONSTRAINT "CouponUsage_couponId_fkey" FOREIGN KEY ("couponId") REFERENCES "Coupon" ("id") ON DELETE CASCADE ON UPDATE CASCADE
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
