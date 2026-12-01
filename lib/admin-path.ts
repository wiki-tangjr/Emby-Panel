/**
 * 「后台路径」(`admin_path`) 的归一化与匹配规则。
 *
 * 后台设置页承诺「修改后将会改变原有的admin路径」。实现方式是让自定义路径
 * 在 `proxy.ts` 里 **rewrite** 到内部真实的 `/admin/*` 路由树，而不是移动
 * `app/admin` 目录：
 * - 移动目录会同时改掉所有 `/api/admin/*` 的既有契约，风险和改动面都大得多；
 * - rewrite 让页面组件看到的 pathname 仍是它编译期认知的 `/admin/...`，
 *   所以布局中的 `pathname === '/admin/login'` 等判断继续成立，不需要给每个
 *   页面注入"当前后台前缀"。
 *
 * 为安全起见，路径只允许单段字母/数字/连字符/下划线，拒绝斜杠、点号与保留段
 * （`api`、`_next`、`login` 等），否则一个管理设置就能把整站路由改坏。
 */

export const ADMIN_PATH_DEFAULT = 'admin';

/** 不能被运营者占用的路径段（会与现有路由或框架目录冲突）。 */
const RESERVED_ADMIN_PATHS = new Set([
  'api',
  'login',
  'register',
  'signup',
  'forgot-password',
  'user',
  'stream',
  'pricing',
  'speed',
  'docs',
  'pub',
  'browser',
  'unsubscribe',
  'admin',
  '_next',
]);

/**
 * 把设置值归一化成可用的单段路径；非法值回落到 `admin`。
 *
 * 返回 null 表示"用了非法的自定义值是故意的"还是"回落"无法区分，
 * 因此单独导出 `isValidAdminPath` 给校验调用方使用。
 */
export function normalizeAdminPath(raw: string | null | undefined): string {
  const value = String(raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  return isValidAdminPath(value) ? value : ADMIN_PATH_DEFAULT;
}

export function isValidAdminPath(value: string): boolean {
  return /^[a-z0-9_-]{1,64}$/i.test(value) && !RESERVED_ADMIN_PATHS.has(value.toLowerCase());
}

/**
 * 把 `/my-path/users` 映射回内部 `/admin/users`；非后台路径返回 null。
 */
export function rewriteToInternalAdmin(pathname: string, adminPath: string): string | null {
  if (pathname !== `/${adminPath}` && !pathname.startsWith(`/${adminPath}/`)) return null;
  const rest = pathname.slice(adminPath.length + 1);
  return rest ? `/admin${rest}` : '/admin';
}

/** 生成对外的后台路径（用于重定向与登录跳转）。 */
export function externalAdminPath(path: string, adminPath: string): string {
  return `/${adminPath}${path.startsWith('/') ? path : `/${path}`}`;
}
