#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const sourceRoot = path.resolve(process.argv[2] || process.cwd());
const mode = process.argv[3] || 'modified';
const copyPath = path.join(sourceRoot, 'components/media-service/media-copy.ts');
const pagePath = path.join(sourceRoot, 'components/media-service/HotPage.tsx');
const copy = fs.readFileSync(copyPath, 'utf8');
const page = fs.readFileSync(pagePath, 'utf8');

const expectedBadges = ['热门', '熱門', 'Trending', '인기', '人気'];
const markers = {
  mode,
  hasHotBadgeType: /hotBadge:\s*string/.test(copy),
  hotBadgeLocales: expectedBadges.filter((label) => copy.includes(`hotBadge: '${label}'`)).length,
  pageUsesLocalizedBadge: /\{copy\.hotBadge\}/.test(page),
  pageHasBareHotText: /\n\s*Hot\s*\n/.test(page),
};

console.log(JSON.stringify(markers));

const modifiedPass = markers.hasHotBadgeType
  && markers.hotBadgeLocales === expectedBadges.length
  && markers.pageUsesLocalizedBadge
  && !markers.pageHasBareHotText;
const baselinePass = !markers.hasHotBadgeType
  && markers.hotBadgeLocales === 0
  && !markers.pageUsesLocalizedBadge
  && markers.pageHasBareHotText;

if (mode === 'baseline' && !baselinePass) process.exit(1);
if (mode !== 'baseline' && !modifiedPass) process.exit(1);
