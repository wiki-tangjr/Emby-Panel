-- CreateTable: outbound reminder audit trail (who was reminded, channel, result).
-- Also used to de-duplicate repeated expiry reminders inside a quiet window.
CREATE TABLE "NotifyLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "template" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "target" TEXT,
    "subject" TEXT,
    "content" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'sent',
    "message" TEXT,
    "sentBy" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "NotifyLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "NotifyLog_userId_idx" ON "NotifyLog"("userId");
CREATE INDEX "NotifyLog_template_idx" ON "NotifyLog"("template");
CREATE INDEX "NotifyLog_status_idx" ON "NotifyLog"("status");
CREATE INDEX "NotifyLog_createdAt_idx" ON "NotifyLog"("createdAt");
