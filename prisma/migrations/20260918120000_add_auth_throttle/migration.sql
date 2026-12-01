-- 后台「密码尝试限制」与「IP注册限制」两个开关此前只写不读，登录接口没有任何
-- 暴力破解防护。计数必须落库：dev server 会被内存看门狗重启，进程内计数等于给
-- 攻击者免费重置。
CREATE TABLE "AuthThrottle" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "windowStart" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" DATETIME,
    "updatedAt" DATETIME NOT NULL
);

CREATE INDEX "AuthThrottle_lockedUntil_idx" ON "AuthThrottle"("lockedUntil");
CREATE INDEX "AuthThrottle_windowStart_idx" ON "AuthThrottle"("windowStart");
