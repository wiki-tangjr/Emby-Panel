'use client';

import { createContext, createElement, useContext, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { ADMIN_PATH_DEFAULT, isValidAdminPath } from '@/lib/admin-path';

const DEFAULT_ADMIN_BASE = `/${ADMIN_PATH_DEFAULT}`;
const AdminBaseContext = createContext(DEFAULT_ADMIN_BASE);

function normalizePublicBase(raw: string | undefined): string {
  const segment = String(raw ?? '')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  return isValidAdminPath(segment) ? `/${segment}` : DEFAULT_ADMIN_BASE;
}

/**
 * Supplies the public admin prefix observed by the server-side wrapper after
 * proxy.ts rewrites a custom route to the internal /admin tree. Descendant
 * pages use the same provider, so their first render is also prefix-stable.
 */
export function AdminBaseProvider({
  publicPath,
  children,
}: {
  publicPath?: string;
  children: ReactNode;
}) {
  return createElement(
    AdminBaseContext.Provider,
    { value: normalizePublicBase(publicPath) },
    children,
  );
}

// Next's router already causes a render on client navigation. Reading the URL in
// that render is enough; no additional subscription or global listeners needed.
const subscribeToAdminPath = () => () => {};
const getBrowserPath = () => window.location.pathname;

/**
 * Resolve the public admin prefix, including a configured rewrite such as
 * `/studio-console` -> `/admin`. The server wrapper supplies the same prefix
 * used by proxy.ts, avoiding a hydration mismatch in Link href attributes.
 * After hydration, useSyncExternalStore switches to the public browser path so
 * client-side navigation keeps following the address bar.
 */
export function useAdminBase(): string {
  usePathname(); // Subscribe to client-side route changes.
  const serverBase = useContext(AdminBaseContext);
  const getPrerenderedPath = () => serverBase;
  const browserPath = useSyncExternalStore(
    subscribeToAdminPath,
    getBrowserPath,
    getPrerenderedPath,
  );
  const segment = browserPath.split('/').filter(Boolean)[0];
  return segment && isValidAdminPath(segment) ? `/${segment}` : DEFAULT_ADMIN_BASE;
}

/** Current route stripped of the admin prefix (`/studio-console/users` -> `/users`). */
export function adminRelativePath(pathname: string): string {
  const index = pathname.indexOf('/', 1);
  return index === -1 ? '' : pathname.slice(index);
}
