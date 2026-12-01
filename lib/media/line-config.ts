import { existsSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

import { prisma } from '@/lib/prisma';
import { assertPublicMediaUrl } from '@/lib/public-media-url';
import { whiteLabelText } from '@/lib/white-label-text';

/**
 * Server-only representation of a playback route.
 *
 * `target` may contain an operator-owned provider host. It must never be part
 * of a browser-facing DTO; use `toPublicMediaLine` at that boundary.
 */
export type ConfiguredMediaLine = {
  id: string;
  name: string;
  target: string;
  description: string;
  enabled: boolean;
};

export type PublicMediaLine = {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
};

type RawLine = {
  id?: unknown;
  name?: unknown;
  domain?: unknown;
  url?: unknown;
  target?: unknown;
  description?: unknown;
  enabled?: unknown;
};

function envFlagEnabled(value: unknown) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

/**
 * Private/local playback targets are useful only for disposable line-proxy
 * staging.  Requiring all three signals keeps the production default locked
 * down even when a single environment variable is accidentally inherited.
 * The marker is intentionally file-based so the staging copy must carry an
 * explicit upstream-blocked fence as well.
 */
function upstreamBlockMarkerPath() {
  const configured = String(process.env.UPSTREAM_BLOCK_FLAG_PATH || '').trim();
  return configured
    ? (isAbsolute(configured) ? configured : resolve(process.cwd(), configured))
    : resolve(process.cwd(), 'config', '.upstream-blocked');
}

function privateTargetOverrideEnabled() {
  return (
    envFlagEnabled(process.env.MEDIA_LINE_STAGING)
    && envFlagEnabled(process.env.MEDIA_LINE_ALLOW_PRIVATE_TARGETS)
    && existsSync(upstreamBlockMarkerPath())
  );
}

/**
 * Validate a server-side media destination without using the browser URL
 * policy. The browser-facing helper rejects known upstream destinations; this
 * server-side boundary may fetch an operator-configured provider, while still
 * rejecting credentials and private targets unless an explicit dev override is
 * enabled.
 */
export function normalizeServerMediaTarget(value: unknown, label = '线路地址'): string | null {
  const raw = String(value ?? '').trim();
  if (!raw) return null;

  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\')) {
    return raw;
  }

  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (privateTargetOverrideEnabled()) return parsed.toString();
    return assertPublicMediaUrl(raw, label);
  } catch {
    return null;
  }
}

function parseLines(value?: string | null): ConfiguredMediaLine[] {
  if (!value) return [];

  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return parsed
        .filter((item): item is RawLine => Boolean(item && typeof item === 'object'))
        .map((item, index) => ({
          id: String(item.id || `line-${index + 1}`).trim().slice(0, 200),
          name: whiteLabelText(String(item.name || `线路 ${index + 1}`)),
          target: normalizeServerMediaTarget(item.target ?? item.domain ?? item.url) || '',
          description: whiteLabelText(String(item.description || '')),
          enabled: item.enabled !== false,
        }))
        .filter((item) => item.enabled && item.id && item.target);
    }
  } catch {
    return value
      .split('\n')
      .map((row, index) => {
        const [name, target, ...description] = row.split('|').map((part) => part.trim());
        return {
          id: `line-${index + 1}`,
          name: whiteLabelText(name || `线路 ${index + 1}`),
          target: normalizeServerMediaTarget(target) || '',
          description: whiteLabelText(description.join(' | ') || '后台配置线路'),
          enabled: Boolean(target),
        };
      })
      .filter((line) => line.enabled && line.target);
  }

  return [];
}

async function readLineSettings() {
  const settings = await prisma.systemSetting.findMany({
    where: { key: { in: ['media_lines', 'site_media_url', 'app_browser_url'] } },
    select: { key: true, value: true },
  });
  return Object.fromEntries(settings.map((item) => [item.key, item.value]));
}

/** Resolve all enabled routes using server-owned settings only. */
export async function listConfiguredMediaLines(): Promise<ConfiguredMediaLine[]> {
  const config = await readLineSettings();
  const configured = parseLines(config.media_lines);
  if (configured.length > 0) return configured;

  const fallback = normalizeServerMediaTarget(config.site_media_url) || normalizeServerMediaTarget(config.app_browser_url);
  return fallback
    ? [{
        id: 'primary',
        name: '默认入口',
        target: fallback,
        description: '后台站点设置配置的流媒体入口',
        enabled: true,
      }]
    : [];
}

/** Resolve one route for a server-side request. */
export async function findConfiguredMediaLine(lineId: string): Promise<ConfiguredMediaLine | null> {
  const requested = String(lineId || '').trim();
  if (!requested || requested.length > 200) return null;
  const lines = await listConfiguredMediaLines();
  return lines.find((line) => line.id === requested) || null;
}

/** Explicit allow-list projection for public APIs and browser state. */
export function toPublicMediaLine(line: ConfiguredMediaLine): PublicMediaLine {
  return {
    id: line.id,
    name: line.name,
    description: line.description,
    enabled: line.enabled,
  };
}

/** Validate an ingested source before minting a server-side proxy capability. */
export function isValidServerMediaTarget(value: unknown): boolean {
  return Boolean(normalizeServerMediaTarget(value, '媒体地址'));
}

/**
 * Rebase an ingested source path onto a selected operator-owned line.
 * Only the path/query is carried across; the source origin never reaches the browser.
 */
export function resolveMediaLineSource(source: string, lineTarget: string): string {
  const value = String(source || '').trim();
  const line = String(lineTarget || '').trim();
  if (!value || !line) return value;

  let suffix = '';
  if (value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')) {
    suffix = value;
  } else {
    try {
      const parsed = new URL(value);
      suffix = `${parsed.pathname}${parsed.search}`;
    } catch {
      return value;
    }
  }
  if (!suffix) return value;

  if (line.startsWith('/') && !line.startsWith('//') && !line.startsWith('/\\')) {
    return `${line.replace(/\/+$/, '')}/${suffix.replace(/^\/+/, '')}`;
  }

  try {
    const parsed = new URL(line);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return value;
    const prefix = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${prefix}/${suffix.replace(/^\/+/, '')}`;
  } catch {
    return value;
  }
}
