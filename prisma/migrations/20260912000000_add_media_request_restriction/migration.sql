-- CreateTable
CREATE TABLE "MediaRequestRestriction" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "kind" TEXT NOT NULL,
    "tmdbId" TEXT,
    "userName" TEXT,
    "mediaType" TEXT,
    "title" TEXT,
    "reason" TEXT NOT NULL,
    "days" INTEGER,
    "expiresAt" DATETIME,
    "createdBy" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "MediaRequestRestriction_kind_idx" ON "MediaRequestRestriction"("kind");

-- CreateIndex
CREATE INDEX "MediaRequestRestriction_tmdbId_idx" ON "MediaRequestRestriction"("tmdbId");

-- CreateIndex
CREATE INDEX "MediaRequestRestriction_userName_idx" ON "MediaRequestRestriction"("userName");
