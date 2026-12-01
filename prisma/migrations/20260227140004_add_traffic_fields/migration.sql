-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_User" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "username" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "email" TEXT,
    "balance" REAL NOT NULL DEFAULT 0.0,
    "role" TEXT NOT NULL DEFAULT 'user',
    "agentCommissionRate" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "uhdMemberId" TEXT,
    "inviterId" INTEGER,
    "telegramId" TEXT,
    "plainPassword" TEXT,
    "expireDate" DATETIME,
    "trafficResetDay" INTEGER,
    "trafficUsed" REAL,
    "trafficLimit" REAL,
    "status" INTEGER NOT NULL DEFAULT 1,
    CONSTRAINT "User_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_User" ("agentCommissionRate", "balance", "createdAt", "email", "expireDate", "id", "inviterId", "password", "plainPassword", "role", "telegramId", "trafficResetDay", "uhdMemberId", "updatedAt", "username") SELECT "agentCommissionRate", "balance", "createdAt", "email", "expireDate", "id", "inviterId", "password", "plainPassword", "role", "telegramId", "trafficResetDay", "uhdMemberId", "updatedAt", "username" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
