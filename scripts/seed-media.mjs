#!/usr/bin/env node
/**
 * CLI wrapper around `lib/media/seed.ts`.
 *
 * `npm run seed:media` fills an empty catalogue; `--force` rebuilds it from the
 * generator (watch state rows are never touched). The same function also runs
 * from `instrumentation.ts` on boot, so this script is only needed for a fresh
 * checkout or a deliberate reseed.
 *
 * Run as: node --env-file-if-exists=.env --experimental-strip-types scripts/seed-media.mjs [--force]
 */

import { PrismaClient } from '@prisma/client';

import { seedMediaCatalogue } from '../lib/media/seed.ts';

const prisma = new PrismaClient();
const force = process.argv.includes('--force');

try {
  const result = await seedMediaCatalogue(prisma, { force });
  if (result.skipped && !force) {
    console.log(
      `[seed-media] catalogue already populated (items=${result.items} episodes=${result.episodes}); pass --force to rebuild`
    );
  } else {
    console.log(
      `[seed-media] collections=${result.collections} items=${result.items} people=${result.people} ` +
        `credits=${result.credits} seasons=${result.seasons} episodes=${result.episodes}`
    );
  }
} catch (error) {
  console.error('[seed-media] failed:', error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
