/**
 * Deterministic seed generator for the media catalogue.
 *
 * The catalogue is our own data now that we run the stream backend ourselves
 * (upstream does not retain customer or library data for us), but a fresh
 * database still has to come up with a complete, believable library. This
 * module is the single source of that seed: `prisma/seed-media.cjs` writes its
 * output into the `Media*` tables, and every id, title and episode count it
 * produces is stable across runs, so the E2E suites can keep addressing
 * `m-0001` / `m-0039` / `p-001` forever.
 *
 * Pure and side-effect free apart from memoising its own output: it never
 * touches Prisma, the session or the browser mirror, which is what lets the
 * seeder run from a plain Node script.
 *
 * Titles, people and synopses below are invented placeholders -- no upstream
 * catalogue content is copied.
 */

import type {
  MediaCollection,
  MediaCredit,
  MediaEpisode,
  MediaGenre,
  MediaLibraryItem,
  MediaPerson,
  MediaSeason,
  MediaType,
} from './types';

/* ------------------------------------------------------------------ */
/* Deterministic generation                                            */
/* ------------------------------------------------------------------ */

/** Small PRNG so the catalogue is stable across reloads and SSR/CSR. */
function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const POSTERS = [
  '/assets/posters/p1a.jpg',
  '/assets/posters/p1b.jpg',
  '/assets/posters/p2a.jpg',
  '/assets/posters/p2b.jpg',
  '/assets/posters/p3a.jpg',
  '/assets/posters/p3b.jpg',
  '/assets/posters/p4a.jpg',
  '/assets/posters/p4b.jpg',
  '/assets/posters/p5a.jpg',
  '/assets/posters/p5b.jpg',
  '/assets/posters/p6a.jpg',
  '/assets/posters/p6b.jpg',
];

const FANARTS = ['/assets/images/p1.webp', '/assets/images/p2.webp', '/assets/images/p3.webp', '/assets/images/p4.webp', '/xy-1.webp'];

/** Collections mirror upstream's taxonomy shape (id / name / media_type / ord). */
const COLLECTION_SEEDS: Array<{ name: string; media_type: MediaType; ord: number; count: number }> = [
  { name: '华语电影', media_type: 'movie', ord: 1, count: 38 },
  { name: '华语剧集', media_type: 'tv', ord: 2, count: 34 },
  { name: '综艺节目', media_type: 'tv', ord: 3, count: 12 },
  { name: '欧美电影', media_type: 'movie', ord: 5, count: 41 },
  { name: '欧美剧集', media_type: 'tv', ord: 6, count: 26 },
  { name: '亚洲电影', media_type: 'movie', ord: 7, count: 22 },
  { name: '亚洲剧集', media_type: 'tv', ord: 8, count: 18 },
  { name: '动画电影', media_type: 'movie', ord: 9, count: 16 },
  { name: '动漫剧集', media_type: 'tv', ord: 10, count: 20 },
  { name: '纪录片剧集', media_type: 'tv', ord: 13, count: 10 },
  { name: '演唱会', media_type: 'movie', ord: 14, count: 8 },
  { name: '儿童剧集', media_type: 'tv', ord: 15, count: 9 },
];

const GENRE_POOL = ['科幻', '剧情', '悬疑', '动作', '喜剧', '爱情', '奇幻', '冒险', '惊悚', '动画', '纪录片', '音乐', '家庭', '历史', '犯罪'];

const TITLE_WORDS_A = ['星槎', '雾港', '白银', '长夏', '深海', '北岸', '浮岛', '夜航', '极光', '琥珀', '青冥', '流沙', '霜野', '灯塔', '归途', '旷野', '暮色', '潮汐', '空城', '雪线'];
const TITLE_WORDS_B = ['纪', '信笺', '列车', '协议', '航线', '回响', '手册', '边界', '档案', '计划', '独白', '序章', '图志', '回声', '法则'];
const TITLE_WORDS_EN_A = ['Silent', 'Northern', 'Amber', 'Hollow', 'Luminous', 'Iron', 'Winter', 'Distant', 'Golden', 'Paper'];
const TITLE_WORDS_EN_B = ['Harbour', 'Meridian', 'Signal', 'Atlas', 'Circuit', 'Requiem', 'Compass', 'Orchard', 'Vantage', 'Threshold'];

const SYNOPSIS = [
  '一次意外的信号中断，让原本平行的两条时间线开始互相渗透。',
  '在小城最后一班渡轮靠岸之前，所有人都必须做出自己的选择。',
  '为了兑现一个十年前的承诺，她独自穿越了三座被遗忘的城市。',
  '当规则开始失效，唯一的办法是重新定义什么才算真实。',
  '两位调查员在完全相反的证词之间，找到了一处被刻意留下的空白。',
  '乐团解散的那晚，他们决定再演一场没有人购票的演出。',
  '山脊另一侧的灯亮了整整七天，而村里的记录只写了一行字。',
  '他把全部积蓄换成一张单程票，只为确认信件上的地址还在。',
];

