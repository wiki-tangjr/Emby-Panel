-- Keep the last client report sequence on every playback row. Existing rows
-- are initialized to zero so legacy clients remain accepted until they send a
-- sequenced report.
ALTER TABLE "MediaPlaybackState" ADD COLUMN "reportSeq" BIGINT NOT NULL DEFAULT 0;
