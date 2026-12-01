import { prisma } from '@/lib/prisma';
import { clientIp } from '@/lib/sessions';

/**
 * Brute-force protection behind the console's 「密码尝试限制」 and 「IP注册限制」
 * switches (后台 → 系统设置 → 安全设置).
 *
 * Two rules shape this module:
 *
 * 1. The console is the source of truth, and off means off. The switches used to
 *    be write-only, so an operator who enabled them believed login was protected
 *    while it was not. When a key has never been saved the rendered switch is
 *    off, so the effective behaviour must be off too - inventing a default here
 *    would silently change what the UI says.
 * 2. Counters live in the database, not in process memory. The dev server
 *    restarts under its memory watchdog and production restarts on deploy; an
 *    in-memory counter would hand an attacker a free reset every time.
 *
 * Login is throttled on two dimensions, but they are deliberately not the same
 * rule:
 *
 * - 账户维度 is exactly what the console advertises (「允许的最大密码尝试次数」 +
 *   「账户锁定的持续时间」): N wrong passwords for one username lock that account.
 * - IP 维度 is password-*spraying* detection, not a second copy of the same
 *   counter. It only starts counting once one address has failed against several
 *   distinct usernames, and its threshold is `maxAttempts × SPRAY_FACTOR`.
 *   Sharing the account numbers here would be a footgun: everybody behind one NAT
 *   (and every test suite on 127.0.0.1) would inherit a stranger's lockout after
 *   three harmless mistypes.
 */

export type LoginThrottleSettings = {
  enabled: boolean;
  maxAttempts: number;
  lockoutMinutes: number;
};

export type RegisterThrottleSettings = {
  enabled: boolean;
  maxRegistrations: number;
  windowMinutes: number;
};

export type ThrottleVerdict =
  | { locked: false }
  | { locked: true; subject: 'account' | 'ip'; retryAfterMinutes: number; message: string };

/** Console defaults shown as the inputs' placeholders (`|| '5'`, `|| '30'`). */
const DEFAULT_LOGIN_ATTEMPTS = 5;
const DEFAULT_LOGIN_LOCKOUT_MINUTES = 30;
const DEFAULT_REGISTER_COUNT = 3;
const DEFAULT_REGISTER_MINUTES = 60;

