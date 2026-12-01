'use client';

import { useState } from 'react';
import {
  Apple,
  Info,
  Laptop,
  Monitor,
  MonitorSmartphone,
  Smartphone,
  Tv,
  type LucideIcon,
} from 'lucide-react';

import { cn } from '@/lib/cn';
import {
  appDownloadNoticeLines,
  collectAppDownloads,
  type AppDownload,
  type AppPlatformKey,
} from '@/lib/app-downloads';
import { externalLinkProps, safeHref } from '@/lib/safe-link';
import { useLanguage } from '@/context/LanguageContext';

/**
 * 教程页的「客户端下载」区域，消费后台「APP 设置」tab 的 13 个键。
 *
 * 这块此前在前台完全不存在：后台能配、`/api/public/config` 也如实公开了这些键，
 * 但没有任何页面读它们。设置页那句「显示在教程页面 APP 下载区域下方的温馨提示」
 * 于是是一份从未兑现的承诺。
 *
 * 设计上刻意**不新造视觉语言**：卡片沿用本页其他面板的 `rounded-[30px] border
 * border-foreground/8 bg-foreground/5`（`.user-shell` 会把 30px 收成 18px，且明暗
 * 两套覆盖都在 globals.css 里现成），配色一律走语义 token（`--primary` 在用户中心
 * 被重映射成 `--user-accent`，浅色模式另有覆盖），所以主题切换天然跟着走，不需要
 * 为这个组件再加一批 `.light` 规则。
 */

/** 没上传图标时的平台占位图标；键名与 `APP_PLATFORMS` 一致。 */
const PLATFORM_ICONS: Record<AppPlatformKey, LucideIcon> = {
  android: Smartphone,
  ios: Apple,
  windows: Monitor,
  mac: Laptop,
  tv: Tv,
  apple_tv: MonitorSmartphone,
};

/**
 * 平台图标。运营者上传的本地图（后台 `assertLocalImagePath` 已拦掉远程 URL），
 * 加载失败或压根没配都退回 lucide 占位图标 —— 碎图比占位图标糟得多。
 *
 * 用 `<img>` 而不是 `next/image`：`next.config.ts` 里 `images.unoptimized` 为真，
 * 优化器本来就不参与，而 `next/image` 的 `onError` 只能操作 DOM（要么留空要么
 * `display:none`），做不到「换成另一个组件」。`Header.tsx` 的站点 logo 也是同一手法。
 */
function PlatformIcon({ platform, icon }: { platform: AppPlatformKey; icon: string }) {
  const Fallback = PLATFORM_ICONS[platform] ?? Smartphone;
  const [broken, setBroken] = useState(false);
  if (!icon || broken) return <Fallback className="h-5 w-5" />;
  return (
    <img
      src={icon}
      alt=""
      className="h-full w-full object-contain"
      onError={() => setBroken(true)}
    />
  );
}

function DownloadTile({ download }: { download: AppDownload }) {
  const { t } = useLanguage();
  const linkProps = externalLinkProps(download.url);

  return (
    <a
      href={download.url}
      {...linkProps}
      data-app-download={download.key}
      className={cn(
        'group flex items-center gap-3 rounded-2xl border border-foreground/8 bg-background/40 p-3',
        'transition duration-200 hover:-translate-y-0.5 hover:border-primary/25 hover:bg-primary/[0.06]',
        'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
      )}
    >
      <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-muted/35 text-muted-foreground transition-colors duration-200 group-hover:border-primary/25 group-hover:bg-primary/[0.08] group-hover:text-primary">
        <PlatformIcon platform={download.key} icon={download.icon} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-foreground">{download.label}</span>
        {download.version ? (
          <span className="mt-0.5 block truncate text-xs tabular-nums text-muted-foreground">
            {download.version}
          </span>
        ) : (
          <span className="mt-0.5 block text-xs text-muted-foreground">{t('ad_download')}</span>
        )}
      </span>
    </a>
  );
}

export default function AppDownloadsPanel({ config }: { config: Record<string, string> }) {
  const { t } = useLanguage();
  const downloads = collectAppDownloads(config);
  const noticeLines = appDownloadNoticeLines(config);

  // 一个平台都没配下载链接时整块不渲染：留一个只有标题和提示的空面板，等于告诉会员
  // 「本站有客户端，但你拿不到」，比什么都没有更糟。
  if (downloads.length === 0) return null;

  // 提示区里运营者可能贴了一条链接（例如官方下载页）。它同样要过 safeHref，
  // 校验失败就退回纯文本，绝不把未过滤的字符串塞进 href。
  const noticeHref = (() => {
    const first = noticeLines.find((line) => /^(https?:)?\/\//i.test(line.trim()));
    return first ? safeHref(first.trim()) : null;
  })();

  return (
    <section
      aria-labelledby="app-downloads-title"
      className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm md:p-8"
    >
      <div className="flex flex-col gap-1">
        <p className="text-xs uppercase tracking-[0.22em] text-orange-300">{t('ad_eyebrow')}</p>
        <h2 id="app-downloads-title" className="text-xl font-semibold text-foreground">
          {t('ad_title')}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t('ad_desc')}</p>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {downloads.map((download) => (
          <DownloadTile key={download.key} download={download} />
        ))}
      </div>

      {noticeLines.length > 0 && (
        <div className="mt-6 rounded-2xl border border-foreground/8 bg-background/40 p-4">
          <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            <Info className="h-3.5 w-3.5" />
            {t('ad_notice')}
          </p>
          <ul className="mt-3 space-y-2 text-sm leading-6 text-muted-foreground">
            {/* 用下标当 key：提示行是运营者敲的纯文本，完全可能重复（两行一模一样的
                合规提示），拿文本当 key 会触发 React 的重复 key 警告并让第二行渲染异常。
                这个列表渲染后不排序、不增删，下标 key 是安全的。 */}
            {noticeLines.map((line, index) => (
              <li key={index} className="flex gap-2">
                <span aria-hidden className="mt-2.5 h-1 w-1 shrink-0 rounded-full bg-current opacity-60" />
                <span className="min-w-0 break-words">{line}</span>
              </li>
            ))}
          </ul>
          {noticeHref && (
            <a
              href={noticeHref}
              {...externalLinkProps(noticeHref)}
              className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              {t('ad_open_download')}
            </a>
          )}
        </div>
      )}
    </section>
  );
}
