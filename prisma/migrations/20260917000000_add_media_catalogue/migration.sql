-- CreateTable
CREATE TABLE "MediaCollection" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "mediaType" TEXT NOT NULL,
    "ord" INTEGER NOT NULL,
    "itemCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "MediaItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "originTitle" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "releaseDate" TEXT NOT NULL,
    "releaseYear" INTEGER NOT NULL,
    "rating" INTEGER NOT NULL DEFAULT 0,
    "posterPath" TEXT NOT NULL,
    "fanartPath" TEXT NOT NULL,
    "duration" INTEGER NOT NULL DEFAULT 0,
    "hasVersions" INTEGER NOT NULL DEFAULT 0,
    "assetUpdatedAt" TEXT NOT NULL,
    "genres" TEXT NOT NULL DEFAULT '[]',
    "hot" INTEGER NOT NULL DEFAULT 0,
    "tagline" TEXT,
    "totalSeasons" INTEGER,
    "ord" INTEGER NOT NULL DEFAULT 0,
    "collectionId" TEXT,
    "seedPlayed" BOOLEAN NOT NULL DEFAULT false,
    "seedProgressPct" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MediaItem_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "MediaCollection" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MediaPerson" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "avatarPath" TEXT NOT NULL DEFAULT '',
    "knownFor" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "MediaCredit" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "personId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "character" TEXT,
    "ord" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "MediaCredit_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "MediaItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MediaCredit_personId_fkey" FOREIGN KEY ("personId") REFERENCES "MediaPerson" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MediaSeason" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tvId" TEXT NOT NULL,
    "seasonNumber" INTEGER NOT NULL,
    "totalEpisodes" INTEGER NOT NULL DEFAULT 0,
    "description" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MediaSeason_tvId_fkey" FOREIGN KEY ("tvId") REFERENCES "MediaItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MediaEpisode" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "seasonId" TEXT NOT NULL,
    "seasonNumber" INTEGER NOT NULL,
    "episodeNumber" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "duration" INTEGER NOT NULL DEFAULT 0,
    "thumbPath" TEXT,
    "airDate" TEXT,
    "hasVersions" INTEGER NOT NULL DEFAULT 0,
    "seedPlayed" BOOLEAN NOT NULL DEFAULT false,
    "seedProgressPct" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "MediaEpisode_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "MediaSeason" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "MediaCollection_mediaType_ord_idx" ON "MediaCollection"("mediaType", "ord");

-- CreateIndex
CREATE INDEX "MediaItem_type_ord_idx" ON "MediaItem"("type", "ord");

-- CreateIndex
CREATE INDEX "MediaItem_type_hot_idx" ON "MediaItem"("type", "hot");

-- CreateIndex
CREATE INDEX "MediaItem_collectionId_idx" ON "MediaItem"("collectionId");

-- CreateIndex
CREATE INDEX "MediaCredit_personId_idx" ON "MediaCredit"("personId");

-- CreateIndex
CREATE INDEX "MediaCredit_itemId_kind_ord_idx" ON "MediaCredit"("itemId", "kind", "ord");

-- CreateIndex
CREATE UNIQUE INDEX "MediaCredit_itemId_personId_kind_key" ON "MediaCredit"("itemId", "personId", "kind");

-- CreateIndex
CREATE INDEX "MediaSeason_tvId_idx" ON "MediaSeason"("tvId");

-- CreateIndex
CREATE UNIQUE INDEX "MediaSeason_tvId_seasonNumber_key" ON "MediaSeason"("tvId", "seasonNumber");

-- CreateIndex
CREATE INDEX "MediaEpisode_seasonId_episodeNumber_idx" ON "MediaEpisode"("seasonId", "episodeNumber");

-- CreateIndex
CREATE UNIQUE INDEX "MediaEpisode_seasonId_episodeNumber_key" ON "MediaEpisode"("seasonId", "episodeNumber");

