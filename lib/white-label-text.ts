const UPSTREAM_URL_PATTERN = /https?:\/\/(?:[a-z0-9-]+\.)*uhdnow\.com[^\s<>"')\]]*/gi;
const UPSTREAM_TELEGRAM_URL_PATTERN = /https?:\/\/(?:t\.me|telegram\.me)\/(?:uhdnow|uhd_chat|uhdhelper_bot|uhdnow_bot)[^\s<>"')\]]*/gi;
const UPSTREAM_MARKDOWN_LINK_PATTERN = /!?\[[^\]]*\]\((?:https?:\/\/)?(?:[a-z0-9-]+\.)*uhdnow\.com[^)]*\)/gi;
const UPSTREAM_TELEGRAM_MARKDOWN_LINK_PATTERN = /!?\[[^\]]*\]\((?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:uhdnow|uhd_chat|uhdhelper_bot|uhdnow_bot)[^)]*\)/gi;
const UPSTREAM_BRAND_PATTERN = /\b(?:[a-z0-9-]+\.)*uhdnow\.com(?:[\/?#][^\s<>"')\]]*)?|\b(?:UHDNOW|UHD\s+(?:Now|Docs|Service))\b|@(?:uhdnow|uhd_chat|uhdhelper_bot|uhdnow_bot)\b|(?:t\.me|telegram\.me)\/(?:uhdnow|uhd_chat|uhdhelper_bot|uhdnow_bot)\b/gi;

/** Removes known upstream identity from configurable text shown to downstream customers. */
export function whiteLabelText(value: unknown): string {
  return typeof value === 'string'
    ? value
      .replace(UPSTREAM_URL_PATTERN, '')
      .replace(UPSTREAM_TELEGRAM_URL_PATTERN, '')
      .replace(UPSTREAM_BRAND_PATTERN, '')
      .replace(/[ \t]{2,}/g, ' ')
      .trim()
    : '';
}

/**
 * Contact addresses are public identity, not arbitrary copy.  Reject a value
 * after white-label filtering when it is no longer a complete mailbox (for
 * example `support@uhdnow.com` becomes `support@`).  Callers can then use the
 * operator-owned fallback instead of rendering a malformed or upstream address.
 */
export function whiteLabelEmail(value: unknown): string {
  const cleaned = whiteLabelText(value).replace(/[\u0000-\u0020\u007F]/g, '');
  if (!cleaned || cleaned.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleaned)) return '';
  return cleaned;
}

export function whiteLabelMarkdown(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(UPSTREAM_MARKDOWN_LINK_PATTERN, '')
    .replace(UPSTREAM_TELEGRAM_MARKDOWN_LINK_PATTERN, '')
    .replace(UPSTREAM_URL_PATTERN, '')
    .replace(UPSTREAM_TELEGRAM_URL_PATTERN, '')
    .replace(UPSTREAM_BRAND_PATTERN, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Replace the local seed brand in operator-authored public copy.
 *
 * Free-text documents/notices were seeded before white-label settings existed,
 * so removing only upstream URLs still left "视屿影业" (and its translated
 * spellings) visible after an operator changed `site_name`. Keep this list
 * deliberately finite: it covers our historical defaults without rewriting a
 * customer's arbitrary prose.
 */
export function replaceKnownBrand(value: unknown, siteName: unknown): string {
  const text = whiteLabelText(value);
  const brand = whiteLabelText(siteName);
  if (!brand) return text;

  return [
    /视屿影业/gi,
    /視嶼影業/gi,
    /Shiyu Film/gi,
    /Shinon Film/gi,
  ].reduce((current, pattern) => current.replace(pattern, brand), text);
}

/** Same replacement for markdown after upstream links/identity are removed. */
export function replaceKnownBrandMarkdown(value: unknown, siteName: unknown): string {
  return replaceKnownBrand(whiteLabelMarkdown(value), siteName);
}
