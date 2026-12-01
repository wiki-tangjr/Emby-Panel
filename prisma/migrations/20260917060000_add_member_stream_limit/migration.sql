-- Upstream's team console lets the owner set a per-member concurrent-stream cap
-- (`activeVideoDeliveryLimit`, 0 = 不限) in both the create drawer and the edit
-- drawer, on top of the plan-wide value already mirrored on `Plan`. Nullable so
-- existing rows keep falling back to the plan default. ADD COLUMN is safe on
-- SQLite (no table rebuild).
ALTER TABLE "User" ADD COLUMN "activeVideoDeliveryLimit" INTEGER;
