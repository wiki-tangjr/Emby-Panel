CREATE TABLE "MediaIngestBinding" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sourceKey" TEXT NOT NULL,
    "remoteType" TEXT NOT NULL,
    "remoteId" TEXT NOT NULL,
    "localId" TEXT NOT NULL,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MediaIngestBinding_sourceKey_remoteType_remoteId_key" UNIQUE ("sourceKey", "remoteType", "remoteId")
);
CREATE INDEX "MediaIngestBinding_sourceKey_remoteType_lastSeenAt_idx" ON "MediaIngestBinding"("sourceKey", "remoteType", "lastSeenAt");
CREATE INDEX "MediaIngestBinding_localId_idx" ON "MediaIngestBinding"("localId");
