import { headers } from 'next/headers';
import AdminLayoutClient from './AdminLayoutClient';
import { normalizeAdminPath } from '@/lib/admin-path';

/**
 * The public admin prefix is decided by proxy.ts before the request is
 * rewritten to the internal /admin route tree. Passing it through a request
 * header keeps the first server render and hydration on the same public URL,
 * so custom-path links never flash or settle on /admin.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const requestHeaders = await headers();
  const publicPath = normalizeAdminPath(requestHeaders.get('x-admin-public-path'));

  return (
    <AdminLayoutClient publicAdminPath={`/${publicPath}`}>
      {children}
    </AdminLayoutClient>
  );
}
