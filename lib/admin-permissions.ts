/**
 * 后台角色与路径权限的唯一事实来源。
 *
 * 这份模块同时被 `proxy.ts`、服务端路由和后台客户端布局引用，因此不能依赖
 * Prisma、Next 请求上下文或任何浏览器 API。角色值来自 User.adminRole：
 * - `super` / 未设置：完整后台权限，保持历史账号行为不变；
 * - `media`：仅内容管理，服务端与菜单使用同一份白名单。
 */

export type AdminAccessRole = 'super' | 'media';

export const MEDIA_ADMIN_PAGE_PATHS = [
  '/admin/media-assets',
  '/admin/notices',
  '/admin/tutorials',
] as const;

export const MEDIA_ADMIN_API_PREFIXES = [
  '/api/admin/media-assets',
  '/api/admin/media-ingest',
  '/api/admin/notices',
  '/api/admin/docs',
  '/api/admin/doc-categories',
  '/api/admin/upload',
] as const;

function matchesPath(pathname: string, allowed: string): boolean {
  return pathname === allowed || pathname.startsWith(`${allowed}/`);
}

/** 把数据库里的 role/adminRole 收敛成代理层可直接判断的两档。 */
export function resolveAdminAccessRole(user: {
  role?: string | null;
  adminRole?: string | null;
} | null | undefined): AdminAccessRole | null {
  if (!user || user.role !== 'admin') return null;
  return user.adminRole === 'media' ? 'media' : 'super';
}

/** 判断内部后台页面路径是否允许访问；调用方应先转换成 `/admin/...`。 */
export function isAdminPageAllowed(role: AdminAccessRole, internalPath: string): boolean {
  if (role === 'super') return true;
  return MEDIA_ADMIN_PAGE_PATHS.some((allowed) => matchesPath(internalPath, allowed));
}

/** 判断 `/api/admin/*` 路径是否允许访问。 */
export function isAdminApiAllowed(role: AdminAccessRole, pathname: string): boolean {
  if (role === 'super') return true;
  return MEDIA_ADMIN_API_PREFIXES.some((allowed) => matchesPath(pathname, allowed));
}
