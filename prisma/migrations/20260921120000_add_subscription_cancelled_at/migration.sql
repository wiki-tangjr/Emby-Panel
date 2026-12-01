-- Upstream exposes `cancelled_at` on `GET /api/v1/subscriptions/me`. The
-- cancellation itself is never exposed in the partner-facing frontend
-- modules, so this column only records the upstream-compatible state locally;
-- it must not be inferred from auto-renew being off.
ALTER TABLE "User" ADD COLUMN "cancelledAt" DATETIME;
