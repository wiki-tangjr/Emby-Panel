-- Proxy-managed accounts need a durable lifecycle flag separate from expiry.
-- Existing rows remain usable until an operator explicitly disables them.
ALTER TABLE "User" ADD COLUMN "isDisabled" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "User_isDisabled_idx" ON "User"("isDisabled");
