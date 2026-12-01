'use client';
import { ChevronLeft } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import MarkdownIt from 'markdown-it';
import { PanelLoadFailure } from '../LoadFailure';
import { useLanguage } from '@/context/LanguageContext';
import { useUiCopy } from '@/context/useUiCopy';
import { localeDateTag } from '@/lib/locale-date';

const md = new MarkdownIt();

type TutorialDetail = {
  title: string;
  category?: string | null;
  content?: string | null;
  updatedAt?: string | null;
};

/**
 * 「加载失败」与「这篇教程不存在」是两句不同的话，原先共用一句。
 *
 * 旧实现把任何异常（500、超时、断网）都塞进 `catch` 后什么都不做，于是
 * `tutorial` 保持 null，页面渲染「教程未找到 / 该内容可能已下线或暂未公开」。
 * 接口挂掉时会员读到的是**关于内容的断言**——他会以为教程被下线了，而真相是
 * 服务暂时不可用，且没有任何重试入口。这与教程列表页、公告中心已经统一的
 * `LoadFailure` 口径直接冲突，属同一类「接口失败伪装成空态」。
 *
 * 现在按状态码分流：404 才是"确实没有这篇"（内容已下线或未公开），其余
 * （5xx / 网络层错误）走 `PanelLoadFailure` 如实报失败并给重试按钮。
 */
export default function UserTutorialDetailPage() {
  const { locale } = useLanguage();
  const copy = useUiCopy();
  const params = useParams();
  const [tutorial, setTutorial] = useState<TutorialDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [failed, setFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const viewRecord = useRef<{ id: string; promise: Promise<unknown> } | null>(null);

  const fetchTutorial = useCallback(async () => {
    if (!params.id) return;
    setFailed(false);
    setNotFound(false);
    try {
      const res = await axios.get(`/api/public/tutorials?id=${params.id}`);
      setTutorial(res.data);

      // React strict mode intentionally runs effects twice in development.
      // Both effects must await the same request: otherwise the second effect
      // can clear `loading` before the first effect's counter write settles.
      const tutorialId = String(params.id);
      if (viewRecord.current?.id !== tutorialId) {
        viewRecord.current = {
          id: tutorialId,
          promise: axios.post('/api/public/tutorials/view', { id: params.id }).catch(() => undefined),
        };
      }
      await viewRecord.current.promise;
    } catch (err) {
      // 404 = 这篇教程确实不可见；其余都是"我们不知道它长什么样"。
      if (axios.isAxiosError(err) && err.response?.status === 404) {
        setNotFound(true);
      } else {
        setFailed(true);
      }
      console.error('Failed to load tutorial', err);
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    fetchTutorial();
  }, [fetchTutorial]);

  async function retry() {
    setRetrying(true);
    try {
      await fetchTutorial();
    } finally {
      setRetrying(false);
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-[50vh] items-center justify-center">
        <p className="text-sm text-muted-foreground">{copy.ui_tutorial_loading}</p>
      </div>
    );
  }

  if (failed) {
    return (
      <div className="flex min-h-[50vh] flex-col justify-center gap-4">
        <BackLink />
        <PanelLoadFailure
          onRetry={retry}
          busy={retrying}
          className="rounded-[28px] border-foreground/8 bg-foreground/5 py-16 backdrop-blur-sm"
        />
      </div>
    );
  }

  if (!tutorial || notFound) {
    return (
      <div className="flex min-h-[50vh] flex-col justify-center gap-4">
        <BackLink />
        <div className="flex items-center justify-center rounded-[28px] border border-foreground/8 bg-foreground/5 p-10 text-center backdrop-blur-sm">
          <div>
            <p className="text-lg font-semibold text-foreground/90">{copy.ui_tutorial_not_found}</p>
            <p className="mt-2 text-sm text-muted-foreground">{copy.ui_tutorial_not_found_desc}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <BackLink />

      <div className="rounded-[30px] border border-foreground/8 bg-foreground/5 p-6 backdrop-blur-sm md:p-8 lg:p-10">
        <div className="mb-8 border-b border-foreground/8 pb-6">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <span className="rounded-full border border-orange-400/20 bg-orange-400/10 px-3 py-1 text-xs font-medium text-orange-300">
              {tutorial.category || copy.ui_tutorial_default_category}
            </span>
            <span className="text-sm text-muted-foreground">
              {tutorial.updatedAt
                ? new Date(tutorial.updatedAt).toLocaleDateString(localeDateTag(locale))
                : copy.ui_tutorial_recent}
            </span>
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">{tutorial.title}</h1>
        </div>

        <div
          className="prose prose-invert max-w-none prose-headings:font-semibold prose-headings:text-foreground prose-p:text-foreground/70 prose-li:text-foreground/70 prose-strong:text-foreground prose-a:text-orange-300"
          dangerouslySetInnerHTML={{ __html: md.render(tutorial.content || '') }}
        />
      </div>
    </div>
  );
}

/** 三种结局都要能回列表：失败页原先连出口都没有，会员只能靠浏览器后退。 */
function BackLink() {
  const copy = useUiCopy();
  return (
    <Link
      href="/user/help/tutorial"
      className="inline-flex w-fit items-center gap-1.5 rounded-full border border-foreground/10 bg-foreground/5 px-3 py-2 text-sm text-foreground/55 transition hover:bg-foreground/8 hover:text-foreground"
    >
      <ChevronLeft size={18} />
      {copy.ui_tutorial_back}
    </Link>
  );
}
