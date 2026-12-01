-- Passkey (WebAuthn) credentials, the ceremony table that hands a challenge to
-- the browser, and the sensitive-operation audit trail.
--
-- Upstream's security page keeps at most five Passkeys per account and offers a
-- "恢复删除" escape hatch when the authenticator itself is lost: that path
-- revokes every web and media session, which is why the credential row is
-- separable from `Session`. `SecurityEvent` exists because upstream's admin
-- emergency panel requires a written reason for each action
-- (「必填，将写入安全事件」) and our self-service flows record the same rows.

-- CreateTable
CREATE TABLE "Passkey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "publicKey" TEXT NOT NULL,
    "counter" INTEGER NOT NULL DEFAULT 0,
    "transports" TEXT,
    "aaguid" TEXT,
    "deviceType" TEXT,
    "backedUp" BOOLEAN NOT NULL DEFAULT false,
    "lastUsedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Passkey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "WebAuthnCeremony" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER,
    "kind" TEXT NOT NULL,
    "challenge" TEXT NOT NULL,
    "purpose" TEXT,
    "passkeyId" TEXT,
    "payload" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SecurityEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL,
    "actorId" INTEGER,
    "actorKind" TEXT NOT NULL DEFAULT 'self',
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "detail" TEXT,
    "ip" TEXT,
    "userAgent" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "Passkey_credentialId_key" ON "Passkey"("credentialId");

-- CreateIndex
CREATE INDEX "Passkey_userId_idx" ON "Passkey"("userId");

-- CreateIndex
CREATE INDEX "WebAuthnCeremony_userId_kind_idx" ON "WebAuthnCeremony"("userId", "kind");

-- CreateIndex
CREATE INDEX "WebAuthnCeremony_expiresAt_idx" ON "WebAuthnCeremony"("expiresAt");

-- CreateIndex
CREATE INDEX "SecurityEvent_userId_createdAt_idx" ON "SecurityEvent"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "SecurityEvent_action_idx" ON "SecurityEvent"("action");

