-- Standalone verification codes for logged-in sensitive actions, mirroring
-- upstream's POST /users/me/security/recovery-channel-challenges.
--
-- The passkey removal dialog asks for a fresh code (purpose `passkey_unbind`,
-- or `passkey_recovery` on the "Passkey 已丢失" branch) independently of the
-- security-flow wizard, so it cannot reuse `SecurityFlow.codeHash`; and
-- `RecoveryChallenge` is keyed by username+email and belongs to the
-- forgot-password path only. Codes are stored hashed and single-use.

-- CreateTable
CREATE TABLE "SecurityChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL,
    "channel" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "SecurityChallenge_userId_purpose_idx" ON "SecurityChallenge"("userId", "purpose");

-- CreateIndex
CREATE INDEX "SecurityChallenge_expiresAt_idx" ON "SecurityChallenge"("expiresAt");
