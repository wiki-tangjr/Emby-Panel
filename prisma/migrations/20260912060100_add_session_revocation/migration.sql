-- AlterTable: lets a password reset or lost-authenticator recovery end every
-- session issued before this instant (upstream revokes sessions on recovery).
ALTER TABLE "User" ADD COLUMN "sessionsInvalidBefore" DATETIME;
