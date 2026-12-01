-- CreateTable: two-step account recovery challenge (upstream `challenge_id`).
-- The emailed code is stored hashed and `userId` stays null when no account
-- matches, so responses never reveal whether an account exists.
CREATE TABLE "RecoveryChallenge" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "userId" INTEGER,
    "codeHash" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "RecoveryChallenge_expiresAt_idx" ON "RecoveryChallenge"("expiresAt");

-- CreateIndex
CREATE INDEX "RecoveryChallenge_email_idx" ON "RecoveryChallenge"("email");
