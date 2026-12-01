/**
 * Module resolution for the standalone `scripts/*.mjs` suites.
 *
 * Those scripts import real application modules (`lib/media/catalog.ts` and
 * friends) so they exercise exactly the code the server runs, which means
 * Node has to understand two things Next.js normally does for us:
 *
 * - the `@/` alias, mapped to the project root;
 * - extensionless TypeScript imports (`./generator` -> `./generator.ts`),
 *   since `--experimental-strip-types` only resolves explicit specifiers.
 *
 * Usage: node --experimental-strip-types --import=./scripts/lib/register-paths.mjs script.mjs
 */

import { registerHooks } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..', '..');

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.mjs', '.js'];

/** First existing candidate for a specifier that carries no extension. */
function withExtension(absolute) {
  if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) return absolute;
  for (const extension of EXTENSIONS) {
    const candidate = `${absolute}${extension}`;
    if (fs.existsSync(candidate)) return candidate;
  }
  for (const extension of EXTENSIONS) {
    const candidate = path.join(absolute, `index${extension}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const aliased = specifier.startsWith('@/') ? path.join(root, specifier.slice(2)) : specifier;
    const isPathLike = aliased.startsWith('/') || aliased.startsWith('./') || aliased.startsWith('../');
    if (!isPathLike) return nextResolve(specifier, context);

    const absolute = path.resolve(aliased.startsWith('/') ? aliased : path.dirname(context.parentURL ? new URL(context.parentURL).pathname : process.cwd()), aliased);
    const resolved = withExtension(absolute);
    if (!resolved) return nextResolve(specifier, context);
    return nextResolve(pathToFileURL(resolved).href, context);
  },
});
