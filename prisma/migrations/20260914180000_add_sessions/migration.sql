-- Upstream's /user/security "活跃会话" card lists browser sessions, media client
-- sessions and platform API keys in one place, with per-row rename / lock /
-- revoke. A single table backs all three, distinguished by credentialType.

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL,
    "credentialType" TEXT NOT NULL DEFAULT 'platform',
    "deviceName" TEXT,
    "ip" TEXT,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "tokenHash" TEXT,
    "lastActiveAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_credentialType_idx" ON "Session"("userId", "credentialType");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");
