-- Media user state moves from localStorage onto the account, mirroring
-- upstream's /api/v1/stream/me/* and /api/v1/stream/playback/* contract.
-- Because upstream does not retain customer data for us, these rows are part
-- of the dataset the backup mechanism has to keep.

-- CreateTable
CREATE TABLE "MediaFavorite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL,
    "itemType" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MediaFavorite_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MediaPlaybackState" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" INTEGER NOT NULL,
    "itemType" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "mediaId" TEXT NOT NULL,
    "seasonId" TEXT,
    "positionTicks" INTEGER NOT NULL DEFAULT 0,
    "progressPct" INTEGER NOT NULL DEFAULT 0,
    "durationSec" INTEGER NOT NULL DEFAULT 0,
    "played" BOOLEAN NOT NULL DEFAULT false,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "assetId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MediaPlaybackState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "MediaFavorite_userId_itemType_itemId_key" ON "MediaFavorite"("userId", "itemType", "itemId");

-- CreateIndex
CREATE INDEX "MediaFavorite_userId_itemType_createdAt_idx" ON "MediaFavorite"("userId", "itemType", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MediaPlaybackState_userId_itemType_itemId_key" ON "MediaPlaybackState"("userId", "itemType", "itemId");

-- CreateIndex
CREATE INDEX "MediaPlaybackState_userId_mediaId_idx" ON "MediaPlaybackState"("userId", "mediaId");

-- CreateIndex
CREATE INDEX "MediaPlaybackState_userId_updatedAt_idx" ON "MediaPlaybackState"("userId", "updatedAt");
