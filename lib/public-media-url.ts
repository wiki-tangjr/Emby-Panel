import { isIP } from 'node:net';

/**
 * Media URLs are handed to the member's browser, not fetched by this server.
 * Allowing an administrator to point them at localhost or a private network
 * would turn the player into an intranet probe in every member's browser, so
 * remote media must use publicly routable HTTP(S) destinations.
 */

export class PublicMediaUrlError extends Error {}

function normalizeHost(hostname: string) {
  return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

function isPrivateIpv4(hostname: string) {
  const parts = hostname.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return false;
  const octets = parts.map(Number);
  if (octets.some((octet) => octet < 0 || octet > 255)) return true;
  const [a, b] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateIpv6(hostname: string) {
  const host = hostname.toLowerCase();
  if (host === '::' || host === '::1') return true;
  if (host.startsWith('fc') || host.startsWith('fd')) return true;
  if (/^fe[89ab]/.test(host)) return true;
  if (host.startsWith('::ffff:')) {
    const mapped = host.slice('::ffff:'.length);
    return isIP(mapped) === 4 ? isPrivateIpv4(mapped) : true;
  }
  return false;
}

function isLocalHostname(hostname: string) {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === 'local' ||
    hostname.endsWith('.local') ||
    hostname === 'internal' ||
    hostname.endsWith('.internal')
  );
}

export function assertPublicMediaUrl(value: unknown, label: string): string {
  const raw = String(value ?? '').trim();
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PublicMediaUrlError(`${label}必须是 / 开头的站内路径或公网 http(s) 地址`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PublicMediaUrlError(`${label}必须是 / 开头的站内路径或公网 http(s) 地址`);
  }

  const hostname = normalizeHost(url.hostname);
  const version = isIP(hostname);
  const blocked = version === 6
    ? isPrivateIpv6(hostname)
    : version === 4
      ? isPrivateIpv4(hostname)
      : isLocalHostname(hostname);
  if (blocked) throw new PublicMediaUrlError(`${label}不能指向本机或内网地址`);
  return url.toString();
}
