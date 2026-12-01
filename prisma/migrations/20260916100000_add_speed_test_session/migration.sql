-- Upstream's /speed mints a server-side session per test and records the
-- browser's report against it. We keep the same shape so a finished test is
-- auditable (who, which line, peak/average, bytes actually served) and so the
-- one-shot `report_token` cannot be replayed.

-- CreateTable
CREATE TABLE "SpeedTestSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "reportToken" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "lineId" TEXT,
    "sizeMib" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'created',
    "peakMbps" REAL,
    "averageMbps" REAL,
    "elapsedMs" INTEGER,
    "sampleCount" INTEGER,
    "serverBytes" INTEGER,
    "ip" TEXT,
    "userAgent" TEXT,
    "reportedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SpeedTestSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "SpeedTestSession_reportToken_key" ON "SpeedTestSession"("reportToken");

-- CreateIndex
CREATE INDEX "SpeedTestSession_userId_createdAt_idx" ON "SpeedTestSession"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "SpeedTestSession_status_createdAt_idx" ON "SpeedTestSession"("status", "createdAt");
