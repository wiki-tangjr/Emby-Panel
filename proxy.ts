
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import jwt from 'jsonwebtoken';
import { getSafeModeConfig, isBlockedBySafeMode } from '@/lib/safe-mode';
import { externalAdminPath, normalizeAdminPath, rewriteToInternalAdmin } from '@/lib/admin-path';
import {
  isAdminApiAllowed,
  isAdminPageAllowed,
  resolveAdminAccessRole,
  type AdminAccessRole,
} from '@/lib/admin-permissions';
import { getJwtSecret } from '@/lib/jwt-secret';
import { prisma } from '@/lib/prisma';

type AdminAccess = {
  authenticated: boolean;
  role: AdminAccessRole | null;
};

// A custom admin path rewrites to the internal `/admin/*` route tree. The
// rewritten request passes through middleware again, so it needs a private
// query marker to distinguish that internal hop from a user visiting the old
// `/admin` URL (which should still redirect to the configured public path).
const INTERNAL_ADMIN_REWRITE = '__admin_rewrite';

async function resolveAdminAccess(token: string | undefined): Promise<AdminAccess> {
  if (!token) return { authenticated: false, role: null };

  let decoded: jwt.JwtPayload;
  try {
    const verified = jwt.verify(token, getJwtSecret());
    if (!verified || typeof verified !== 'object') return { authenticated: false, role: null };
    decoded = verified;
  } catch {
    return { authenticated: false, role: null };
  }

  const id = Number(decoded.id);
  // The seeded platform administrator may legitimately use SQLite's first id (0).
  // Reject only malformed/negative ids so that the custom admin path does not
  // bounce that administrator back to the login page after a successful login.
  if (!Number.isInteger(id) || id < 0) return { authenticated: false, role: null };

  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, role: true, adminRole: true, sessionsInvalidBefore: true, isDisabled: true },
  });
  if (!user || user.isDisabled) return { authenticated: false, role: null };

  // 页面由代理层保护，不能只验签而漏掉和 getSession() 相同的撤销语义。
  const jti = typeof decoded.jti === 'string' ? decoded.jti : null;
  if (jti) {
    const row = await prisma.session.findUnique({
      where: { id: jti },
      select: { userId: true, expiresAt: true },
    });
    if (!row || row.userId !== user.id || row.expiresAt.getTime() <= Date.now()) {
      return { authenticated: false, role: null };
    }
  }
  const issuedAt = typeof decoded.iat === 'number' ? decoded.iat : null;
  if (issuedAt !== null && user.sessionsInvalidBefore) {
    const invalidBeforeSeconds = Math.floor(user.sessionsInvalidBefore.getTime() / 1000);
    if (issuedAt < invalidBeforeSeconds) return { authenticated: false, role: null };
  }

  return { authenticated: true, role: resolveAdminAccessRole(user) };
}

