/*
  Warnings:

  - You are about to drop the column `agentCommissionRate` on the `User` table. All the data in the column will be lost.

*/
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Plan" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT NOT NULL,
    "price" REAL NOT NULL,
    "cycle" TEXT NOT NULL,
    "duration" INTEGER NOT NULL DEFAULT 30,
    "traffic" INTEGER NOT NULL DEFAULT 0,
    "features" TEXT NOT NULL,
    "isPopular" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Plan" ("createdAt", "cycle", "features", "id", "isActive", "isPopular", "name", "price", "sortOrder", "updatedAt") SELECT "createdAt", "cycle", "features", "id", "isActive", "isPopular", "name", "price", "sortOrder", "updatedAt" FROM "Plan";
DROP TABLE "Plan";
ALTER TABLE "new_Plan" RENAME TO "Plan";
CREATE TABLE "new_User" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "username" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "email" TEXT,
    "balance" REAL NOT NULL DEFAULT 0.0,
    "role" TEXT NOT NULL DEFAULT 'user',
    "agentDiscount" REAL,
    "agentPlanPrices" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "uhdMemberId" TEXT,
    "inviterId" INTEGER,
    "telegramId" TEXT,
    "plainPassword" TEXT,
    "expireDate" DATETIME,
    "trafficResetDay" INTEGER,
    "trafficLimit" REAL,
    "trafficUsed" REAL,
    CONSTRAINT "User_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_User" ("balance", "createdAt", "email", "expireDate", "id", "inviterId", "password", "plainPassword", "role", "telegramId", "trafficLimit", "trafficResetDay", "trafficUsed", "uhdMemberId", "updatedAt", "username") SELECT "balance", "createdAt", "email", "expireDate", "id", "inviterId", "password", "plainPassword", "role", "telegramId", "trafficLimit", "trafficResetDay", "trafficUsed", "uhdMemberId", "updatedAt", "username" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
