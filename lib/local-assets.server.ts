import fs from 'node:fs';
import path from 'node:path';
import { localImageOrEmpty } from '@/lib/local-assets';

/**
 * Public image values must point at a file that actually exists.
 *
 * `localImageOrEmpty` validates syntax only, so a deleted upload (for example a
 * historical `app_icon_ios` row) still reaches every browser and produces a
 * noisy 404. Keep that invalid value in the database so an operator can see and
 * repair it, but do not publish a URL we know will fail.
 */
export function existingLocalImageOrEmpty(value: unknown) {
  const localPath = localImageOrEmpty(value);
  if (!localPath) return '';

  const pathname = localPath.split('?')[0].split('#')[0];
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return '';
  }

  const publicRoot = path.resolve(process.cwd(), 'public');
  const absolutePath = path.resolve(publicRoot, `.${decoded}`);
  const insidePublicRoot =
    absolutePath === publicRoot || absolutePath.startsWith(`${publicRoot}${path.sep}`);
  if (!insidePublicRoot || !fs.existsSync(absolutePath)) return '';

  try {
    return fs.statSync(absolutePath).isFile() ? localPath : '';
  } catch {
    return '';
  }
}