/** A zero or negative limit would lock everybody out on the first try. */
function positiveInt(value: string | undefined, fallback: number, max = 100_000) {
  const parsed = Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

async function readSettings(keys: string[]) {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  return Object.fromEntries(rows.map((row) => [row.key, row.value])) as Record<string, string>;
}

export async function readLoginThrottleSettings(): Promise<LoginThrottleSettings> {
  const settings = await readSettings([
    'enable_login_attempt_limit',
    'login_attempt_limit_count',
    'login_attempt_lockout_duration',
  ]);
  return {
    enabled: settings.enable_login_attempt_limit === 'true',
    maxAttempts: positiveInt(settings.login_attempt_limit_count, DEFAULT_LOGIN_ATTEMPTS),
    lockoutMinutes: positiveInt(settings.login_attempt_lockout_duration, DEFAULT_LOGIN_LOCKOUT_MINUTES),
  };
}

export async function readRegisterThrottleSettings(): Promise<RegisterThrottleSettings> {
  const settings = await readSettings([
    'enable_ip_register_limit',
    'ip_register_limit_count',
    'ip_register_limit_duration',
  ]);
  return {
    enabled: settings.enable_ip_register_limit === 'true',
    maxRegistrations: positiveInt(settings.ip_register_limit_count, DEFAULT_REGISTER_COUNT),
    windowMinutes: positiveInt(settings.ip_register_limit_duration, DEFAULT_REGISTER_MINUTES),
  };
}

/**
 * Subject ids. One row per account, and one row per (address, account) pair so
 * the IP dimension can count *distinct* usernames without a schema of its own.
 * Usernames are normalised and capped so junk input cannot mint unbounded rows.
 */
function normalizeUsername(username: string) {
  return username.trim().slice(0, 64).toLowerCase();
}
function accountId(username: string) {
  return `login:${normalizeUsername(username)}`;
}
function ipPairId(ip: string, username: string) {
  return `login-ip:${ip}:${normalizeUsername(username)}`;
}
function ipPrefix(ip: string) {
  return `login-ip:${ip}:`;
}
export function registerIpId(ip: string) {
  return `register-ip:${ip}`;
}

/** How much more slack the spraying dimension gets than the account one. */
const SPRAY_FACTOR = 4;

/**
 * Messages are stable strings on purpose. The client maps them through
 * `apiErrorTranslations` (the same table that localises 「用户名或密码错误」),
 * which matches on the exact text - interpolating the remaining minutes here
 * would silently drop every non-Chinese locale back to the raw server string.
 * The wait time travels in its own field instead.
 */
export const LOGIN_LOCKED_MESSAGE = '密码错误次数过多，账户已临时锁定，请稍后再试';
export const IP_LOCKED_MESSAGE = '登录尝试过于频繁，请稍后再试';
export const REGISTER_LIMITED_MESSAGE = '当前网络注册次数过多，请稍后再试';

type Counter = { attempts: number; windowStart: Date; lockedUntil: Date | null };

async function loadCounters(ids: string[]): Promise<Map<string, Counter>> {
  if (!ids.length) return new Map<string, Counter>();
  const rows = await prisma.authThrottle.findMany({ where: { id: { in: ids } } });
  return new Map<string, Counter>(
    rows.map((row) => [row.id, { attempts: row.attempts, windowStart: row.windowStart, lockedUntil: row.lockedUntil }]),
  );
}

function minutesUntil(date: Date, now: number) {
  return Math.max(1, Math.ceil((date.getTime() - now) / 60_000));
}

/**
 * Refuse a login attempt before any credential is checked, so a locked account
 * costs the attacker nothing but also yields nothing (no bcrypt work, no
 * username-existence signal, no session row).
 */
export async function checkLoginThrottle(
  request: Request,
  username: string,
  override?: LoginThrottleSettings,
): Promise<ThrottleVerdict> {
  const settings = override ?? (await readLoginThrottleSettings());
  if (!settings.enabled) return { locked: false };

  const ip = clientIp(request);
  const counters = await loadCounters([accountId(username), ...(ip ? [ipLockId(ip)] : [])]);
  const now = Date.now();

  const accountLock = counters.get(accountId(username))?.lockedUntil ?? null;
  if (accountLock && accountLock.getTime() > now) {
    const minutes = minutesUntil(accountLock, now);
    return { locked: true, subject: 'account', retryAfterMinutes: minutes, message: LOGIN_LOCKED_MESSAGE };
  }
  const ipLock = ip ? (counters.get(ipLockId(ip))?.lockedUntil ?? null) : null;
  if (ipLock && ipLock.getTime() > now) {
    const minutes = minutesUntil(ipLock, now);
    return { locked: true, subject: 'ip', retryAfterMinutes: minutes, message: IP_LOCKED_MESSAGE };
  }
  return { locked: false };
}

type BumpResult = { attempts: number; lockedNow: boolean; retryAfterMinutes: number };

/** The address-level lock row; distinct from the per-(address, account) rows. */
function ipLockId(ip: string) {
  return `login-ip:${ip}`;
}

/**
 * Count one failed credential check. Reaching the limit locks the subject and
 * clears its counter, so the next window starts fresh instead of re-locking on
 * every subsequent attempt.
 */
async function bump(id: string, settings: { maxAttempts: number; lockoutMinutes: number }, windowMs: number): Promise<BumpResult> {
  const now = Date.now();
  const existing = (await loadCounters([id])).get(id);
  // A counter older than the window, or whose lock already expired, starts over:
  // without this a user who mistyped once a month would eventually be locked out.
  const stale =
    !existing ||
    now - existing.windowStart.getTime() > windowMs ||
    (existing.lockedUntil !== null && existing.lockedUntil.getTime() <= now);

  const attempts = !existing || stale ? 1 : existing.attempts + 1;
  const lockedNow = attempts >= settings.maxAttempts;
  const lockedUntil = lockedNow ? new Date(now + settings.lockoutMinutes * 60_000) : (existing?.lockedUntil ?? null);

  const data = {
    attempts: lockedNow ? 0 : attempts,
    windowStart: !existing || stale || lockedNow ? new Date(now) : existing.windowStart,
    lockedUntil,
  };
  await prisma.authThrottle.upsert({ where: { id }, update: data, create: { id, ...data } });

  return {
    attempts,
    lockedNow,
    retryAfterMinutes: lockedNow ? settings.lockoutMinutes : 0,
  };
}

/** Both dimensions move together so neither can be used to launder the other. */
export async function recordLoginFailure(
  request: Request,
  username: string,
  override?: LoginThrottleSettings,
): Promise<{ lockedNow: boolean; retryAfterMinutes: number; remaining: number }> {
  const settings = override ?? (await readLoginThrottleSettings());
  if (!settings.enabled) return { lockedNow: false, retryAfterMinutes: 0, remaining: settings.maxAttempts };

  const ip = clientIp(request);
  const windowMs = settings.lockoutMinutes * 60_000;
  const account = await bump(accountId(username), settings, windowMs);
  if (ip) await bumpSpray(ip, username, settings, windowMs);

  return {
    lockedNow: account.lockedNow,
    retryAfterMinutes: account.retryAfterMinutes,
    remaining: Math.max(0, settings.maxAttempts - account.attempts),
  };
}

/**
 * Password-spraying dimension. Counts distinct usernames this address has failed
 * against inside the window; the total failure budget is the account limit
 * widened by `SPRAY_FACTOR`, so one NAT behind a shared exit is not punished for
 * a handful of neighbours' mistypes while a real walk of the user table still
 * trips.
 */
async function bumpSpray(
  ip: string,
  username: string,
  settings: { maxAttempts: number; lockoutMinutes: number },
  windowMs: number,
) {
  // The pair row only counts failures for this (address, account); it must never
  // lock on its own, or reaching the account limit would leave a stray lock that
  // nothing reads and nothing clears.
  // The pair row only counts failures for this (address, account); it must never
  // lock on its own, or reaching the account limit would leave a stray lock that
  // nothing reads and nothing clears.
  await bump(ipPairId(ip, username), { ...settings, maxAttempts: Number.POSITIVE_INFINITY }, windowMs);

  const now = Date.now();
  const windowStart = new Date(now - windowMs);
  // Sum the pair rows instead of keeping a running total on the lock row:
  // `bump` returns a cumulative count, so adding it to a stored cumulative count
  // would double-count every attempt after the first.
  const pairs = await prisma.authThrottle.findMany({
    where: { id: { startsWith: ipPrefix(ip) }, windowStart: { gt: windowStart } },
    select: { attempts: true },
  });
  const distinct = pairs.length;
  const total = pairs.reduce((sum, row) => sum + row.attempts, 0);

  const lockRow = await prisma.authThrottle.findUnique({ where: { id: ipLockId(ip) } });
  const budget = settings.maxAttempts * SPRAY_FACTOR;
  const lockedNow = distinct >= SPRAY_FACTOR + 1 || total >= budget;
  const lockedUntil = lockedNow ? new Date(now + settings.lockoutMinutes * 60_000) : (lockRow?.lockedUntil ?? null);

  await prisma.authThrottle.upsert({
    where: { id: ipLockId(ip) },
    update: { attempts: total, windowStart: new Date(now), lockedUntil },
    create: { id: ipLockId(ip), attempts: total, windowStart: new Date(now), lockedUntil },
  }).catch(() => undefined);
}

/**
 * A successful login proves the credentials, so its history is no longer news.
 * When the switch is off this is a no-op: every correct login would otherwise
 * pay a write, and the counter can only be non-empty if the feature ran before.
 */
export async function clearLoginThrottle(request: Request, username: string, enabled = true) {
  if (!enabled) return;
  const ip = clientIp(request);
  const ids = [accountId(username), ...(ip ? [ipPairId(ip, username)] : [])];
  await prisma.authThrottle.deleteMany({ where: { id: { in: ids } } }).catch(() => undefined);
  // The same hook the session/prune routines use: a successful login is cheap and
  // frequent enough to keep the table from accumulating dead windows, so no
  // separate scheduler is needed.
  await pruneAuthThrottle();
}

/**
 * Registration is counted on success only. Counting every POST would let a bot
 * that sends garbage lock a whole NAT for the legitimate people behind it, which
 * is the one failure mode worse than no limit at all.
 */
export async function checkRegisterThrottle(
  request: Request,
  override?: RegisterThrottleSettings,
): Promise<ThrottleVerdict> {
  const settings = override ?? (await readRegisterThrottleSettings());
  if (!settings.enabled) return { locked: false };
  const ip = clientIp(request);
  // Without a proxy-supplied address there is no subject to count, and refusing
  // every local request would be worse than admitting we cannot tell them apart.
  if (!ip) return { locked: false };

  const counters = await loadCounters([registerIpId(ip)]);
  const counter = counters.get(registerIpId(ip));
  const now = Date.now();
  if (!counter || now - counter.windowStart.getTime() > settings.windowMinutes * 60_000) return { locked: false };
  if (counter.attempts >= settings.maxRegistrations) {
    const minutes = Math.max(1, Math.ceil((counter.windowStart.getTime() + settings.windowMinutes * 60_000 - now) / 60_000));
    return { locked: true, subject: 'ip', retryAfterMinutes: minutes, message: REGISTER_LIMITED_MESSAGE };
  }
  return { locked: false };
}

export async function recordRegistration(request: Request, override?: RegisterThrottleSettings) {
  const settings = override ?? (await readRegisterThrottleSettings());
  if (!settings.enabled) return;
  const ip = clientIp(request);
  if (!ip) return;

  const id = registerIpId(ip);
  const now = Date.now();
  const existing = (await loadCounters([id])).get(id);
  const stale = !existing || now - existing.windowStart.getTime() > settings.windowMinutes * 60_000;
  const data = {
    attempts: !existing || stale ? 1 : existing.attempts + 1,
    windowStart: !existing || stale ? new Date(now) : existing.windowStart,
    lockedUntil: null,
  };
  await prisma.authThrottle.upsert({ where: { id }, update: data, create: { id, ...data } }).catch(() => undefined);
}

/** Drop finished counters; called from the same prune hook as sessions. */
export async function pruneAuthThrottle() {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000);
  await prisma.authThrottle
    .deleteMany({
      where: {
        AND: [
          { windowStart: { lt: cutoff } },
          { OR: [{ lockedUntil: null }, { lockedUntil: { lt: new Date() } }] },
        ],
      },
    })
    .catch(() => undefined);
}
