import clsx, { type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Upstream's `cn` (assets/utils-*.js) is exactly `twMerge(clsx(...))`.
 *
 * Keeping tailwind-merge matters for the ported markup: upstream relies on the
 * caller's utility classes beating a primitive's defaults (for example the
 * plaza search button passes `active:-translate-y-1/2` over the outline
 * variant's `active:translate-y-px`). Merging resolves those conflicts the
 * same way instead of depending on CSS source order.
 */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export default cn;
