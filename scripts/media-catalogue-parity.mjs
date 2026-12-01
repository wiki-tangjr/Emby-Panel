#!/usr/bin/env node
/**
 * Proves the database catalogue matches the deterministic generator field for
 * field, so the pages keep rendering byte-identical data now that the library
 * is read from Prisma rows instead of the generated module alone.
 *
 * Every payload shape is compared: collections, all 254 titles (credits and
 * neutral account watch state included), the roster with its works index, and every
 * season/episode group. `lib/media/generator.ts` is the expectation,
 * `lib/media/catalog.ts` reads the rows back through Prisma.
 *
 * Run as:
 *   node --env-file-if-exists=.env --experimental-strip-types \
 *        --import=./scripts/lib/register-paths.mjs scripts/media-catalogue-parity.mjs
 */

import { PrismaClient } from '@prisma/client';

import * as catalogue from '../lib/media/catalog.ts';
import {
  seedCollections,
  seedEpisodes,
  seedItems,
  seedPeople,
  seedSeasons,
} from '../lib/media/generator.ts';

const prisma = new PrismaClient();

let checks = 0;
const failures = [];

/**
 * Canonical form for comparison: keys sorted at every level, and keys holding
 * `undefined` dropped (the generator sets `tagline: undefined` on some titles,
 * which serialises away anyway). Array order is preserved - the catalogue's
 * ordering is part of the contract being tested here.
 */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonical(value[key]);
    }
    return out;
  }
  return value;
}

/** Deep compare of two payloads, independent of key order. */
function expectEqual(actual, expected, path) {
  checks += 1;
  const a = JSON.stringify(canonical(actual));
  const b = JSON.stringify(canonical(expected));
  if (a !== b) {
    failures.push({ path, actual: firstDiff(a, b), expected: firstDiff(b, a) });
  }
}

/** The key sets must match too, so no field is silently dropped. */
function expectKeySet(actual, expected, path) {
  checks += 1;
  const present = (value) =>
    Object.entries(value ?? {})
      .filter(([, entry]) => entry !== undefined)
      .map(([key]) => key)
      .sort()
      .join(',');
  const a = present(actual);
  const b = present(expected);
  if (a !== b) failures.push({ path: `${path} (keys)`, actual: a, expected: b });
}

/** Short window around the first byte that differs, for a readable failure. */
function firstDiff(a, b) {
  let index = 0;
  while (index < a.length && index < b.length && a[index] === b[index]) index += 1;
  return `...${a.slice(Math.max(0, index - 90), index + 150)}`;
}

