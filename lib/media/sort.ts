/**
 * Upstream's pagination / sorting contract, ported verbatim.
 *
 * Kept separate from the data source so the browser can re-sort an
 * already-fetched page without another request.
 */

import type { ItemPage, MediaLibraryItem, SortKey, SortOrder } from './types';

export const SORT_KEYS: SortKey[] = ['release_date', 'title', 'rating', 'asset_updated_at', 'hot'];

/** Upstream `w`: every sort defaults to descending except the title sort. */
export function defaultSortOrder(key: SortKey): SortOrder {
  return key === 'title' ? 'asc' : 'desc';
}

export function normalizeSortKey(value: string | null): SortKey {
  return SORT_KEYS.includes(value as SortKey) ? (value as SortKey) : 'release_date';
}

export function normalizeSortOrder(value: string | null, key: SortKey): SortOrder {
  return value === 'asc' || value === 'desc' ? value : defaultSortOrder(key);
}

function compare(a: MediaLibraryItem, b: MediaLibraryItem, key: SortKey, order: SortOrder) {
  let delta = 0;
  if (key === 'title') delta = a.title.localeCompare(b.title, 'zh-Hans-CN');
  else if (key === 'rating') delta = a.rating - b.rating;
  else if (key === 'hot') delta = a.hot - b.hot;
  else if (key === 'asset_updated_at') delta = a.asset_updated_at.localeCompare(b.asset_updated_at);
  else delta = a.release_date.localeCompare(b.release_date);
  return order === 'asc' ? delta : -delta;
}

/** Sorts a set of decorated items with upstream's comparator (persons page). */
export function sortItems(
  items: MediaLibraryItem[],
  sortBy: SortKey = 'release_date',
  sortOrder: SortOrder = 'desc'
): MediaLibraryItem[] {
  return [...items].sort((a, b) => compare(a, b, sortBy, sortOrder));
}
