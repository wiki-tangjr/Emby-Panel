-- 客服工单从「单轮 reply」升级为线程工单。
--
-- 旧数据不能丢：`reply` 保留为最后一条客服回复的镜像（既有脚本与前端都读它），
-- 线程才是权威来源。因此这里给每张历史工单补两行发言——建单首帖来自 `content`，
-- 客服回复来自 `reply`——并把「已有回复」的历史工单归到新的 `replied` 态。
ALTER TABLE "Ticket" ADD COLUMN "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Ticket" ADD COLUMN "lastMessageAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Ticket" ADD COLUMN "userUnread" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Ticket" ADD COLUMN "adminUnread" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Ticket" ADD COLUMN "closedAt" DATETIME;

CREATE TABLE "TicketMessage" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "ticketId" INTEGER NOT NULL,
    "authorRole" TEXT NOT NULL,
    "authorName" TEXT,
    "content" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TicketMessage_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "TicketMessage_ticketId_createdAt_idx" ON "TicketMessage"("ticketId", "createdAt");
CREATE INDEX "TicketMessage_authorRole_idx" ON "TicketMessage"("authorRole");
CREATE INDEX "Ticket_lastMessageAt_idx" ON "Ticket"("lastMessageAt");
CREATE INDEX "Ticket_adminUnread_idx" ON "Ticket"("adminUnread");

-- 历史工单回填：首帖按建单时间落一行（authorName 取工单所有者的用户名快照）。
INSERT INTO "TicketMessage" ("ticketId", "authorRole", "authorName", "content", "createdAt")
SELECT "t"."id", 'user', "u"."username", "t"."content", "t"."createdAt"
FROM "Ticket" "t" LEFT JOIN "User" "u" ON "u"."id" = "t"."userId";

-- 客服回复回填：旧模型没有回复时间，只能排在首帖之后（同秒即可，按 id 稳定排序）。
INSERT INTO "TicketMessage" ("ticketId", "authorRole", "authorName", "content", "createdAt")
SELECT "t"."id", 'admin', '客服', "t"."reply", "t"."createdAt"
FROM "Ticket" "t" WHERE "t"."reply" IS NOT NULL AND "t"."reply" <> '';

-- 有了回复的历史工单按新语义归为 replied；用户从没看过，顺手置未读。
UPDATE "Ticket" SET "status" = 'replied' WHERE "reply" IS NOT NULL AND "reply" <> '' AND "status" = 'open';
UPDATE "Ticket" SET "userUnread" = true WHERE "reply" IS NOT NULL AND "reply" <> '';
UPDATE "Ticket" SET "updatedAt" = "createdAt" WHERE "reply" IS NULL;
