/**
 * Parse untrusted list-query pagination without ever handing `NaN`, `Infinity`
 * or an unbounded page size to Prisma.
 *
 * Callers pass the values their endpoint already exposed as defaults and keep
 * the same minimum/maximum accepted by that screen. Invalid input falls back
 * instead of throwing because both upstream and our admin tables treat a stale
 * or hand-edited query string as "show the first page", not as an error.
 */
export type PaginationOptions = {
  fallbackPage?: number;
  fallbackPageSize?: number;
  minPage?: number;
  minPageSize?: number;
  maxPageSize?: number;
  /** Optional upper bound for page numbers; callers can keep it unpublished. */
  maxPage?: number;
};

export type Pagination = {
  page: number;
  pageSize: number;
};

/** Truncate positive-safe page counts while preserving caller-specific bounds. */
export function parsePagination(
  rawPage: unknown,
  rawPageSize: unknown,
  options: PaginationOptions = {},
): Pagination {
  const {
    fallbackPage = 1,
    fallbackPageSize = 10,
    minPage = 1,
    minPageSize = 1,
    maxPageSize = 100,
    maxPage = Number.MAX_SAFE_INTEGER,
  } = options;

  const pageProvided = rawPage !== null && rawPage !== undefined && rawPage !== '';
  const sizeProvided = rawPageSize !== null && rawPageSize !== undefined && rawPageSize !== '';
  const pageNumber = pageProvided ? Number(rawPage) : fallbackPage;
  const sizeNumber = sizeProvided ? Number(rawPageSize) : fallbackPageSize;
  const safePage = Number.isFinite(pageNumber) ? Math.trunc(pageNumber) : fallbackPage;
  const safeSize = Number.isFinite(sizeNumber) ? Math.trunc(sizeNumber) : fallbackPageSize;

  return {
    page: Math.min(maxPage, Math.max(minPage, safePage)),
    pageSize: Math.min(maxPageSize, Math.max(minPageSize, safeSize)),
  };
}
