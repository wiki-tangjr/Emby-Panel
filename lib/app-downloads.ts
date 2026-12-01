import { safeHref } from './safe-link';
import { whiteLabelText } from './white-label-text';

/**
 * 后台「APP 设置」客户端下载配置的派生层。
 *
 * 这批键（`app_download_*` / `app_version_*` / `app_icon_*` / `app_download_notice`）
 * 曾经只存在于后台：设置页能改、`isPublic` 判定按 `key.startsWith('app_')` 把它们
 * 公开到 `/api/public/config`，但前台**没有任何一行代码读它们** —— 而设置页那句
 * 「显示在教程页面 APP 下载区域下方的温馨提示」是一份从未兑现的承诺。这是本仓反复
 * 出现的「谎言开关」模式：界面写着会发生什么，生效路径里没人执行。
 *
 * 把派生逻辑放进纯函数而不是写在组件里，是为了两件事：
 * 1. 组件只负责渲染，判定口径可以被 Node 直接断言（不开浏览器、不依赖 DOM）；
 * 2. 顺序、去重、URL 校验这些**不变量**只有一份实现，前后台不会出现第二套口径。
 *
 * 平台顺序与后台设置页的渲染顺序逐字一致（Android → iOS → Windows → macOS →
 * Android TV → Apple TV）：运营者在后台看到的排列，就是会员在前台看到的排列。
 */

/** 与 `app/admin/settings/page.tsx` 的 `AppSettingItem` 列表一一对应。 */
export const APP_PLATFORMS = [
  { key: 'android', label: 'Android' },
  { key: 'ios', label: 'iOS' },
  { key: 'windows', label: 'Windows' },
  { key: 'mac', label: 'macOS' },
  { key: 'tv', label: 'Android TV' },
  { key: 'apple_tv', label: 'Apple TV' },
] as const;

export type AppPlatformKey = (typeof APP_PLATFORMS)[number]['key'];

export type AppDownload = {
  key: AppPlatformKey;
  label: string;
  /** 已通过 `safeHref` 校验，可直接进 `href`。 */
  url: string;
  /** 后台没填版本号时为 `null`，渲染方要隐藏版本号而不是显示空白。 */
  version: string | null;
  /** 已通过 `localImageOrEmpty` 归一，为空串表示没上传图标。 */
  icon: string;
};

/**
 * 只返回「有下载链接」的平台。
 *
 * 版本号与图标都是可选装饰，缺了照样能下载；但**没有链接的平台不能出现在列表里** ——
 * 一个点了没反应的图标比整项消失更糟（会员会以为是自己网络坏了）。
 */
export function collectAppDownloads(
  config: Record<string, string> | null | undefined,
): AppDownload[] {
  if (!config || typeof config !== 'object') return [];

  const downloads: AppDownload[] = [];
  for (const platform of APP_PLATFORMS) {
    const url = safeHref(config[`app_download_${platform.key}`]);
    if (!url) continue;

    const version = String(config[`app_version_${platform.key}`] ?? '').trim();
    downloads.push({
      key: platform.key,
      label: platform.label,
      url,
      version: version || null,
      icon: String(config[`app_icon_${platform.key}`] ?? '').trim(),
    });
  }
  return downloads;
}

/**
 * 下载提示的默认文案，**后台 textarea 与前台渲染共用这一份**。
 *
 * 为什么必须共用：设置页原本是
 * `value={settings['app_download_notice'] || '<一大段默认文案>'}` —— 默认值只存在于
 * 输入框的显示层，库里并没有这一行。于是运营者打开后台看见满屏提示文案、以为会员也
 * 看得见，而 `/api/public/config` 返回的是空，前台一行都不渲染。只要他不去点一次
 * 保存，这个默认值就永远不会生效。这跟「谎言开关」是同一个病：**界面显示什么，生效
 * 行为就必须是什么**。把默认值提到这里，两端读同一个常量，结构上不可能再分叉。
 */
export const APP_DOWNLOAD_NOTICE_DEFAULT = [
  '部分客户端下载链接（如 Google Play、App Store）可能需要网络代理（梯子）才能正常访问，请自行准备网络环境。',
  '苹果设备（iOS、macOS、Apple TV）的客户端通常需要非中国区 Apple ID 并在 App Store 购买下载，本站不提供免费下载或共享账号，请自行购买。',
].join('\n');

/**
 * 下载提示按行拆成列表项（设置页原文承诺：「每一行会显示为一个列表项」）。
 *
 * 空白行与首尾空白都要清掉：运营者在 textarea 里习惯性敲的回车不该渲染成一个
 * 空 `<li>`（那是一个只有项目符号、没有内容的行）。
 *
 * 键缺失或值为空白时回落到 `APP_DOWNLOAD_NOTICE_DEFAULT`，与后台输入框里看到的
 * 完全一致；运营者若真想一条提示都不显示，填一个空格再保存是不够的（会当空处理并
 * 回落默认）—— 这是刻意的：提示内容关乎付费与合规（苹果设备需自行购买），静默消失
 * 比多显示几行风险大。
 */
export function appDownloadNoticeLines(
  config: Record<string, string> | null | undefined,
): string[] {
  const raw = config && typeof config === 'object' ? config.app_download_notice : '';
  const text = typeof raw === 'string' && raw.trim() ? raw : APP_DOWNLOAD_NOTICE_DEFAULT;
  return text
    .split('\n')
    .map(whiteLabelText)
    .filter((line) => line.length > 0);
}
