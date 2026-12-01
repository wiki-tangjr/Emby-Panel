-- Upstream's team console exposes two owner-level team settings that we had no
-- column for: the plan-wide download switch and the team's display name.
-- Plan-level metadata (`plan_type`, `order_type`, `team_traffic_limit`) is
-- derived from the existing isFamily / memberQuota / cnOptimized / traffic
-- columns instead of duplicated into new ones.
ALTER TABLE "User" ADD COLUMN "allowDownload" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "teamName" TEXT;
