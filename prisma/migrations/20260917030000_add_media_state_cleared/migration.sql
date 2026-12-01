-- "移除观看记录" has to survive the catalogue's seeded demo state: deleting the
-- account's row lets the seed show through again, so the clear is stored as a
-- tombstone row instead. ADD COLUMN is safe on SQLite (no table rebuild).
ALTER TABLE "MediaPlaybackState" ADD COLUMN "cleared" BOOLEAN NOT NULL DEFAULT false;
