-- Telegram recovery-channel binding, mirroring upstream's bind-link handoff:
-- the web wizard proves identity + recovery email, then issues a one-time token
-- carried in the `https://t.me/<bot>?start=bind<token>` deep link. Only the
-- SHA-256 digest is stored, so neither the database nor the Bot webhook can
-- recover the plaintext token.

-- CreateTable
CREATE TABLE "TelegramBindToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "chatId" TEXT,
    "consumedAt" DATETIME,
    "expiresAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "TelegramBindToken_tokenHash_key" ON "TelegramBindToken"("tokenHash");

-- CreateIndex
CREATE INDEX "TelegramBindToken_userId_idx" ON "TelegramBindToken"("userId");

-- CreateIndex
CREATE INDEX "TelegramBindToken_expiresAt_idx" ON "TelegramBindToken"("expiresAt");