async function main() {
  const counts = await prisma.$queryRaw`
    SELECT (SELECT COUNT(*) FROM MediaItem) AS items,
           (SELECT COUNT(*) FROM MediaEpisode) AS episodes`;

  /* Collections */
  const expectedCollections = seedCollections();
  const collections = await catalogue.listCollections();
  expectEqual(collections.length, expectedCollections.length, 'collections.length');
  expectedCollections.forEach((collection, index) => {
    expectEqual(collections[index], collection, `collections[${index}] ${collection.id}`);
  });

  /* Titles, in catalogue order */
  const expectedItems = seedItems().map(withEmptyWatchState);
  const page = await catalogue.listCollectionItems({ pageSize: 1000, sortBy: 'title', sortOrder: 'asc' });
  // Sorting is exercised separately; read back in stored order for a direct compare.
  const allItems = [];
  for (let start = 0; start < expectedItems.length; start += 50) {
    const ids = expectedItems.slice(start, start + 50).map((item) => item.id);
    const rows = await catalogue.listItemsByIds(ids);
    allItems.push(...rows);
  }
  expectEqual(allItems.length, expectedItems.length, 'items.length');
  expectEqual(page.total, expectedItems.length, 'items page total');
  expectedItems.forEach((item, index) => {
    const actual = allItems[index];
    expectEqual(actual?.id, item.id, `items[${index}].id`);
    expectKeySet(actual, item, `items[${index}] ${item.id}`);
    expectEqual(actual, item, `items[${index}] ${item.id}`);
  });

  /* Single-title reads (credits included) */
  for (const id of ['m-0001', 'm-0039', 'm-0254']) {
    const expected = expectedItems.find((item) => item.id === id);
    if (!expected) continue;
    expectEqual(await catalogue.getMedia(id), expected, `getMedia(${id})`);
  }
  expectEqual(await catalogue.getMedia('m-0001', 'tv'), undefined, 'getMedia type guard');

  /* People and their works index */
  const expectedPeople = seedPeople();
  const people = await catalogue.listPeople();
  expectEqual(people.length, expectedPeople.length, 'people.length');
  expectedPeople.forEach((person, index) => {
    const actual = people.find((entry) => entry.id === person.id) ?? people[index];
    expectEqual(actual, person, `people ${person.id}`);
  });
  expectEqual(await catalogue.getPerson('p-001'), expectedPeople[0], 'getPerson(p-001)');
  expectEqual(
    (await catalogue.listPeopleByIds(['p-003', 'p-001'])).map((person) => person.id),
    ['p-003', 'p-001'],
    'listPeopleByIds order'
  );

  /* Seasons and episodes of every series */
  const series = expectedItems.filter((item) => item.type === 'tv');
  for (const item of series) {
    const expectedSeasons = seedSeasons(item.id);
    const seasons = await catalogue.listSeasons(item.id);
    expectEqual(seasons, expectedSeasons, `seasons ${item.id}`);

    const expectedEpisodes = seedEpisodes(item.id).map(withEmptyWatchState);
    const episodes = await catalogue.listAllEpisodes(item.id);
    expectEqual(episodes, expectedEpisodes, `episodes ${item.id}`);

    // Paged reads must agree with the flat list per season.
    for (const season of expectedSeasons) {
      const seasonEpisodes = expectedEpisodes.filter((episode) => episode.season_id === season.id);
      const first = await catalogue.getEpisodes(item.id, season.id, 1, 10);
      expectEqual(first.total, seasonEpisodes.length, `getEpisodes total ${season.id}`);
      expectEqual(first.items, seasonEpisodes.slice(0, 10), `getEpisodes items ${season.id}`);
      const second = await catalogue.getEpisodes(item.id, season.id, 2, 10);
      expectEqual(second.items, seasonEpisodes.slice(10, 20), `getEpisodes page2 ${season.id}`);
    }
  }

  /* Hot / featured / search must reproduce the generator's rankings */
  const hot = await catalogue.listHot(20);
  const expectedHot = [...expectedItems].sort((a, b) => b.hot - a.hot).slice(0, 20);
  expectEqual(hot.items.map((item) => item.id), expectedHot.map((item) => item.id), 'listHot ids');
  expectEqual(hot.total, expectedItems.length, 'listHot total');

  const featured = await catalogue.listFeatured(5);
  const expectedFeatured = expectedItems
    .filter((item) => item.rating >= 80)
    .sort((a, b) => b.rating - a.rating)
    .slice(0, 5);
  expectEqual(featured.map((item) => item.id), expectedFeatured.map((item) => item.id), 'listFeatured ids');

  for (const keyword of ['星槎', 'Silent', '雾港', 'nonexistent-keyword']) {
    const expected = expectedItems
      .filter((item) =>
        `${item.title} ${item.origin_title} ${item.description}`.toLowerCase().includes(keyword.toLowerCase())
      )
      .slice(0, 12);
    const found = await catalogue.searchItems(keyword, 12);
    expectEqual(
      found.map((item) => item.id),
      expected.map((item) => item.id),
      `searchItems(${keyword})`
    );
  }

  /* Sort contract, for the library page's sort controls */
  const byTitle = await catalogue.listCollectionItems({ pageSize: 1000, sortBy: 'title', sortOrder: 'asc' });
  const expectedByTitle = [...expectedItems].sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN'));
  expectEqual(
    byTitle.items.map((item) => item.id),
    expectedByTitle.map((item) => item.id),
    'sort title asc'
  );

  const byRating = await catalogue.listCollectionItems({
    mediaType: 'movie',
    pageSize: 1000,
    sortBy: 'rating',
    sortOrder: 'desc',
  });
  const expectedByRating = expectedItems
    .filter((item) => item.type === 'movie')
    .sort((a, b) => b.rating - a.rating);
  expectEqual(byRating.total, expectedByRating.length, 'movie rating total');
  expectEqual(
    byRating.items.map((item) => item.id),
    expectedByRating.map((item) => item.id),
    'sort rating desc (movies)'
  );

  /* Person works paging */
  const works = await catalogue.listPersonWorks('p-001', { pageSize: 5 });
  const expectedWorks = expectedItems.filter((item) =>
    [...item.directors, ...item.cast].some((credit) => credit.id === 'p-001')
  );
  expectEqual(works.total, expectedWorks.length, 'personWorks total p-001');
  expectEqual(works.items.length, Math.min(5, expectedWorks.length), 'personWorks page size');

  console.log(`db rows: items=${counts[0].items} episodes=${counts[0].episodes}`);
  console.log(`parity checks: ${checks}, failures: ${failures.length}`);
  for (const failure of failures.slice(0, 12)) {
    console.log(`FAIL ${failure.path}\n  actual   ${failure.actual}\n  expected ${failure.expected}`);
  }
  return failures.length === 0;
}

let passed = false;
try {
  passed = await main();
} catch (error) {
  console.error('[media-catalogue-parity] crashed:', error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}

if (!passed) {
  console.error('[media-catalogue-parity] FAILED');
  process.exitCode = 1;
} else {
  console.log('[media-catalogue-parity] OK');
}

// This checks local catalogue persistence, not fidelity to the live upstream.
function withEmptyWatchState(item) {
  return { ...item, user_state: { played: false, progress_pct: 0, position_ticks: 0 } };
}
