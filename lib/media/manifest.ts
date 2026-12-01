import { createPlaybackResourceToken } from '@/lib/media/playback-proxy';

export type ManifestPlaybackToken = {
  assetId: string;
  userId: number;
  kind: 'video' | 'download' | 'subtitle';
  subtitleId?: string;
};

/**
 * Replace HLS and the common VOD-DASH resource forms with capability URLs.
 * The browser receives only a local proxy URL; the encrypted resource token
 * keeps the resolved provider target on the server side.
 */
export function rewriteManifest(
  body: string,
  base: URL,
  token: ManifestPlaybackToken,
  proxyToken: string,
  lineId: string,
) {
  const proxyUri = (raw: string) => {
    const value = raw.trim();
    if (!value || /^data:/i.test(value) || value.startsWith('/api/media/proxy?')) return raw;
    let target: URL;
    try {
      target = new URL(value, base);
    } catch {
      return raw;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return raw;
    const resource = createPlaybackResourceToken({ ...token, target: target.toString(), lineId });
    return `/api/media/proxy?token=${encodeURIComponent(proxyToken)}&resource=${encodeURIComponent(resource)}${lineId ? `&line=${encodeURIComponent(lineId)}` : ''}`;
  };

  const rewritten = body
    // HLS URI and DASH media/init/sourceURL attributes.
    .replace(/\b(URI|media|initialization|sourceURL)=("|')([^"']+)(\2)/gi, (_match, name: string, quote: string, uri: string) => `${name}=${quote}${proxyUri(uri)}${quote}`)
    // DASH BaseURL is element content rather than an attribute.
    .replace(/(<BaseURL\b[^>]*>)([^<]+)(<\/BaseURL>)/gi, (_match, open: string, uri: string, close: string) => `${open}${proxyUri(uri)}${close}`);

  return rewritten.split(/\r?\n/).map((line) => {
    const match = line.match(/^(\s*)(\S+?)(\s*)$/);
    if (!match || match[2].startsWith('#') || match[2].startsWith('<')) return line;
    return `${match[1]}${proxyUri(match[2])}${match[3]}`;
  }).join('\n');
}
