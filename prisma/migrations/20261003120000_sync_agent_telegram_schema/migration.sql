-- Bring databases created by the preceding migrations in line with the agent and
-- Telegram models. The SQLite autoindex on MediaIngestBinding is retained: it
-- enforces the same UNIQUE tuple and cannot be dropped without a table rebuild.
-- Rebuild Ticket/User with foreign keys disabled so existing thread messages,
-- sessions, and upstream ownership records are preserved.
-- CreateTable
CREATE TABLE "TelegramBotSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "chatId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AgentPermissionTemplate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" TEXT NOT NULL DEFAULT '[]',
    "maxDepth" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AgentPermissionGrant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" INTEGER NOT NULL,
    "templateId" TEXT,
    "parentAgentId" INTEGER,
    "permissions" TEXT NOT NULL DEFAULT '[]',
    "maxDepth" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "AgentPermissionGrant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "AgentPermissionGrant_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "AgentPermissionTemplate" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "AgentPermissionGrant_parentAgentId_fkey" FOREIGN KEY ("parentAgentId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AgentWalletEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" INTEGER NOT NULL,
    "actorId" INTEGER,
    "kind" TEXT NOT NULL,
    "amount" REAL NOT NULL DEFAULT 0,
    "trafficDelta" REAL NOT NULL DEFAULT 0,
    "balanceBefore" REAL NOT NULL DEFAULT 0,
    "balanceAfter" REAL NOT NULL DEFAULT 0,
    "trafficBefore" REAL NOT NULL DEFAULT 0,
    "trafficAfter" REAL NOT NULL DEFAULT 0,
    "reference" TEXT,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentWalletEntry_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Ticket" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "reply" TEXT,
    "lastMessageAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "userUnread" BOOLEAN NOT NULL DEFAULT false,
    "adminUnread" BOOLEAN NOT NULL DEFAULT false,
    "closedAt" DATETIME,
    CONSTRAINT "Ticket_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_Ticket" ("adminUnread", "closedAt", "content", "createdAt", "id", "lastMessageAt", "reply", "status", "title", "updatedAt", "userId", "userUnread") SELECT "adminUnread", "closedAt", "content", "createdAt", "id", "lastMessageAt", "reply", "status", "title", "updatedAt", "userId", "userUnread" FROM "Ticket";
DROP TABLE "Ticket";
ALTER TABLE "new_Ticket" RENAME TO "Ticket";
CREATE INDEX "Ticket_userId_idx" ON "Ticket"("userId");
CREATE INDEX "Ticket_status_idx" ON "Ticket"("status");
CREATE INDEX "Ticket_lastMessageAt_idx" ON "Ticket"("lastMessageAt");
CREATE INDEX "Ticket_adminUnread_idx" ON "Ticket"("adminUnread");
CREATE TABLE "new_User" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "username" TEXT NOT NULL,
    "uhdMemberId" TEXT,
    "email" TEXT,
    "role" TEXT NOT NULL DEFAULT 'user',
    "isDisabled" BOOLEAN NOT NULL DEFAULT false,
    "adminRole" TEXT,
    "note" TEXT,
    "planId" INTEGER,
    "balance" REAL NOT NULL DEFAULT 0.0,
    "commissionBalance" REAL NOT NULL DEFAULT 0.0,
    "autoRenew" BOOLEAN NOT NULL DEFAULT false,
    "cancelledAt" DATETIME,
    "trafficUsed" REAL,
    "trafficLimit" REAL,
    "expireDate" DATETIME,
    "inviterId" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "password" TEXT NOT NULL,
    "plainPassword" TEXT,
    "agentDiscount" REAL,
    "commissionRate" REAL,
    "agentPlanPrices" TEXT,
    "telegramId" TEXT,
    "trafficResetDay" INTEGER,
    "activeVideoDeliveryLimit" INTEGER,
    "lastKnownSessionCount" INTEGER,
    "allowDownload" BOOLEAN NOT NULL DEFAULT false,
    "teamName" TEXT,
    "lastSyncAt" DATETIME,
    "sessionsInvalidBefore" DATETIME,
    "totpSecret" TEXT,
    "totpEnabledAt" DATETIME,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "agentTrafficPool" REAL NOT NULL DEFAULT 0,
    "agentTrafficUsed" REAL NOT NULL DEFAULT 0,
    CONSTRAINT "User_inviterId_fkey" FOREIGN KEY ("inviterId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "User_planId_fkey" FOREIGN KEY ("planId") REFERENCES "Plan" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_User" ("activeVideoDeliveryLimit", "adminRole", "agentDiscount", "agentPlanPrices", "allowDownload", "autoRenew", "balance", "cancelledAt", "commissionBalance", "commissionRate", "createdAt", "email", "expireDate", "id", "inviterId", "isDisabled", "lastKnownSessionCount", "note", "password", "plainPassword", "planId", "role", "sessionsInvalidBefore", "teamName", "telegramId", "totpEnabledAt", "totpSecret", "trafficLimit", "trafficResetDay", "trafficUsed", "uhdMemberId", "updatedAt", "username") SELECT "activeVideoDeliveryLimit", "adminRole", "agentDiscount", "agentPlanPrices", "allowDownload", "autoRenew", "balance", "cancelledAt", "commissionBalance", "commissionRate", "createdAt", "email", "expireDate", "id", "inviterId", "isDisabled", "lastKnownSessionCount", "note", "password", "plainPassword", "planId", "role", "sessionsInvalidBefore", "teamName", "telegramId", "totpEnabledAt", "totpSecret", "trafficLimit", "trafficResetDay", "trafficUsed", "uhdMemberId", "updatedAt", "username" FROM "User";
DROP TABLE "User";
ALTER TABLE "new_User" RENAME TO "User";
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");
CREATE INDEX "User_role_idx" ON "User"("role");
CREATE INDEX "User_inviterId_idx" ON "User"("inviterId");
CREATE INDEX "User_planId_idx" ON "User"("planId");
CREATE INDEX "User_uhdMemberId_idx" ON "User"("uhdMemberId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "TelegramBotSession_chatId_key" ON "TelegramBotSession"("chatId");

-- CreateIndex
CREATE INDEX "TelegramBotSession_expiresAt_idx" ON "TelegramBotSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AgentPermissionGrant_agentId_key" ON "AgentPermissionGrant"("agentId");

-- CreateIndex
CREATE INDEX "AgentPermissionGrant_parentAgentId_idx" ON "AgentPermissionGrant"("parentAgentId");

-- CreateIndex
CREATE INDEX "AgentPermissionGrant_status_idx" ON "AgentPermissionGrant"("status");

-- CreateIndex
CREATE INDEX "AgentWalletEntry_agentId_createdAt_idx" ON "AgentWalletEntry"("agentId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentWalletEntry_kind_idx" ON "AgentWalletEntry"("kind");

-- CreateIndex
CREATE INDEX "Document_category_idx" ON "Document"("category");

-- CreateIndex
CREATE INDEX "Document_isVisible_idx" ON "Document"("isVisible");

-- CreateIndex
CREATE INDEX "InviteCode_ownerId_idx" ON "InviteCode"("ownerId");

-- CreateIndex
CREATE INDEX "Notice_type_idx" ON "Notice"("type");

-- CreateIndex
CREATE INDEX "Notice_status_idx" ON "Notice"("status");

-- CreateIndex
CREATE INDEX "Order_userId_idx" ON "Order"("userId");

-- CreateIndex
CREATE INDEX "Order_status_idx" ON "Order"("status");

-- CreateIndex
CREATE INDEX "Order_createdAt_idx" ON "Order"("createdAt");

-- CreateIndex
CREATE INDEX "RedeemCode_usedBy_idx" ON "RedeemCode"("usedBy");

-- CreateIndex
CREATE INDEX "RedeemCode_isUsed_idx" ON "RedeemCode"("isUsed");

