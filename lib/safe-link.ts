/**
 * 管理员可配置的外链一律经过这里再进 `href`。
 *
 * 后台设置页把 `site_docs_url`、`tg_support_url`、`app_download_*` 等键原样存进
 * `SystemSetting`，前台直接当 `href` 渲染。`href` 不经过滤时，`javascript:alert(1)`
 * 就是一次点击即触发的**存储型 XSS**：受害者是会员，注入者是任何一个拿到后台的人
 * （也包括被盗用的后台会话）。React 的 JSX 转义只处理文本节点，属性值里的
 * URL scheme 它不管。
 *
 * 判定口径刻意保守——只放行「站点内相对路径」与「http(s)」两类，其余全部拒绝：
 *
 * 1. 相对路径必须以单个 `/` 开头，`//host` 与 `/\host` 都算协议相对 URL，能跳到
 *    任意站点，因此排除。
 * 2. 先剥掉所有控制字符与空白再解析 scheme。`java\tscript:` 与
 *    `  javascript:` 在浏览器地址栏里仍会被当成 javascript 执行，直接
 *    `startsWith('javascript:')` 是挡不住的。
 * 3. 用 `URL` 解析取 `protocol`，而不是字符串前缀比较：解析器认得的才算数，
 *    避免自己写正则漏掉某个等价写法。
 *
 * 返回 `null` 表示这个值不能作为链接渲染（调用方应改渲染成纯文本或整项隐藏），
 * 这样「配置错了」表现为链接消失，而不是一个点了才报错的死链。
 */

/** 会破坏 scheme 判定、但浏览器会先剥掉的字符。 */
const STRIP_RE = /[\u0000-\u0020\u007F]+/g;

/** 允许直接跳走的协议；`mailto` 用于客服邮箱，其余一律拒。 */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** Known upstream destinations must never become customer-facing links. */
const UPSTREAM_TELEGRAM_HANDLES = new Set(['uhdnow', 'uhd_chat', 'uhdhelper_bot', 'uhdnow_bot']);

/** Normalize an operator-owned Telegram bot username before building a deep link. */
export function safeTelegramBotUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const username = value.trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{5,32}$/.test(username)) return null;
  return UPSTREAM_TELEGRAM_HANDLES.has(username.toLowerCase()) ? null : username;
}

function isUpstreamDestination(parsed: URL): boolean {
  const hostname = parsed.hostname.toLowerCase();
  if (hostname === 'uhdnow.com' || hostname.endsWith('.uhdnow.com')) return true;
  if (hostname !== 't.me' && hostname !== 'telegram.me') return false;
  const handle = parsed.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  return UPSTREAM_TELEGRAM_HANDLES.has(handle);
}

export function safeHref(value: unknown): string | null {
  if (typeof value !== 'string') return null;

  const trimmed = value.replace(STRIP_RE, '');
  if (!trimmed) return null;

  // 站点内相对路径：单个 `/` 开头，且不是 `//` 或 `/\`（协议相对 URL）。
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.startsWith('/\\')) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // 解析不了说明它既不是绝对 URL 也不是以 `/` 开头的路径，例如 `www.x.com`。
    // 浏览器会把它当相对路径解析，等价于跳到本站某个不存在的地址，不如直接拒掉。
    return null;
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol) || isUpstreamDestination(parsed)) return null;
  return trimmed;
}

/**
 * 播放入口只允许站内路径或 HTTP(S)。
 *
 * `safeHref` 还允许客服用途的 `mailto:`，但把它用于播放线路会让侧栏、复制线路和
 * 测速列表都得到一个浏览器无法播放的地址，因此媒体配置使用更窄的口径。
 */
export function safeMediaHref(value: unknown): string | null {
  const href = safeHref(value);
  if (!href || href.toLowerCase().startsWith('mailto:')) return null;
  return href;
}

/** A configured site base used in messages must be an operator-owned HTTP(S) URL. */
export function safeSiteUrl(value: unknown): string {
  const href = safeHref(value);
  if (!href || !/^https?:\/\//i.test(href)) return '';
  return href.replace(/\/$/, '');
}

/**
 * 站外链接的 `target`/`rel`。
 *
 * 只有真正跳出本站（http/https）才加 `_blank`：站内路径开新标签反而破坏返回手势，
 * 而且 `noopener noreferrer` 是 `_blank` 的必配项（否则新页面能通过
 * `window.opener` 反过来改写本页地址）。
 */
export function externalLinkProps(href: string): { target?: string; rel?: string } {
  if (href.startsWith('/')) return {};
  return { target: '_blank', rel: 'noopener noreferrer' };
}
