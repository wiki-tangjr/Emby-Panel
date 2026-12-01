const LOCAL_IMAGE_PREFIXES = ['/assets/', '/uploads/', '/icons/'];
const LOCAL_IMAGE_EXTENSIONS = ['.avif', '.gif', '.jpeg', '.jpg', '.png', '.svg', '.webp'];

export function isRemoteUrl(value: unknown) {
  return typeof value === 'string' && /^(?:https?:)?\/\//i.test(value.trim());
}

export function isLocalImagePath(value: unknown) {
  if (typeof value !== 'string') return false;
  const path = value.trim();
  if (!path || isRemoteUrl(path) || path.includes('\\') || path.includes('\0')) return false;
  if (!path.startsWith('/') || path.startsWith('//')) return false;

  const lowerPath = path.split('?')[0].split('#')[0].toLowerCase();
  const hasAllowedPrefix =
    path === '/logo.png' ||
    path === '/logo.svg' ||
    LOCAL_IMAGE_PREFIXES.some((prefix) => path.startsWith(prefix));
  const hasAllowedExtension = LOCAL_IMAGE_EXTENSIONS.some((extension) => lowerPath.endsWith(extension));

  return hasAllowedPrefix && hasAllowedExtension;
}

export function localImageOrEmpty(value: unknown) {
  return isLocalImagePath(value) ? String(value).trim() : '';
}

export function assertLocalImagePath(value: unknown, fieldName = 'image') {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized) return '';
  if (!isLocalImagePath(normalized)) {
    throw new Error(`${fieldName} must be a local image path`);
  }
  return normalized;
}
