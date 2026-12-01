-- Upstream's admin user drawer exposes `admin_role` with two levels
-- (超级管理员 / 媒体管理员) and a checkbox 「授予媒体管理员权限」 in the edit tab.
-- A media administrator may only reach the content-management routes, so the
-- level has to be stored separately from the coarse `role` column, which the
-- existing 50 admin guards already read.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "adminRole" TEXT;
