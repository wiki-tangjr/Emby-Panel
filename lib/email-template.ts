/**
 * 邮件模板主题渲染器（同构：不依赖 prisma / nodemailer / fs）。
 *
 * 后台「邮箱设置 → 邮件模板风格」(`email_template_theme`) 此前是一个死开关：
 * 设置页能改、预览弹窗按主题渲染，但**真实发信路径从不读它**——
 * `lib/notify.ts` 把正文塞进裸 `<pre>`、各验证码路由直接发 `<p>` 片段。
 * 结果是「预览是 dark 主题、用户收到的却是无样式邮件」这种典型的不一致。
 *
 * 这里把三种主题的 chrome（卡片 / 配色 / 页眉 / 站点标识）抽成纯函数，
 * **后台预览与 `sendEmail` 共用同一个渲染器**，于是预览所见即用户所得。
 * bodyHtml 是调用方已经拼好的内容片段（验证码段落、通知正文等），
 * 本函数只负责套上主题外壳，不解释 body 内部结构。
 */

export type EmailTheme = 'modern' | 'classic' | 'dark';

/** 后台 Select 的三个值；未知/缺省一律回落到 modern，绝不抛错。 */
export function normalizeEmailTheme(value?: string | null): EmailTheme {
  const raw = String(value ?? '').trim().toLowerCase();
  return raw === 'classic' || raw === 'dark' ? raw : 'modern';
}

const COMMON_STYLES = [
  "font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;",
  'line-height: 1.6;',
  'color: #333;',
  'max-width: 600px;',
  'margin: 0 auto;',
  'padding: 20px;',
].join(' ');

/** 站点标识块取站点名首字（中文 BMP 单码元，slice(0,1) 足够；空名回落「视」）。 */
function siteInitial(siteName: string) {
  const first = (siteName || '').trim().slice(0, 1);
  return first || '视';
}

/**
 * 把一段 body HTML 套进所选主题的外壳。`siteName` 用于页眉 / 标识块，
 * 与真实站点名一致（readSmtpConfig 已按 site_name || site_title || 视屿影业 解析）。
 */
export function renderEmailShell(theme: EmailTheme, siteName: string, bodyHtml: string): string {
  const name = (siteName || '').trim() || '视屿影业';

  if (theme === 'classic') {
    return (
      `<div style="${COMMON_STYLES} border: 1px solid #eee;">` +
        `<div style="border-bottom: 2px solid #333; padding-bottom: 20px; margin-bottom: 30px;">` +
          `<h1 style="margin: 0; font-size: 24px;">${name}</h1>` +
        `</div>` +
        bodyHtml +
      `</div>`
    );
  }

  if (theme === 'dark') {
    // dark 主题下正文色要翻亮，否则深底深字读不了。调用方片段里的内联深色
    // （如验证码的 #007bff）无法在此统一改写，但外壳本身保证可读对比度。
    return (
      `<div style="${COMMON_STYLES} background-color: #1a1a1a; color: #e0e0e0;">` +
        `<div style="background-color: #2d2d2d; padding: 40px; border-radius: 8px; border: 1px solid #404040; color: #e0e0e0;">` +
          `<div style="text-align: center; margin-bottom: 30px;">` +
            `<h1 style="margin: 0; color: #f4a259;">${name}</h1>` +
          `</div>` +
          `<div style="color: #e0e0e0;">${bodyHtml}</div>` +
        `</div>` +
      `</div>`
    );
  }

  // modern（默认）：浅灰底 + 白色卡片 + 渐变标识块。
  // 标识块只取首字，故其后必须补完整站点名：真实邮件正文是片段（如验证码段落），
  // 不含署名；默认主题若只画方块，收件人看到的就是无品牌的匿名邮件。
  return (
    `<div style="${COMMON_STYLES} background-color: #f9f9f9; border-radius: 10px;">` +
      `<div style="background-color: #ffffff; padding: 40px; border-radius: 8px; box-shadow: 0 2px 10px rgba(0,0,0,0.05);">` +
        `<div style="text-align: center; margin-bottom: 30px;">` +
          `<div style="width: 50px; height: 50px; background: linear-gradient(135deg, #f4a259 0%, #ff8e4a 46%, #3e8cff 100%); border-radius: 12px; display: inline-flex; align-items: center; justify-content: center; color: white; font-weight: bold; font-size: 24px;">${siteInitial(name)}</div>` +
          `<h1 style="margin: 12px 0 0; font-size: 22px; color: #333;">${name}</h1>` +
        `</div>` +
        bodyHtml +
      `</div>` +
    `</div>`
  );
}
