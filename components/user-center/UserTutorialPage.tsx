'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import axios from 'axios';
import { BookOpen, ChevronRight, Loader2, RefreshCcw } from 'lucide-react';
import { resolveTutorialIcon } from '@/lib/tutorial-icons';
import { externalLinkProps, safeHref } from '@/lib/safe-link';
import { LoadFailureNotice, PanelLoadFailure, settleLoads } from './LoadFailure';
import AppDownloadsPanel from './AppDownloadsPanel';
import { useLanguage } from '@/context/LanguageContext';

/** Dictionary key per failing source, so the notice names what actually broke. */
const FAILURE_LABEL_KEYS = {
  tutorials: 'ut_source_tutorials',
  config: 'ut_source_config',
} as const;

type Tutorial = {
  id: number;
  title: string;
  category: string;
  icon?: string | null;
  updatedAt?: string;
};

export default function UserTutorialPage() {
  const { t } = useLanguage();
  const [tutorials, setTutorials] = useState<Tutorial[]>([]);
  const [config, setConfig] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [retrying, setRetrying] = useState(false);

  /**
   * A failed tutorial list must not render as 「暂无教程」: that copy tells the
   * member the back office published nothing, which is not the same statement
   * as the endpoint rejecting.
   */
  async function loadData() {
    const failedSources = await settleLoads({
      tutorials: async () => {
        const res = await axios.get('/api/public/tutorials');
        setTutorials(Array.isArray(res.data) ? res.data : []);
      },
      config: async () => {
        const res = await axios.get('/api/public/config');
        setConfig(res.data || {});
      },
    });
    setFailed(failedSources);
    return failedSources;
  }

  async function retryFailed() {
    setRetrying(true);
    try {
      await loadData();
    } finally {
      setRetrying(false);
    }
  }

  useEffect(() => {
    loadData().finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-orange-300/60" />
      </div>
    );
  }

  // 管理员配的 URL 不能直接进 href：`javascript:` 是一次点击即触发的存储型 XSS。
  // 校验失败就当作没配（整块外部帮助中心不渲染），而不是渲染一个死链或可执行链接。
  const docsUrl = safeHref(config.site_docs_url || config.site_help_url);

  return (
    <div className="flex min-h-[50vh] flex-col gap-8 pb-10">
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.22em] text-orange-300">{t('ut_eyebrow')}</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-foreground">{t('ut_title')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{t('ut_desc')}</p>
        </div>
        <button
          onClick={loadData}
          className="inline-flex items-center gap-2 rounded-full border border-foreground/10 bg-foreground/5 px-4 py-2.5 text-sm text-foreground/70 transition hover:bg-foreground/10 hover:text-foreground"
        >
          <RefreshCcw className="h-4 w-4" />
          {t('ut_refresh')}
        </button>
      </div>

      {failed.length > 0 && (
        <LoadFailureNotice
          labels={failed.map((source) =>
            FAILURE_LABEL_KEYS[source as keyof typeof FAILURE_LABEL_KEYS]
              ? t(FAILURE_LABEL_KEYS[source as keyof typeof FAILURE_LABEL_KEYS])
              : source
          )}
          onRetry={retryFailed}
          busy={retrying}
        />
      )}

      {docsUrl && (
        <div className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm md:p-8">
          <h2 className="text-xl font-semibold text-foreground">{t('ut_external_title')}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{t('ut_external_desc')}</p>
          <a
            href={docsUrl}
            {...externalLinkProps(docsUrl)}
            className="mt-5 inline-flex items-center gap-2 rounded-full bg-orange-400 px-5 py-2.5 text-sm font-semibold text-black transition hover:brightness-110"
          >
            {t('ut_external_action')}
            <ChevronRight className="h-4 w-4" />
          </a>
        </div>
      )}

      {/* 后台「APP 设置」的前台落点。放在教程网格之前：先拿到客户端，再学怎么配。
          整块自带空态判定（一个平台都没配链接就不渲染），页面不会多出空面板。 */}
      <AppDownloadsPanel config={config} />

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {tutorials.map((tutorial) => {
          // 运营者在后台「选择图标」里挑的那个图标；空态仍用 BookOpen。
          const CardIcon = resolveTutorialIcon(tutorial.icon);
          return (
          <Link
            key={tutorial.id}
            href={`/user/help/tutorial/${tutorial.id}`}
            className="group rounded-[30px] border border-foreground/8 bg-foreground/5 p-6 transition hover:-translate-y-1 hover:bg-foreground/8"
          >
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-400/10 text-orange-300 transition group-hover:bg-orange-400/16">
              <CardIcon className="h-5 w-5" />
            </div>
            <p className="mt-5 text-lg font-semibold text-foreground">{tutorial.title}</p>
            <p className="mt-2 text-sm text-muted-foreground">{tutorial.category || t('ut_default_category')}</p>
            <div className="mt-6 inline-flex items-center gap-1 text-sm text-orange-300">
              {t('ut_view')}
              <ChevronRight className="h-4 w-4 transition group-hover:translate-x-0.5" />
            </div>
          </Link>
          );
        })}
      </div>

      {failed.includes('tutorials') ? (
        <PanelLoadFailure onRetry={retryFailed} busy={retrying} className="rounded-[30px] border-foreground/8 bg-foreground/5 py-16 backdrop-blur-sm" />
      ) : tutorials.length === 0 ? (
        <div className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-10 text-center backdrop-blur-sm">
          <BookOpen className="mx-auto h-12 w-12 text-foreground/20" />
          <p className="mt-4 text-lg font-semibold text-foreground/90">{t('ut_empty_title')}</p>
          <p className="mt-2 text-sm text-muted-foreground">{t('ut_empty_desc')}</p>
        </div>
      ) : null}
    </div>
  );
}
