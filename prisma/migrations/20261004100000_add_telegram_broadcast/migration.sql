-- Durable white-label Telegram release broadcast ledger.
CREATE TABLE "TelegramBroadcastDelivery" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "releaseKey" TEXT NOT NULL,
    "targetKey" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "threadId" INTEGER,
    "targetLabel" TEXT,
    "title" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "photoUrl" TEXT,
    "releaseJson" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME,
    "lockedUntil" DATETIME,
    "lastError" TEXT,
    "sentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "TelegramBroadcastDelivery_releaseKey_targetKey_key"
  ON "TelegramBroadcastDelivery"("releaseKey", "targetKey");
CREATE INDEX "TelegramBroadcastDelivery_status_nextAttemptAt_idx"
  ON "TelegramBroadcastDelivery"("status", "nextAttemptAt");
CREATE INDEX "TelegramBroadcastDelivery_releaseKey_idx"
  ON "TelegramBroadcastDelivery"("releaseKey");
CREATE INDEX "TelegramBroadcastDelivery_createdAt_idx"
  ON "TelegramBroadcastDelivery"("createdAt");
