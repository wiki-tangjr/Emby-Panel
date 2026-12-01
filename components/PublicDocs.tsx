'use client';

import Link from 'next/link';
import { useDeferredValue, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowRight,
  BookOpen,
  FileText,
  Grid2X2,
  Monitor,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import HeaderControls from '@/components/HeaderControls';
import Footer from '@/components/Footer';
import { useLanguage } from '@/context/LanguageContext';

export type PublicDocument = {
  id: number;
  title: string;
  content: string;
  category: string | null;
  updatedAt: string;
};

type PublicDocsProps = {
  documents: PublicDocument[];
  siteName: string;
  contactEmail: string;
};

const categoryAccents = ['mint', 'blue', 'violet', 'amber'] as const;

function subscribeToShortcutLabel() {
  return () => {};
}

function getShortcutLabel() {
  const navigatorWithUserAgentData = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platform = navigatorWithUserAgentData.userAgentData?.platform || navigator.platform;
  return /mac/i.test(platform) ? '⌘K' : 'Ctrl K';
}

function getServerShortcutLabel() {
  return 'Ctrl K';
}

type DocsCopy = {
  home: string;
  support: string;
  helpCenter: string;
  uncategorized: string;
  heading: string;
  punctuation: string;
  subheading: string;
  search: string;
  searchLong: string;
  documents: string;
  categories: string;
  updating: string;
  frequent: string;
  recent: string;
  browse: string;
  allDocuments: string;
  fullTutorial: string;
  noMatches: string;
  noDocuments: string;
  tryAgain: string;
  publishNote: string;
};

const docsCopy: Record<string, DocsCopy> = {
  zh: {
    home: '官网', support: '联系支持', helpCenter: '帮助中心', uncategorized: '教程', heading: '需要帮助？从这里开始', punctuation: '。',
    subheading: '使用教程、常见问题与故障排查，一站式查阅。', search: '搜索文档', searchLong: '搜索文档，试试关键词...',
    documents: '文档', categories: '分类', updating: '持续更新', frequent: '常用文档', recent: '最近更新', browse: '分类浏览',
    allDocuments: '全部文档', fullTutorial: '查看完整教程内容', noMatches: '没有匹配的文档', noDocuments: '暂无公开文档',
    tryAgain: '换一个关键词试试。', publishNote: '管理员发布教程后会同步显示在这里。',
  },
  'zh-TW': {
    home: '官網', support: '聯絡支援', helpCenter: '說明中心', uncategorized: '教學', heading: '需要協助？從這裡開始', punctuation: '。',
    subheading: '使用教學、常見問題與疑難排解，一站式查閱。', search: '搜尋文件', searchLong: '搜尋文件，試試關鍵字...',
    documents: '文件', categories: '分類', updating: '持續更新', frequent: '常用文件', recent: '最近更新', browse: '分類瀏覽',
    allDocuments: '全部文件', fullTutorial: '查看完整教學內容', noMatches: '沒有符合的文件', noDocuments: '暫無公開文件',
    tryAgain: '換一個關鍵字試試。', publishNote: '管理員發布教學後會同步顯示在這裡。',
  },
  en: {
    home: 'Website', support: 'Contact support', helpCenter: 'Help Center', uncategorized: 'Guides', heading: 'Need help? Start here', punctuation: '.',
    subheading: 'Guides, FAQs and troubleshooting in one place.', search: 'Search docs', searchLong: 'Search docs, try a keyword...',
    documents: 'documents', categories: 'categories', updating: 'Always updated', frequent: 'Popular guides', recent: 'Recently updated', browse: 'Browse categories',
    allDocuments: 'All documents', fullTutorial: 'View the full guide', noMatches: 'No matching documents', noDocuments: 'No public documents yet',
    tryAgain: 'Try another keyword.', publishNote: 'Published guides will appear here automatically.',
  },
  ko: {
    home: '홈페이지', support: '지원 문의', helpCenter: '도움말 센터', uncategorized: '가이드', heading: '도움이 필요하신가요? 여기서 시작하세요', punctuation: '.',
    subheading: '사용 가이드, FAQ와 문제 해결 방법을 한곳에서 확인하세요.', search: '문서 검색', searchLong: '문서를 검색해 보세요...',
    documents: '문서', categories: '분류', updating: '계속 업데이트', frequent: '자주 찾는 문서', recent: '최근 업데이트', browse: '분류별 보기',
    allDocuments: '전체 문서', fullTutorial: '전체 가이드 보기', noMatches: '일치하는 문서가 없습니다', noDocuments: '공개 문서가 없습니다',
    tryAgain: '다른 검색어를 사용해 보세요.', publishNote: '관리자가 게시한 가이드는 여기에 자동으로 표시됩니다.',
  },
  ja: {
    home: '公式サイト', support: 'サポートに連絡', helpCenter: 'ヘルプセンター', uncategorized: 'ガイド', heading: 'お困りですか？ここから始めましょう', punctuation: '。',
    subheading: '使い方、よくある質問、トラブルシューティングをまとめて確認できます。', search: 'ドキュメントを検索', searchLong: 'キーワードでドキュメントを検索...',
    documents: '件のドキュメント', categories: 'カテゴリー', updating: '継続更新', frequent: 'よく使うドキュメント', recent: '最近の更新', browse: 'カテゴリーから探す',
    allDocuments: 'すべてのドキュメント', fullTutorial: 'ガイド全文を表示', noMatches: '一致するドキュメントはありません', noDocuments: '公開ドキュメントはありません',
    tryAgain: '別のキーワードをお試しください。', publishNote: '管理者が公開したガイドはここに表示されます。',
  },
};

function cleanExcerpt(content: string) {
  return content.replace(/[#>*_`\-]/g, '').replace(/\s+/g, ' ').trim();
}

function DocsIllustration() {
  return (
    <div className="docs-hero-illustration" aria-hidden="true">
      <div className="docs-hero-window docs-hero-window-back">
        <span /><span /><span />
      </div>
      <div className="docs-hero-window docs-hero-window-front">
        <div className="docs-hero-file"><FileText size={37} strokeWidth={1.7} /></div>
        <span /><span /><span /><span />
      </div>
      <i className="docs-hero-dot docs-hero-dot-violet" />
      <i className="docs-hero-dot docs-hero-dot-mint" />
      <i className="docs-hero-dot docs-hero-dot-amber" />
      <i className="docs-hero-dot docs-hero-dot-pink" />
    </div>
  );
}

export default function PublicDocs({ documents, siteName, contactEmail }: PublicDocsProps) {
  const { locale } = useLanguage();
  const copy = docsCopy[locale] ?? docsCopy.zh;
  const uncategorized = copy.uncategorized;
  const [query, setQuery] = useState('');
  const shortcutLabel = useSyncExternalStore(
    subscribeToShortcutLabel,
    getShortcutLabel,
    getServerShortcutLabel,
  );
  const deferredQuery = useDeferredValue(query.trim().toLocaleLowerCase());
  const inputId = useId();
  const headerSearchRef = useRef<HTMLInputElement>(null);
  const heroSearchRef = useRef<HTMLInputElement>(null);
  const categories = Array.from(new Set(documents.map((doc) => doc.category || uncategorized)));
  const visibleDocuments = deferredQuery
    ? documents.filter((doc) => `${doc.title} ${doc.category || uncategorized} ${cleanExcerpt(doc.content)}`.toLocaleLowerCase().includes(deferredQuery))
    : documents;
  const featuredDocuments = visibleDocuments.slice(0, 4);
  const recentDocuments = [...visibleDocuments]
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 4);
  const formatter = new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : locale, {
    year: 'numeric', month: '2-digit', day: '2-digit',
  });

  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || (!event.metaKey && !event.ctrlKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      const target = window.innerWidth > 860 ? headerSearchRef.current : heroSearchRef.current;
      target?.focus({ preventScroll: true });
    };

    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  return (
    <div className="docs-page flex min-h-screen flex-col">
      <main className="flex-1">
      <header className="docs-header">
        <Link href="/" className="docs-brand" aria-label={`${siteName} ${copy.home}`}>
          <span>{siteName.slice(0, 1)}</span>
          <strong>{siteName} Docs</strong>
        </Link>
        <label className="docs-header-search" htmlFor={inputId}>
          <Search size={17} aria-hidden="true" />
          <input ref={headerSearchRef} id={inputId} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={copy.search} aria-keyshortcuts="Control+K Meta+K" />
          <kbd>{shortcutLabel}</kbd>
        </label>
        <div className="docs-header-actions">
          <Link href="/" className="docs-site-link">{copy.home} <ArrowRight size={14} aria-hidden="true" /></Link>
          <HeaderControls className="docs-preferences docs-preferences-desktop" />
          <HeaderControls compact className="docs-preferences docs-preferences-mobile" />
          <a href={`mailto:${contactEmail}`} className="docs-monitor-link" aria-label={copy.support} title={copy.support}>
            <Monitor size={18} aria-hidden="true" />
          </a>
        </div>
      </header>

      <section className="docs-hero">
        <div className="docs-hero-copy">
          <p className="docs-chip"><span />{copy.helpCenter}</p>
          <h1>{copy.heading}<span>{copy.punctuation}</span></h1>
          <p>{copy.subheading}</p>
          <label className="docs-search" htmlFor={`${inputId}-hero`}>
            <Search size={22} aria-hidden="true" />
            <input
              id={`${inputId}-hero`}
              ref={heroSearchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={copy.searchLong}
              aria-keyshortcuts="Control+K Meta+K"
            />
            <kbd>{shortcutLabel}</kbd>
          </label>
          <div className="docs-hero-stats" aria-label={`${copy.documents} ${copy.categories}`}>
            <span><FileText size={16} aria-hidden="true" /><b>{documents.length}</b> {copy.documents}</span>
            <span><Grid2X2 size={16} aria-hidden="true" /><b>{categories.length}</b> {copy.categories}</span>
            <span><RefreshCw size={16} aria-hidden="true" />{copy.updating}</span>
          </div>
        </div>
        <DocsIllustration />
      </section>

      {visibleDocuments.length > 0 ? (
        <div className="docs-content">
          <section className="docs-panel docs-featured-panel" aria-labelledby="docs-featured-heading">
            <div className="docs-panel-title"><BookOpen size={16} aria-hidden="true" /><h2 id="docs-featured-heading">{copy.frequent}</h2></div>
            <div className="docs-featured-layout">
              <div className="docs-featured-list">
                {featuredDocuments.map((doc, index) => (
                  <Link href={`/user/help/tutorial/${doc.id}`} className="docs-featured-card" key={doc.id}>
                    <span className={`docs-card-icon ${categoryAccents[index % categoryAccents.length]}`}><Sparkles size={19} aria-hidden="true" /></span>
                    <span><strong>{doc.title}</strong><small>{cleanExcerpt(doc.content) || copy.fullTutorial}</small></span>
                    <ArrowRight className="docs-card-arrow" size={17} aria-hidden="true" />
                  </Link>
                ))}
              </div>
              <aside className="docs-recent-list" aria-label={copy.recent}>
                <div className="docs-panel-title"><RefreshCw size={15} aria-hidden="true" /><h2>{copy.recent}</h2></div>
                {recentDocuments.map((doc) => (
                  <Link href={`/user/help/tutorial/${doc.id}`} key={doc.id}>
                    <span>{doc.title}</span><time dateTime={doc.updatedAt}>{formatter.format(new Date(doc.updatedAt))}</time>
                  </Link>
                ))}
              </aside>
            </div>
          </section>

          <section className="docs-panel docs-categories-panel" aria-labelledby="docs-categories-heading">
            <div className="docs-panel-title"><Grid2X2 size={16} aria-hidden="true" /><h2 id="docs-categories-heading">{copy.browse}</h2></div>
            <div className="docs-category-grid">
              {categories.map((category, index) => {
                const count = documents.filter((doc) => (doc.category || uncategorized) === category).length;
                return (
                  <a key={category} href={`#category-${encodeURIComponent(category)}`} className="docs-category-card">
                    <span className={`docs-card-icon ${categoryAccents[index % categoryAccents.length]}`}><BookOpen size={20} aria-hidden="true" /></span>
                    <span><strong>{category}</strong><small>{count} {copy.documents}</small></span>
                    <ArrowRight size={17} aria-hidden="true" />
                  </a>
                );
              })}
            </div>
          </section>

          <section className="docs-all-documents" aria-label={copy.allDocuments}>
            {categories.map((category) => {
              const categoryDocuments = visibleDocuments.filter((doc) => (doc.category || uncategorized) === category);
              if (!categoryDocuments.length) return null;
              return (
                <section id={`category-${encodeURIComponent(category)}`} className="docs-document-group" key={category}>
                  <h2>{category}</h2>
                  <div>
                    {categoryDocuments.map((doc) => (
                      <Link href={`/user/help/tutorial/${doc.id}`} key={doc.id}>
                        <FileText size={18} aria-hidden="true" />
                        <span><strong>{doc.title}</strong><small>{cleanExcerpt(doc.content) || copy.fullTutorial}</small></span>
                        <ArrowRight size={17} aria-hidden="true" />
                      </Link>
                    ))}
                  </div>
                </section>
              );
            })}
          </section>
        </div>
      ) : (
        <section className="docs-empty-state">
          <Search size={24} aria-hidden="true" />
          <h2>{query ? copy.noMatches : copy.noDocuments}</h2>
          <p>{query ? copy.tryAgain : copy.publishNote}</p>
        </section>
      )}
      </main>
      <Footer />
    </div>
  );
}
