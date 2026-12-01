-- AlterTable: authenticator (TOTP) support. `totpSecret` holds an encrypted
-- base32 key that exists from the moment binding starts, while `totpEnabledAt`
-- is only set once the user proves they can generate a matching code, so the
-- pair lets us distinguish "pending" from "enabled".
ALTER TABLE "User" ADD COLUMN "totpSecret" TEXT;
ALTER TABLE "User" ADD COLUMN "totpEnabledAt" DATETIME;
