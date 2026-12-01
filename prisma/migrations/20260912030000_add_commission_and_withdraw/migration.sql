-- AlterTable: per-user invite commission override (percent).
ALTER TABLE "User" ADD COLUMN "commissionRate" REAL;

-- CreateTable: idempotent invite commission ledger, one row per settled order.
CREATE TABLE "CommissionLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "orderId" INTEGER NOT NULL,
    "inviterId" INTEGER NOT NULL,
    "inviteeId" INTEGER NOT NULL,
    "amount" REAL NOT NULL,
    "rate" REAL NOT NULL,
    "orderAmount" REAL NOT NULL,
    "target" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'settled',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CommissionLog_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CommissionLog_inviteeId_fkey" FOREIGN KEY ("inviteeId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "CommissionLog_orderId_key" ON "CommissionLog"("orderId");
CREATE INDEX "CommissionLog_inviterId_idx" ON "CommissionLog"("inviterId");
CREATE INDEX "CommissionLog_inviteeId_idx" ON "CommissionLog"("inviteeId");
CREATE INDEX "CommissionLog_createdAt_idx" ON "CommissionLog"("createdAt");

-- CreateTable: user-requested payouts of the rebate wallet.
CREATE TABLE "WithdrawRequest" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "amount" REAL NOT NULL,
    "method" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "note" TEXT,
    "handledBy" INTEGER,
    "handledAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "WithdrawRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "WithdrawRequest_userId_idx" ON "WithdrawRequest"("userId");
CREATE INDEX "WithdrawRequest_status_idx" ON "WithdrawRequest"("status");
CREATE INDEX "WithdrawRequest_createdAt_idx" ON "WithdrawRequest"("createdAt");
