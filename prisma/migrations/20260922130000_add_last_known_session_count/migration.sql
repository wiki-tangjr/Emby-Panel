-- Upstream owns the live session_count and does not retain historical customer
-- data for us. Store the latest valid observation for local retention and for
-- graceful fallback while upstream is unavailable.
ALTER TABLE "User" ADD COLUMN "lastKnownSessionCount" INTEGER;
