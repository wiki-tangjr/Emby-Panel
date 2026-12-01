-- CreateTable: multi-step security flows (upstream `flow_id` handoff) used by
-- the account security page for password and recovery-channel changes.
CREATE TABLE "SecurityFlow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL,
    "purpose" TEXT NOT NULL,
    "step" TEXT NOT NULL DEFAULT 'identity',
    "channel" TEXT,
    "challengeId" TEXT,
    "codeHash" TEXT,
    "codeAttempts" INTEGER NOT NULL DEFAULT 0,
    "payload" TEXT,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "SecurityFlow_userId_idx" ON "SecurityFlow"("userId");

-- CreateIndex
CREATE INDEX "SecurityFlow_expiresAt_idx" ON "SecurityFlow"("expiresAt");
