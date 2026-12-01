'use client';

import clsx from 'clsx';

/**
 * Port of upstream's StickyFilterBar (assets/StickyFilterBar-BotH75Yu.js).
 *
 * Sits directly under the 72px header, scrolls with the page until it sticks,
 * and carries the gold `chrome-seam-top` hairline. `--pg-surface-alpha` is
 * raised to .7 so the tabs stay readable over scrolling posters.
 */
export default function StickyFilterBar({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={clsx(
        'pg-surface chrome-seam-top lib-hairline sticky top-[var(--header-h)] z-20 mb-8 border-b',
        '[--pg-surface-alpha:0.7]',
        className
      )}
    >
      <div className="mx-auto max-w-[1800px] px-4 py-3 sm:px-6 lg:px-10">{children}</div>
    </div>
  );
}
