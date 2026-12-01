-- AlterTable: order settlement audit fields (manual handling + gateway trade no).
ALTER TABLE "Order" ADD COLUMN "gatewayTradeNo" TEXT;
ALTER TABLE "Order" ADD COLUMN "paidAt" DATETIME;
ALTER TABLE "Order" ADD COLUMN "statusNote" TEXT;
ALTER TABLE "Order" ADD COLUMN "handledBy" INTEGER;
ALTER TABLE "Order" ADD COLUMN "handledAt" DATETIME;

-- CreateTable: raw inbound payment-gateway callbacks for support replay.
CREATE TABLE "PaymentLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "orderId" INTEGER,
    "gateway" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "message" TEXT,
    "remoteAddr" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "PaymentLog_orderId_idx" ON "PaymentLog"("orderId");

-- CreateIndex
CREATE INDEX "PaymentLog_gateway_idx" ON "PaymentLog"("gateway");

-- CreateIndex
CREATE INDEX "PaymentLog_createdAt_idx" ON "PaymentLog"("createdAt");