const SURNAME = ['沈', '陆', '林', '周', '苏', '叶', '程', '江', '何', '许'];
const GIVEN = ['知远', '亦舟', '南乔', '砚清', '望舒', '与川', '棠宁', '砚舟', '昭明', '听澜'];
const EN_SURNAME = ['Aldridge', 'Moreau', 'Iversen', 'Castellan', 'Nakashima', 'Ferreira', 'Halloran', 'Vogel'];
const EN_GIVEN = ['Wren', 'Elias', 'Naomi', 'Theo', 'Camille', 'Jonah', 'Iris', 'Milo'];

function pick<T>(list: readonly T[], rand: () => number) {
  return list[Math.floor(rand() * list.length) % list.length];
}

function buildCollections(): MediaCollection[] {
  return COLLECTION_SEEDS.map((seed, index) => ({
    id: `col-${String(index + 1).padStart(2, '0')}`,
    name: seed.name,
    media_type: seed.media_type,
    ord: seed.ord,
    item_count: seed.count,
  }));
}

const collections = buildCollections();

function buildItems(): MediaLibraryItem[] {
  const rand = mulberry(20260913);
  const items: MediaLibraryItem[] = [];
  let serial = 0;

  for (const collection of collections) {
    const isEn = /欧美|动画|演唱会/.test(collection.name) === false && rand() < 0.3;
    for (let i = 0; i < collection.item_count; i += 1) {
      serial += 1;
      const id = `m-${String(serial).padStart(4, '0')}`;
      const title = isEn
        ? `${pick(TITLE_WORDS_EN_A, rand)} ${pick(TITLE_WORDS_EN_B, rand)}`
        : `${pick(TITLE_WORDS_A, rand)}${pick(TITLE_WORDS_B, rand)}`;
      const year = 2019 + Math.floor(rand() * 8);
      const month = 1 + Math.floor(rand() * 12);
      const day = 1 + Math.floor(rand() * 28);
      const isTv = collection.media_type === 'tv';
      const duration = isTv
        ? 1500 + Math.floor(rand() * 2400)
        : 4200 + Math.floor(rand() * 5400);
      // Roughly a fifth of the catalogue is unrated, like a real library.
      const rating = rand() < 0.2 ? 0 : 52 + Math.floor(rand() * 45);
      const genreCount = 1 + Math.floor(rand() * 2);
      const genres: MediaGenre[] = [];
      for (let g = 0; g < genreCount; g += 1) {
        const name = pick(GENRE_POOL, rand);
        if (!genres.some((entry) => entry.name === name)) {
          genres.push({ id: name.length + g, name, slug: name });
        }
      }

      items.push({
        id,
        type: collection.media_type,
        title: `${title}${i % 7 === 6 ? ' · 序章' : ''}`,
        origin_title: title,
        description: pick(SYNOPSIS, rand),
        release_date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
        release_year: year,
        rating,
        poster_path: POSTERS[serial % POSTERS.length],
        fanart_path: FANARTS[serial % FANARTS.length],
        duration,
        has_versions: rand() < 0.3 ? 1 : 0,
        asset_updated_at: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T12:00:00+08:00`,
        genres,
        user_state: {
          played: rand() < 0.12,
          position_ticks: 0,
          progress_pct: 0,
        },
        collection_ids: [collection.id],
        hot: Math.floor(rand() * 100),
        directors: [],
        cast: [],
      });
    }
  }
  return items;
}

const allItems = buildItems();

/**
 * Roster of invented people. Credits are assigned from this fixed list so the
 * detail pages, the person pages and `item_ids` always agree with each other.
 */
const ROSTER_SIZE = 32;

function buildRoster(): Array<{ id: string; name: string; avatar_path: string }> {
  const rand = mulberry(77123);
  return Array.from({ length: ROSTER_SIZE }, (_, index) => {
    const isEn = index % 3 === 0;
    const name = isEn
      ? `${pick(EN_GIVEN, rand)} ${pick(EN_SURNAME, rand)}`
      : `${pick(SURNAME, rand)}${pick(GIVEN, rand)}`;
    return {
      id: `p-${String(index + 1).padStart(3, '0')}`,
      name: `${name}${index >= 10 ? String.fromCharCode(65 + (index % 26)) : ''}`,
      avatar_path: index % 5 === 4 ? '' : POSTERS[index % POSTERS.length],
    };
  });
}

const roster = buildRoster();

const CHARACTER_POOL = ['林一舟', '苏晚', '陈默', '老周', '叶知秋', '阿棠', '顾行舟', '沈砚', '许听澜', '江遥'];
const TAGLINE_POOL = [
  '所有的告别，都是一次提前排练。',
  '当信号消失，真相才开始说话。',
  '有些航线，只有回头才看得见。',
  '他守着的不是秘密，是一个承诺。',
  '在冬天结束之前，把灯留给彼此。',
  '每一次靠岸，都是一次重新选择。',
];

/**
 * Deterministic post-pass: fills `directors` / `cast` / `tagline` /
 * `total_seasons` and the shared watch state. Upstream returns all of these
 * from `/stream/library/*`; we seed them locally with the same shapes so the
 * detail pages render identically and the data layer stays swappable.
 */
function applyCreditsAndState(items: MediaLibraryItem[]) {
  const creditRand = mulberry(90210);
  const stateRand = mulberry(424242);

  for (const item of items) {
    const directorCount = 1 + Math.floor(creditRand() * 2);
    const directors: MediaCredit[] = [];
    for (let d = 0; d < directorCount; d += 1) {
      const person = roster[Math.floor(creditRand() * roster.length) % roster.length];
      if (!directors.some((entry) => entry.id === person.id)) {
        directors.push({ id: person.id, name: person.name, avatar_path: person.avatar_path });
      }
    }

    const castSize = 4 + Math.floor(creditRand() * 6);
    const cast: MediaCredit[] = [];
    for (let c = 0; c < castSize; c += 1) {
      const person = roster[Math.floor(creditRand() * roster.length) % roster.length];
      if (directors.some((entry) => entry.id === person.id)) continue;
      if (cast.some((entry) => entry.id === person.id)) continue;
      cast.push({
        id: person.id,
        name: person.name,
        character: CHARACTER_POOL[c % CHARACTER_POOL.length],
        avatar_path: person.avatar_path,
      });
    }

    item.directors = directors;
    item.cast = cast;
    item.tagline = creditRand() < 0.65 ? TAGLINE_POOL[Math.floor(creditRand() * TAGLINE_POOL.length)] : undefined;
    if (item.type === 'tv') item.total_seasons = 1 + Math.floor(creditRand() * 4);

    // Roughly a ninth of the catalogue is mid-playback, like a real library.
    if (stateRand() < 0.11) {
      const progressPct = 6 + Math.floor(stateRand() * 88);
      item.user_state = {
        played: false,
        progress_pct: progressPct,
        position_ticks: Math.round(((item.duration * progressPct) / 100) * 1e7),
      };
    } else if (stateRand() < 0.16) {
      item.user_state = { played: true, progress_pct: 100, position_ticks: item.duration * 1e7 };
    }
  }
}

applyCreditsAndState(allItems);

/** Reverse index of the credit assignment above, used by the person pages. */
const worksByPerson = new Map<string, string[]>();
for (const item of allItems) {
  for (const credit of [...item.directors, ...item.cast]) {
    const list = worksByPerson.get(credit.id);
    if (list) list.push(item.id);
    else worksByPerson.set(credit.id, [item.id]);
  }
}

function buildPeople(): MediaPerson[] {
  return roster.map((person) => {
    const ids = worksByPerson.get(person.id) ?? [];
    const works = listItemsByIdsRaw(ids);
    const known = [...works].sort((a, b) => b.rating - a.rating)[0];
    return {
      id: person.id,
      name: person.name,
      avatar_path: person.avatar_path,
      known_for: known?.title ?? '未记录作品',
      item_ids: ids,
    };
  });
}

/** Internal lookup that does not depend on `people` being built yet. */
function listItemsByIdsRaw(ids: string[]): MediaLibraryItem[] {
  const wanted = new Set(ids);
  return allItems.filter((item) => wanted.has(item.id));
}

const people = buildPeople();

/** One seeded title, without any account watch state applied. */
function findRawItem(id: string, type?: MediaType): MediaLibraryItem | undefined {
  return allItems.find((item) => item.id === id && (!type || item.type === type));
}

/* ------------------------------------------------------------------ */
/* Seasons / episodes (upstream `/stream/tv/:id/seasons` + `/episodes`) */
/* ------------------------------------------------------------------ */

const EPISODE_TITLES = ['启程', '回声', '暗潮', '长夜', '信标', '余烬', '归航', '裂谷', '静默', '破晓'];

const EPISODE_SYNOPSIS = [
  '一次例行的巡检，把所有人带回了一个本该被遗忘的坐标。',
  '两份互相矛盾的记录摆上桌，剩下的只能是有人说了谎。',
  '为了赶在封锁之前送出消息，他们必须走那条没人愿意走的路。',
  '旧日的承诺在这一天到期，而没有人准备好兑现它。',
  '信号恢复的三分钟内，他们看见了不该看见的东西。',
  '队伍被迫拆开，每个人都要独自面对同一个问题。',
];

/** Season/episode cache so repeated reads are cheap and stable. */
const seasonCache = new Map<string, MediaSeason[]>();
const episodeCache = new Map<string, MediaEpisode[]>();

function episodesForSeason(tvID: string, season: MediaSeason, episodeCount: number): MediaEpisode[] {
  const key = `${tvID}:${season.id}`;
  const cached = episodeCache.get(key);
  if (cached) return cached;

  const rand = mulberry(hashCode(key));
  const episodes: MediaEpisode[] = [];
  for (let index = 0; index < episodeCount; index += 1) {
    const roll = rand();
    const played = roll < 0.14;
    const progressPct = !played && roll < 0.24 ? 8 + Math.floor(rand() * 80) : 0;
    const duration = 1800 + Math.floor(rand() * 2100);
    const year = 2019 + Math.floor(rand() * 7);
    const month = 1 + Math.floor(rand() * 12);
    const day = 1 + Math.floor(rand() * 28);
    episodes.push({
      id: `${key}-ep-${String(index + 1).padStart(3, '0')}`,
      season_id: season.id,
      season_number: season.season_number,
      episode_number: index + 1,
      title: `${EPISODE_TITLES[index % EPISODE_TITLES.length]}${index >= EPISODE_TITLES.length ? ` · ${Math.floor(index / EPISODE_TITLES.length) + 1}` : ''}`,
      description: EPISODE_SYNOPSIS[index % EPISODE_SYNOPSIS.length],
      duration,
      thumb_path: index % 4 === 3 ? '' : FANARTS[index % FANARTS.length],
      air_date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      has_versions: rand() < 0.12 ? 2 : 0,
      user_state: {
        played,
        progress_pct: played ? 100 : progressPct,
        position_ticks: played ? duration * 1e7 : Math.round(((duration * progressPct) / 100) * 1e7),
      },
    });
  }
  episodeCache.set(key, episodes);
  return episodes;
}

/** Small string hash so each season keeps its own deterministic RNG stream. */
function hashCode(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** `/api/v1/stream/tv/:id/seasons` */
export function getSeasons(tvID: string): MediaSeason[] {
  const cached = seasonCache.get(tvID);
  if (cached) return cached;
  const series = findRawItem(tvID, 'tv');
  if (!series) return [];

  const rand = mulberry(hashCode(tvID));
  const count = Math.max(1, series.total_seasons ?? 1 + Math.floor(rand() * 3));
  const seasons: MediaSeason[] = [];
  for (let index = 0; index < count; index += 1) {
    // A few series carry a "0" specials season, like a real Emby library.
    const seasonNumber = index === count - 1 && count > 3 && rand() < 0.2 ? 0 : index + 1;
    const total = seasonNumber === 0 ? 1 + Math.floor(rand() * 3) : 6 + Math.floor(rand() * 18);
    seasons.push({
      id: `${tvID}-s${String(seasonNumber).padStart(2, '0')}`,
      season_number: seasonNumber,
      total_episodes: total,
      description:
        seasonNumber === 0
          ? '花絮、预告与特别收录。'
          : EPISODE_SYNOPSIS[(index + 1) % EPISODE_SYNOPSIS.length],
    });
  }
  seasons.sort((a, b) => a.season_number - b.season_number);
  seasonCache.set(tvID, seasons);
  return seasons;
}

/** Every episode of one series, in season then episode order. */
export function getAllEpisodes(tvID: string): MediaEpisode[] {
  return getSeasons(tvID).flatMap((season) => episodesForSeason(tvID, season, season.total_episodes));
}

/* ------------------------------------------------------------------ */
/* Seed accessors (used by prisma/seed-media.cjs and the DB fallback)  */
/* ------------------------------------------------------------------ */

/** Collections in upstream's `ord` order. */
export function seedCollections(): MediaCollection[] {
  return collections.map((collection) => ({ ...collection }));
}

/** The whole seeded title list, in collection order (`m-0001` first). */
export function seedItems(): MediaLibraryItem[] {
  return allItems.map((item) => ({
    ...item,
    genres: item.genres.map((genre) => ({ ...genre })),
    user_state: { ...item.user_state },
    collection_ids: [...item.collection_ids],
    directors: item.directors.map((credit) => ({ ...credit })),
    cast: item.cast.map((credit) => ({ ...credit })),
  }));
}

/** The invented roster, with each person's works index. */
export function seedPeople(): MediaPerson[] {
  return people.map((person) => ({ ...person, item_ids: [...person.item_ids] }));
}

/** Seasons of one seeded series. */
export function seedSeasons(tvID: string): MediaSeason[] {
  return getSeasons(tvID).map((season) => ({ ...season }));
}

/** Episodes of one seeded series. */
export function seedEpisodes(tvID: string): MediaEpisode[] {
  return getAllEpisodes(tvID).map((episode) => ({ ...episode, user_state: { ...episode.user_state } }));
}
