-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_MediaRequestRestriction" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "kind" TEXT NOT NULL,
    "tmdbId" TEXT,
    "userName" TEXT,
    "mediaType" TEXT,
    "title" TEXT,
    "originalTitle" TEXT,
    "reason" TEXT NOT NULL,
    "expiresAt" DATETIME,
    "createdBy" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_MediaRequestRestriction" ("createdAt", "createdBy", "expiresAt", "id", "kind", "mediaType", "reason", "title", "tmdbId", "updatedAt", "userName") SELECT "createdAt", "createdBy", "expiresAt", "id", "kind", "mediaType", "reason", "title", "tmdbId", "updatedAt", "userName" FROM "MediaRequestRestriction";
DROP TABLE "MediaRequestRestriction";
ALTER TABLE "new_MediaRequestRestriction" RENAME TO "MediaRequestRestriction";
CREATE INDEX "MediaRequestRestriction_kind_idx" ON "MediaRequestRestriction"("kind");
CREATE INDEX "MediaRequestRestriction_tmdbId_idx" ON "MediaRequestRestriction"("tmdbId");
CREATE INDEX "MediaRequestRestriction_userName_idx" ON "MediaRequestRestriction"("userName");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

