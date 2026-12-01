-- CreateTable
CREATE TABLE "TrafficLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "used" REAL NOT NULL,
    "date" DATETIME NOT NULL,
    "hour" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TrafficLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RedeemCode" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "code" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "value" REAL NOT NULL,
    "isUsed" BOOLEAN NOT NULL DEFAULT false,
    "usedBy" INTEGER,
    "usedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RedeemCode_usedBy_fkey" FOREIGN KEY ("usedBy") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_User" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "username" TEXT NOT NULL,
    "uhdMemberId" TEXT,
    "email" TEXT,
    "role" TEXT NOT NULL DEFAULT 'user',
    "note" TEXT,
    "planId" INTEGER,
    "balance" REAL NOT NULL DEFAULT 0.0,
    "commissionBalance" REAL NOT NULL DEFAULT 0.0,
    "trafficUsed" REAL,
    "trafficLimit" REAL,
    "expireDate" DATETIME,
    "inviterId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "password" TEXT NOT NULL,
    "plainPassword" TEXT,
    "agentDiscount" REAL,
    "agentPlanPrices" TEXT,
    "telegramId" TEXT,
    "trafficResetDay" INTEGER,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "User_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "User_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_User" ("agentDiscount", "agentPlanPrices", "balance", "createdAt", "email", "expireDate", "id", "inviterId", "password", "plainPassword", "role", "telegramId", "trafficLimit", "trafficResetDay", "trafficUsed", "uhdMemberId", "updatedAt", "username") SELECT "agentDiscount", "agentPlanPrices", "balance", "createdAt", "email", "expireDate", "id", "inviterId", "password", "plainPassword", "role", "telegramId", "trafficLimit", "trafficResetDay", "trafficUsed", "uhdMemberId", "updatedAt", "username" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "TrafficLog_date_idx" ON "TrafficLog"("date");

-- CreateIndex
CREATE UNIQUE INDEX "TrafficLog_userId_date_hour_key" ON "TrafficLog"("userId", "date", "hour");

-- CreateIndex
CREATE UNIQUE INDEX "RedeemCode_code_key" ON "RedeemCode"("code");
