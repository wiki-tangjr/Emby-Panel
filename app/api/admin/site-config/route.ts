import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { assertLocalImagePath } from '@/lib/local-assets';
import { existingLocalImageOrEmpty } from '@/lib/local-assets.server';
import { readJsonBody } from '@/lib/request-json';
import { invalidateSafeModeCache } from '@/lib/safe-mode';

/**
 * Telegram 键里只有一小部分可以给前台用。
 *
 * 早先这里是 `key.startsWith('tg_')` 一刀切公开 —— 运营者一进后台点保存，
 * `tg_bot_token` / `tg_webhook_secret` / `tg_admin_chat_id` 就会带上 isPublic=1，
 * 随后任何人 GET /api/public/config 都能读到 Bot Token（可冒充机器人发消息）和
 * webhook 密钥（可伪造 update 把任意 chat 绑到任意账号）。改成白名单：只有确实要
 * 渲染在页面上的链接/开关才公开，凭据类一律留在服务端。
 */
const TG_PUBLIC_KEYS = new Set([
  'tg_group_url',
  'tg_channel_url',
  'tg_support_url',
  'tg_official_bot_url',
]);

/**
 * 前台 Header 的社区菜单只读这两个键。
 *
 * 这里**不能**再写 `key.startsWith('social_')`：早前后台同时提供 Twitter/X 与
 * Discord 两组开关，而 2026-09-21 核对上游 bundle 后确认上游前端只渲染四个写死的
 * Telegram 入口（`t.me/UHDNOW`、`t.me/uhd_chat`、`t.me/uhdhelper_bot`、
 * `t.me/uhdnow_bot`），压根没有 Twitter/Discord。那两组开关已从设置页摘除，公开
 * 白名单同步收紧成显式清单，免得以后再冒出一个「编辑了却不生效」的社交键。
 */
const SOCIAL_PUBLIC_KEYS = new Set([
  'social_telegram',
  'social_telegram_enabled',
]);

// Get all settings (admin only)
export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const settings = await prisma.systemSetting.findMany();
    // Convert array to object for easier frontend consumption
    const settingsMap = settings.reduce((acc, curr) => {
      acc[curr.key] = curr.key === 'site_logo' || curr.key.startsWith('app_icon_')
        ? existingLocalImageOrEmpty(curr.value)
        : curr.value;
      return acc;
    }, {} as Record<string, string>);
    
    return NextResponse.json(settingsMap);
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch settings' }, { status: 500 });
  }
}

// Update settings
export async function POST(request: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    // 解析失败报 400 而不是 500：dev 下 webpack 在请求飞行中重建路由模块会把
    // 请求体截断成空串，直接 `request.json()` 会抛
    // `SyntaxError: Unexpected end of JSON input` 并被下面的兜底 catch 记成 500，
    // 让「客户端发了坏 body」和「服务端真故障」在监控里长得一模一样。
    const parsed = await readJsonBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    // 数组/null 也能通过 JSON.parse，但 Object.entries 对它们没有意义
    // （null 还会抛 TypeError → 又一个伪装成 500 的 400）。
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const updates = [];
    const imageSettingKeys = new Set([
      'site_logo',
      'app_icon_android',
      'app_icon_ios',
      'app_icon_windows',
      'app_icon_mac',
      'app_icon_tv',
      'app_icon_apple_tv',
    ]);

    for (const [key, value] of Object.entries(body)) {
      const normalizedValue = imageSettingKeys.has(key)
        ? assertLocalImagePath(value, key)
        : String(value);
      // Determine if public based on key prefix or explicit list
      const isPublic = key.startsWith('site_') ||
                       key.startsWith('app_') ||
                       SOCIAL_PUBLIC_KEYS.has(key) ||
                       TG_PUBLIC_KEYS.has(key) ||
                       // 前台「绑定引导」横幅要读它（见 UserSecurityPage）。
                       key === 'enable_tg_bind_guide' ||
                       key === 'media_lines' ||
                       key === 'team_management_enabled' ||
                       // 前台每一处金额都要按这两个键取符号（lib/currency.ts）。
                       // 此前它们不在白名单里，`/api/public/config` 从不下发，
                       // 于是 `app/pricing/page.tsx` 那行 `config.currency_symbol`
                       // 永远读到 undefined —— 后台改符号，前台一个字符都不变。
                       key === 'currency_symbol' ||
                       key === 'currency_unit' ||
                       key === 'register_invite_required';
      
      updates.push(
        prisma.systemSetting.upsert({
          where: { key },
          update: { value: normalizedValue, isPublic },
          create: { key, value: normalizedValue, isPublic }
        })
      );
    }

    await prisma.$transaction(updates);
    if ('safe_mode' in body || 'site_url' in body || 'admin_path' in body) invalidateSafeModeCache();
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof Error && error.message.includes('local image path')) {
      return NextResponse.json({ error: '图片必须使用本地路径，例如 /logo.png、/assets/... 或 /uploads/...' }, { status: 400 });
    }
    return NextResponse.json({ error: 'Failed to update settings' }, { status: 500 });
  }
}