export async function proxy(request: NextRequest) {
  const token = request.cookies.get('token')?.value;
  const path = request.nextUrl.pathname;
  const config = await getSafeModeConfig();
  const adminPath = config.adminPath || normalizeAdminPath('admin');

  // 「安全模式」在最前面判定，且必须覆盖静态资源以外的所有路径：后台登录页、
  // API 与尚未存在的路由都同样属于「绑定本站点的域名访问」。数据库读失败时该
  // 函数放行（见 lib/safe-mode.ts），避免一次 SQLite 抖动把全站变成 403。
  if (await isBlockedBySafeMode(request)) {
    return new NextResponse('Forbidden', {
      status: 403,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }

  // 自定义后台路径：`/my-path/users` 内部 rewrite 成 `/admin/users`，页面与
  // API 契约完全不变；旧 `/admin` 仍保留登录保护，未配置时它就是正式路径。
  const customAdmin = adminPath !== 'admin';
  const internalAdminPath = rewriteToInternalAdmin(path, adminPath);
  const isLegacyAdmin = path === '/admin' || path.startsWith('/admin/');
  const isAdminApi = path === '/api/admin' || path.startsWith('/api/admin/');
  const guardedInternalAdminPath = customAdmin ? internalAdminPath : (isLegacyAdmin ? path : null);

  // 后台权限必须先于 rewrite / redirect 执行。否则媒体管理员虽然菜单被隐藏，
  // 仍能直接保存一个后台 URL 或调用 `/api/admin/*` 绕过前端。
  if (isAdminApi) {
    const access = await resolveAdminAccess(token);
    if (!access.authenticated) {
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
    }
    if (!access.role || !isAdminApiAllowed(access.role, path)) {
      return NextResponse.json({ ok: false, error: 'Forbidden' }, { status: 403 });
    }
  }

  if (guardedInternalAdminPath && guardedInternalAdminPath !== '/admin/login') {
    const access = await resolveAdminAccess(token);
    if (!access.authenticated) {
      return NextResponse.redirect(new URL(`/${adminPath}/login`, request.url));
    }
    if (!access.role) {
      return NextResponse.redirect(new URL('/user', request.url));
    }
    if (!isAdminPageAllowed(access.role, guardedInternalAdminPath)) {
      return NextResponse.redirect(new URL(externalAdminPath('/media-assets', adminPath), request.url));
    }
  }

  if (customAdmin && internalAdminPath) {
    // The public custom login path is a real login entry point for anonymous
    // visitors, but an already authenticated administrator must not see the
    // internal login page. Redirect before the rewrite because a rewritten
    // request is not guaranteed to re-enter this proxy with the original
    // public pathname.
    if (internalAdminPath === '/admin/login' && token) {
      return NextResponse.redirect(new URL(`/${adminPath}`, request.url));
    }
    if (!token) {
      if (internalAdminPath !== '/admin/login') {
        return NextResponse.redirect(new URL(`/${adminPath}/login`, request.url));
      }
    }
    const rewriteUrl = request.nextUrl.clone();
    rewriteUrl.pathname = internalAdminPath;
    rewriteUrl.searchParams.set(INTERNAL_ADMIN_REWRITE, '1');
    const rewriteHeaders = new Headers(request.headers);
    rewriteHeaders.set('x-admin-public-path', `/${adminPath}`);
    return NextResponse.rewrite(rewriteUrl, { request: { headers: rewriteHeaders } });
  }

  // 自定义路径生效后，旧 `/admin` 一律 308 到新路径，避免出现两套可访问入口。
  if (customAdmin && isLegacyAdmin && request.nextUrl.searchParams.get(INTERNAL_ADMIN_REWRITE) !== '1') {
    const suffix = path.slice('/admin'.length);
    // query 不包含在 pathname 里；漏掉它会让 `/admin/users?user_id=...` 这种带
    // 深链参数的收藏/通知链接跳到列表根，用户需要重新搜索一次。
    return NextResponse.redirect(new URL(`/${adminPath}${suffix}${request.nextUrl.search}`, request.url), 308);
  }

  if (isLegacyAdmin) {
    if (path === '/admin/login') {
      if (token) {
        return NextResponse.redirect(new URL('/admin', request.url));
      }
      return NextResponse.next();
    }

    if (!token) {
      return NextResponse.redirect(new URL('/admin/login', request.url));
    }
  }

  // `/user/*` is the user-center route space. The legacy dashboard tree is gone:
  // `next.config.ts` redirects its old links to `/user/*` before middleware runs,
  // so no compatibility branch is needed here.
  // `/speed` stays public upstream: an unauthenticated visit renders the page
  // chrome with a non-dismissible sign-in dialog instead of bouncing to /login.
  if (path.startsWith('/user') || path.startsWith('/stream') || path.startsWith('/agent')) {
    if (!token) {
      return NextResponse.redirect(new URL('/login', request.url));
    }
  }

  return NextResponse.next();
}

export const config = {
  // 安全模式是站点级访问控制，不能只挂在登录区。排除 Next 的构建产物与
  // favicon，避免每次静态资源请求都进代理；页面、API、上传等仍全部覆盖。
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
