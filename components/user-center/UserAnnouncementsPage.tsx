'use client';

import { useEffect, useState } from 'react';
import axios from 'axios';
import { Bell, Loader2, Megaphone, RefreshCcw } from 'lucide-react';
import { localImageOrEmpty } from '@/lib/local-assets';
import { localeDateTag } from '@/lib/locale-date';
import { useLanguage } from '@/context/LanguageContext';
import { LoadFailureNotice, PanelLoadFailure, settleLoads } from './LoadFailure';

type Notice = {
  id: number;
  title: string;
  content: string;
  imgUrl?: string | null;
  type: string;
  createdAt: string;
};

export default function UserAnnouncementsPage() {
  const { t, locale } = useLanguage();
  const [notices, setNotices] = useState<Notice[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState<string[]>([]);
  const [retrying, setRetrying] = useState(false);

  /**
   * A failed notice list must not render as 「暂无公告」: that copy tells the
   * member nothing was published, which is not the same statement as the
   * endpoint rejecting (same rule as the other six member-centre pages).
   */
  async function loadNotices() {
    const failedSources = await settleLoads({
      notices: async () => {
        const res = await axios.get('/api/public/notices');
        setNotices(Array.isArray(res.data) ? res.data : []);
      },
    });
    setFailed(failedSources);
    return failedSources;
  }

  async function retryFailed() {
    setRetrying(true);
    try {
      await loadNotices();
    } finally {
      setRetrying(false);
    }
  }

  useEffect(() => {
    loadNotices().finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-orange-300/60" />
      </div>
    );
  }

  return (
    <div className="flex min-h-[50vh] flex-col gap-8 pb-10">
      <div className="flex items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.22em] text-orange-300">{t('an_eyebrow')}</p>
          <h1 className="mt-3 text-3xl font-semibold tracking-tight text-foreground">{t('an_title')}</h1>
          <p className="mt-2 text-sm text-muted-foreground">{t('an_desc')}</p>
        </div>
        <button
          onClick={retryFailed}
          disabled={retrying}
          className="inline-flex items-center gap-2 rounded-full border border-foreground/10 bg-foreground/5 px-4 py-2.5 text-sm text-foreground/70 transition hover:bg-foreground/10 hover:text-foreground disabled:opacity-60"
        >
          {retrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCcw className="h-4 w-4" />}
          {t('an_refresh')}
        </button>
      </div>

      {failed.length > 0 && (
        <LoadFailureNotice
          labels={failed.map((source) => (source === 'notices' ? t('an_source_notices') : source))}
          onRetry={retryFailed}
          busy={retrying}
        />
      )}

      <div className="grid gap-4">
        {notices.map((notice) => (
          <article
            key={notice.id}
            className="overflow-hidden rounded-[30px] border border-foreground/8 bg-foreground/5 backdrop-blur-sm transition hover:bg-foreground/8"
          >
            {localImageOrEmpty(notice.imgUrl) && (
              <img src={localImageOrEmpty(notice.imgUrl)} alt={notice.title} className="h-52 w-full object-cover" />
            )}
            <div className="p-6">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 rounded-full border border-orange-400/20 bg-orange-400/10 px-3 py-1 text-xs font-medium text-orange-300">
                  <Bell className="h-3 w-3" />
                  {notice.type || 'notice'}
                </span>
                <span className="text-xs text-muted-foreground">
                  {new Date(notice.createdAt).toLocaleString(localeDateTag(locale))}
                </span>
              </div>
              <h2 className="text-xl font-semibold text-foreground">{notice.title}</h2>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-7 text-foreground/60">{notice.content}</p>
            </div>
          </article>
        ))}

        {failed.includes('notices') ? (
          <PanelLoadFailure
            onRetry={retryFailed}
            busy={retrying}
            className="rounded-[30px] border-foreground/8 bg-foreground/5 py-16 backdrop-blur-sm"
          />
        ) : notices.length === 0 ? (
          <div className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-10 text-center backdrop-blur-sm">
            <Megaphone className="mx-auto h-12 w-12 text-foreground/20" />
            <p className="mt-4 text-lg font-semibold text-foreground/90">{t('an_empty_title')}</p>
            <p className="mt-2 text-sm text-muted-foreground">{t('an_empty_desc')}</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
