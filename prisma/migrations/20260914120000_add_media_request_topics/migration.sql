-- CreateTable: media-request topics/items/handling records, replacing the old
-- `[MEDIA_REQUEST:*]` ticket-based flow with upstream's topic model.
CREATE TABLE "MediaRequestTopic" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "mediaType" TEXT NOT NULL,
    "tmdbId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "originalTitle" TEXT,
    "posterPath" TEXT,
    "year" INTEGER,
    "libraryMediaId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "MediaRequestItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "topicId" TEXT NOT NULL,
    "userId" INTEGER NOT NULL,
    "userName" TEXT NOT NULL,
    "requestType" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "autoComplete" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MediaRequestItem_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "MediaRequestTopic" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MediaRequestHandlingRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "itemId" TEXT NOT NULL,
    "actorName" TEXT,
    "toStatus" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MediaRequestHandlingRecord_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "MediaRequestItem" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "MediaRequestTopic_createdAt_idx" ON "MediaRequestTopic"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MediaRequestTopic_mediaType_tmdbId_key" ON "MediaRequestTopic"("mediaType", "tmdbId");

-- CreateIndex
CREATE INDEX "MediaRequestItem_topicId_idx" ON "MediaRequestItem"("topicId");

-- CreateIndex
CREATE INDEX "MediaRequestItem_userId_idx" ON "MediaRequestItem"("userId");

-- CreateIndex
CREATE INDEX "MediaRequestItem_status_idx" ON "MediaRequestItem"("status");

-- CreateIndex
CREATE INDEX "MediaRequestItem_createdAt_idx" ON "MediaRequestItem"("createdAt");

-- CreateIndex
CREATE INDEX "MediaRequestHandlingRecord_itemId_idx" ON "MediaRequestHandlingRecord"("itemId");
