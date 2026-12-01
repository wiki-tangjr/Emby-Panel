'use client';

import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import { Megaphone } from 'lucide-react';
import { localImageOrEmpty } from '@/lib/local-assets';
import { useLanguage } from '@/context/LanguageContext';
import { useUiCopy } from '@/context/useUiCopy';
import { localeDateTag } from '@/lib/locale-date';
import {
  UpDialogDescription,
  UpDialogFooter,
  UpDialogHeader,
  UpDialogShell,
  UpDialogTitle,
} from './upstream/UpDialogShell';

/**
 * 「弹窗公告 (首页弹出)」—— the member-facing half of a promise the admin form
 * already makes verbatim.
 *
 * `type: 'popup'` + `status: 'active'` notices were created and mutually
 * exclusive server-side (`app/api/admin/notices/*` deactivates every other
 * active popup when one is enabled) but nothing ever rendered them, so the
 * switch did nothing at all. This dialog is that missing render point.
 *
 * Two deliberate limits:
 * - It mounts on `/user` only. The public landing page is a 1:1 upstream
 *   surface and upstream has no announcement module, so a modal there would be
 *   a visible divergence; the member centre home is what 「首页」 means for our
 *   own module.
 * - A failed `/api/public/notices` fetch renders nothing and says nothing. Not
 *   popping is not a claim about content (unlike a 「暂无公告」 list), so this
 *   must not add a failure banner to the dashboard or double-count its sources.
 */

type PopupNotice = {
  id: number;
  title: string;
  content: string;
  imgUrl?: string | null;
  createdAt: string;
};

/** Dismissals live in localStorage so a read notice does not re-pop on every visit. */
const DISMISSED_KEY = 'shiyu_notice_dismissed';
/** Cap the tombstone list: an id that old is a notice nobody will see again. */
const DISMISSED_MAX = 50;

function readDismissed(): Set<number> {
  const out = new Set<number>();
  try {
    const raw = window.localStorage.getItem(DISMISSED_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        const id = Number(entry?.id);
        if (Number.isFinite(id) && id > 0) out.add(id);
      }
    }
  } catch {
    /* private mode or corrupt JSON: worst case the notice shows once more */
  }
  return out;
}

function writeDismissed(ids: Set<number>) {
  try {
    // Newest last, so trimming keeps the most recent dismissals.
    const list = [...ids].slice(-DISMISSED_MAX).map((id) => ({ id }));
    window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(list));
  } catch {
    /* nothing else depends on this */
  }
}

export default function PopupNoticeDialog() {
  const { locale } = useLanguage();
  const copy = useUiCopy();
  const [notice, setNotice] = useState<PopupNotice | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      let dismissed: Set<number>;
      try {
        dismissed = readDismissed();
      } catch {
        dismissed = new Set();
      }
      try {
        const res = await axios.get('/api/public/notices');
        if (cancelled || !Array.isArray(res.data)) return;
        // The server keeps at most one active popup; the filter is belt and braces.
        const candidate = res.data.find(
          (item: { type?: string; status?: string; id?: number }) =>
            item?.type === 'popup' &&
            item?.status === 'active' &&
            typeof item?.id === 'number' &&
            !dismissed.has(item.id),
        ) as PopupNotice | undefined;
        if (!candidate) return;
        setNotice(candidate);
        setOpen(true);
      } catch (error) {
        // Same shape settleLoads logs, so the sweep's console-noise filter still
        // recognises it as provoked rather than unexpected.
        console.error('Failed to load popup notices', error);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const dismiss = useCallback(() => {
    setOpen(false);
    if (notice) {
      const next = readDismissed();
      next.add(notice.id);
      writeDismissed(next);
    }
  }, [notice]);

  if (!notice) return null;

  const image = localImageOrEmpty(notice.imgUrl);

  return (
    <UpDialogShell
      open={open}
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
      className="max-h-[calc(100dvh-2rem)] gap-0 overflow-hidden rounded-2xl border-border/70 bg-popover/95 p-0 shadow-2xl backdrop-blur-xl sm:max-w-lg"
    >
      {image ? (
        // `<img>` on purpose: `images.unoptimized` is on, so next/image adds
        // nothing here, and a failed load should just collapse the banner.
        /* eslint-disable-next-line @next/next/no-img-element */
        <img
          src={image}
          alt=""
          className="max-h-52 w-full object-cover"
          onError={(event) => {
            event.currentTarget.style.display = 'none';
          }}
        />
      ) : null}

      <UpDialogHeader className="border-b border-border/60 p-5 pr-12">
        <UpDialogDescription className="flex items-center gap-2 text-xs">
          <Megaphone className="h-3.5 w-3.5 shrink-0 text-orange-300" aria-hidden="true" />
          <span>{copy.ui_notice_eyebrow}</span>
          <time
            className="tabular-nums"
            dateTime={notice.createdAt}
            title={new Date(notice.createdAt).toLocaleString(localeDateTag(locale))}
          >
            {new Date(notice.createdAt).toLocaleDateString(localeDateTag(locale))}
          </time>
        </UpDialogDescription>
        <UpDialogTitle className="text-base">{notice.title}</UpDialogTitle>
      </UpDialogHeader>

      <div className="max-h-[50vh] overflow-y-auto p-5">
        {/*
          Plain text, matching the announcements list page. The admin editor is
          Markdown, but rendering it here and not there would show the same
          notice two different ways; `whitespace-pre-wrap` keeps the operator's
          line breaks exactly as typed.
        */}
        <p className="whitespace-pre-wrap text-sm leading-7 text-foreground/75">{notice.content}</p>
      </div>

      <UpDialogFooter className="border-t border-border/60 p-4">
        <button
          type="button"
          onClick={dismiss}
          className="inline-flex h-9 items-center justify-center rounded-full bg-orange-400 px-5 text-sm font-semibold text-black transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          {copy.ui_notice_dismiss}
        </button>
      </UpDialogFooter>
    </UpDialogShell>
  );
}
