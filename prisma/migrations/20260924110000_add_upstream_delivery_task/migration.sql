-- Durable outbox for local order mutations that must be delivered to upstream.
-- Unknown network outcomes are parked for reconciliation rather than replayed.
CREATE TABLE "UpstreamDeliveryTask" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orderId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "upstreamMemberId" TEXT,
    "lastAttemptAt" DATETIME,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "UpstreamDeliveryTask_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "UpstreamDeliveryTask_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "UpstreamDeliveryTask_idempotencyKey_key" ON "UpstreamDeliveryTask"("idempotencyKey");
CREATE INDEX "UpstreamDeliveryTask_status_nextAttemptAt_idx" ON "UpstreamDeliveryTask"("status", "nextAttemptAt");
CREATE INDEX "UpstreamDeliveryTask_orderId_idx" ON "UpstreamDeliveryTask"("orderId");
CREATE INDEX "UpstreamDeliveryTask_userId_createdAt_idx" ON "UpstreamDeliveryTask"("userId", "createdAt");
