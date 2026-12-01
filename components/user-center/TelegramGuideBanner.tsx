'use client';

import { motion, useReducedMotion } from 'framer-motion';
import { Megaphone, Radio, Send, X } from 'lucide-react';

import { UpButton } from '@/components/user-center/upstream/UpUi';
import { useSecurityCopy } from '@/context/useSecurityCopy';
import { externalLinkProps, safeHref } from '@/lib/safe-link';

/**
 * 「启用 Telegram 绑定引导」(enable_tg_bind_guide) 在用户端的落点。
 *
 * 后台开关承诺的是"帮助用户绑定 Telegram 账户以接收通知"，所以横幅只在
 * **未绑定**时出现，并直接打开与 Telegram 卡片同一个绑定弹窗——不另造一条
 * 绑定路径，避免出现两套文案与两套失败态。
 *
 * 视觉沿用 pg-slab / UpButton，而不是营销页的橙色 Button：用户中心内部
 * 一致性优先（见 UpUi.tsx 头注）。入场/收起动效走 framer-motion，与站内其他
 * 弹层同源，并在 prefers-reduced-motion 下退化为无位移的直接切换。
 */
interface TelegramGuideBannerProps {
  groupUrl: string;
  channelUrl: string;
  /** 绑定弹窗要求先有恢复邮箱；未绑邮箱时给出对应提示而不是死路。 */
  hasEmail: boolean;
  onBind: () => void;
  onDismiss: () => void;
}

export default function TelegramGuideBanner({
  groupUrl,
  channelUrl,
  hasEmail,
  onBind,
  onDismiss,
}: TelegramGuideBannerProps) {
  const copy = useSecurityCopy();
  const reduceMotion = useReducedMotion();
  const groupHref = safeHref(groupUrl);
  const channelHref = safeHref(channelUrl);

  return (
    <motion.aside
      data-testid="tg-bind-guide"
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -6 }}
      transition={{ duration: reduceMotion ? 0 : 0.24, ease: 'easeOut' }}
      className="pg-slab group relative overflow-hidden rounded-xl px-4 py-4 sm:rounded-2xl sm:px-6 sm:py-5"
    >
      <div className="flex items-start gap-3.5">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-muted/35 text-muted-foreground transition-colors duration-200 group-hover:border-primary/25 group-hover:bg-primary/[0.08] group-hover:text-primary sm:size-10">
          <Send className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="font-semibold tracking-tight text-foreground">{copy.sec_tg_guide_title}</h2>
              <p className="mt-1 text-[13px] leading-[1.5] text-muted-foreground/90">
                {hasEmail ? copy.sec_tg_guide_desc : copy.sec_tg_guide_no_email}
              </p>
            </div>
            <UpButton
              size="icon-sm"
              variant="ghost"
              className="-mr-1 -mt-1 shrink-0 rounded-xl text-muted-foreground hover:text-foreground"
              onClick={onDismiss}
              aria-label={copy.sec_tg_guide_dismiss}
            >
              <X className="size-4" />
            </UpButton>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <UpButton size="sm" onClick={onBind} disabled={!hasEmail}>
              <Send className="size-4" />
              {hasEmail ? copy.sec_tg_guide_bind : copy.sec_tg_guide_need_email}
            </UpButton>
            {/* 运营者填了群/频道链接才渲染，避免出现指向空的按钮。 */}
            {groupHref ? (
              <a
                href={groupHref}
                {...externalLinkProps(groupHref)}
                className="up-btn inline-flex items-center gap-2 rounded-lg border border-border bg-background text-sm text-foreground shadow-sm transition-colors hover:bg-accent"
                data-size="sm"
                data-variant="outline"
              >
                <Megaphone className="size-4" />
                {copy.sec_tg_group}
              </a>
            ) : null}
            {channelHref ? (
              <a
                href={channelHref}
                {...externalLinkProps(channelHref)}
                className="up-btn inline-flex items-center gap-2 rounded-lg border border-border bg-background text-sm text-foreground shadow-sm transition-colors hover:bg-accent"
                data-size="sm"
                data-variant="outline"
              >
                <Radio className="size-4" />
                {copy.sec_tg_channel}
              </a>
            ) : null}
          </div>
        </div>
      </div>
    </motion.aside>
  );
}
