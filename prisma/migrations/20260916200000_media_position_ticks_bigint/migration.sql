-- Emby positions are ticks (100 ns units), i.e. seconds * 1e7. A 32-bit INT
-- column overflows at ~214 seconds, so every real title blew up on write
-- (P2023 "Inconsistent column data"). SQLite cannot ALTER a column type, so
-- the table is rebuilt in place; existing rows keep their stored values, which
-- SQLite already holds as 64-bit integers.

PRAGMA foreign_keys=OFF;

-- CreateTable
CREATE TABLE "new_MediaPlaybackState" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL,
    "itemType" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "seasonId" TEXT,
    "positionTicks" BIGINT NOT NULL DEFAULT 0,
    "progressPct" INTEGER NOT NULL DEFAULT 0,
    "durationSec" INTEGER NOT NULL DEFAULT 0,
    "played" BOOLEAN NOT NULL DEFAULT false,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "assetId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MediaPlaybackState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "new_MediaPlaybackState" (
    "id", "userId", "itemType", "itemId", "mediaId", "seasonId",
    "positionTicks", "progressPct", "durationSec", "played", "hidden",
    "assetId", "createdAt", "updatedAt"
) SELECT
    "id", "userId", "itemType", "itemId", "mediaId", "seasonId",
    "positionTicks", "progressPct", "durationSec", "played", "hidden",
    "assetId", "createdAt", "updatedAt"
FROM "MediaPlaybackState";

DROP TABLE "MediaPlaybackState";

ALTER TABLE "new_MediaPlaybackState" RENAME TO "MediaPlaybackState";

-- CreateIndex
CREATE UNIQUE INDEX "MediaPlaybackState_userId_itemType_itemId_key" ON "MediaPlaybackState"("userId", "itemType", "itemId");

-- CreateIndex
CREATE INDEX "MediaPlaybackState_userId_mediaId_idx" ON "MediaPlaybackState"("userId", "mediaId");

-- CreateIndex
CREATE INDEX "MediaPlaybackState_userId_updatedAt_idx" ON "MediaPlaybackState"("userId", "updatedAt");

PRAGMA foreign_keys=ON;
