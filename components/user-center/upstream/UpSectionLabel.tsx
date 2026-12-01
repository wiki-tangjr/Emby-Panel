'use client';

import type { ElementType, HTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

/**
 * Upstream's `S` (assets/section-label-*.js). The team console only uses the
 * default `portal` tone; `page` / `media` are kept so other ported bundles can
 * share this instead of re-inlining the class strings.
 */
const TONES = {
  portal: 'text-xs font-semibold uppercase text-muted-foreground',
  page: 'text-label uppercase tracking-[0.18em] text-content-muted',
  media: 'text-label uppercase tracking-[0.18em] text-on-media-muted',
} as const;

export type UpSectionLabelTone = keyof typeof TONES;

interface UpSectionLabelProps extends HTMLAttributes<HTMLElement> {
  /** Defaults to `div`, matching upstream's `as ?? 'div'`. */
  as?: ElementType;
  tone?: UpSectionLabelTone;
}

export function UpSectionLabel({ as, tone = 'portal', className, ...props }: UpSectionLabelProps) {
  const Tag = (as ?? 'div') as ElementType;
  return <Tag className={cn(TONES[tone], className)} {...props} />;
}

export default UpSectionLabel;
