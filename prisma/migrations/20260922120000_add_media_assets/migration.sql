-- Real playback versions for the local stream backend. A title or episode can
-- have multiple rows (for example 1080p and 4K); subtitles belong to one
-- version and cascade with it.
CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT,
    "episodeId" TEXT,
    "name" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "container" TEXT NOT NULL DEFAULT 'mp4',
    "duration" INTEGER NOT NULL DEFAULT 0,
    "fileSize" REAL NOT NULL DEFAULT 0,
    "bitRate" INTEGER NOT NULL DEFAULT 0,
    "width" INTEGER NOT NULL DEFAULT 0,
    "height" INTEGER NOT NULL DEFAULT 0,
    "resolution" TEXT NOT NULL DEFAULT '',
    "encoding" TEXT NOT NULL DEFAULT '',
    "profile" TEXT NOT NULL DEFAULT '',
    "videoBitRate" INTEGER NOT NULL DEFAULT 0,
    "pixFmt" TEXT NOT NULL DEFAULT '',
    "frameRate" TEXT NOT NULL DEFAULT '',
    "colorSpace" TEXT NOT NULL DEFAULT '',
    "colorTransfer" TEXT NOT NULL DEFAULT '',
    "colorPrimaries" TEXT NOT NULL DEFAULT '',
    "bitDepth" INTEGER NOT NULL DEFAULT 0,
    "videoRange" TEXT NOT NULL DEFAULT '',
    "audioTracks" TEXT NOT NULL DEFAULT '[]',
    "subtitleTracks" TEXT NOT NULL DEFAULT '[]',
    "playPath" TEXT NOT NULL,
    "downloadPath" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "ord" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MediaAsset_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "MediaItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MediaAsset_episodeId_fkey" FOREIGN KEY ("episodeId") REFERENCES "MediaEpisode" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MediaAsset_owner_check" CHECK (("itemId" IS NOT NULL) != ("episodeId" IS NOT NULL))
);

CREATE TABLE "MediaSubtitle" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "assetId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "format" TEXT NOT NULL DEFAULT 'vtt',
    "ord" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MediaSubtitle_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "MediaAsset" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "MediaAsset_itemId_enabled_ord_idx" ON "MediaAsset"("itemId", "enabled", "ord");
CREATE INDEX "MediaAsset_episodeId_enabled_ord_idx" ON "MediaAsset"("episodeId", "enabled", "ord");
CREATE INDEX "MediaSubtitle_assetId_ord_idx" ON "MediaSubtitle"("assetId", "ord");
