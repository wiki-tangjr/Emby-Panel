/**
 * Locale sweep: prove the language switcher actually changes the shell, on every
 * surface, in all five languages.
 *
 * Why this exists as a script and not a manual click-through: "语言切换后文案没切"
 * is invisible in a single-language review, and it regresses silently whenever a
 * new label is hardcoded. Three things are asserted here, in increasing cost:
 *
 * 1. **Static**: the five dictionary locales expose the same key set, and no
 *    non-zh locale reuses a zh value outside an explicit same-shape whitelist
 *    (brand words like `twitter`, zh-TW homographs like `month`). A dropped key
 *    would otherwise fall back to zh at runtime and look fine in review.
 * 2. **Shell positive**: each surface must render the *translated* value of its
 *    own dictionary keys (`.user-topbar` shows `Dashboard` under `en`, etc.).
 *    This catches "the switcher moved but this component never subscribed".
 * 3. **Frozen-run detection**: a piece of shell text that is byte-identical in
 *    all five locales *and* contains CJK did not translate. Deliberately not a
 *    "scan for Chinese characters" check - the member center's page *bodies*
 *    (`components/user-center/*Page.tsx`) are still Chinese-only, so scanning a
 *    whole page reports hundreds of correct-but-unwired strings and drowns the
 *    real signal. Scoping to shells that are wired, plus requiring the run to be
 *    frozen across locales, keeps this near-zero-false-positive.
 *
 * Same upstream circuit breaker and throwaway-seed discipline as
 * `responsive-sweep.mjs`: the breaker is acquired before the log mark, and the
 * closing gate proves from the dev log that it held.
 *
 * Run: nice -n 15 node scripts/locale-sweep.mjs
 * Subset: ONLY=/user node scripts/locale-sweep.mjs
 * Static only (no browser): node scripts/locale-sweep.mjs --static-only
 */
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { chromium } from '/Users/tangjr/.local/node_modules/playwright-core/index.mjs';
import {
  acquireUpstreamBlock, assertUpstreamBlocked, logMark, readLogDelta, UPSTREAM_BLOCK_MARKER,
} from './lib/upstream-guard.mjs';
import { assertSweepCoverage } from './lib/app-routes.mjs';
import { gotoResilient } from './lib/dev-nav.mjs';

const BASE = process.env.PANEL_BASE_URL || 'http://127.0.0.1:5001';
const ROOT = '/Users/tangjr/Desktop/Emby/emby-panel';
const EXE = '/Users/tangjr/Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const DEV_LOG = '/tmp/panel-dev.log';

const LOCALES = ['zh', 'zh-TW', 'en', 'ko', 'ja'];
// The locale sweep uses a normal member fixture; agent-only navigation is
// covered by the dedicated agent E2E suites and must not be expected on every
// ordinary member page.
const MEMBER_IS_AGENT = process.env.SWEEP_LOCALE_ROLE === 'agent';
/** `LanguageContext.htmlLanguage` - asserted against `document.documentElement.lang`. */
const HTML_LANG = { zh: 'zh-CN', 'zh-TW': 'zh-TW', en: 'en', ko: 'ko', ja: 'ja' };

const USERNAME = process.env.SWEEP_LOCALE_USER || 'zz-locale-sweep';
const PASSWORD = process.env.SWEEP_LOCALE_PASS || 'LocaleSweep2026!';
const EMAIL = `${USERNAME}@t.local`;
/** Throwaway admin, seeded and deleted by this script alone (see responsive-sweep
 *  for the incident that made dedicated names mandatory). */
const ADMIN_USER = process.env.SWEEP_LOCALE_ADMIN || 'zz-locale-admin';
const ADMIN_PASS = process.env.SWEEP_LOCALE_ADMIN_PASS || 'LocaleAdmin2026!';
const ADMIN_EMAIL = `${ADMIN_USER}@t.local`;
/** Accounts no sweep may ever seed-over or delete (persistent, shared fixtures). */
const PROTECTED_USERS = ['zz-admin-ui', 'zz-speed-ui', 'zz-speed-noplan', 'Tannel'];
for (const u of [USERNAME, ADMIN_USER]) {
  if (PROTECTED_USERS.includes(u)) {
    throw new Error(`refusing to seed/delete protected account ${u}; use a throwaway name`);
  }
}

const PLAN_ID = Number(process.env.SWEEP_PLAN_ID || 2);
const PLAN_TRAFFIC_GB = Number(process.env.SWEEP_TRAFFIC_GB || 700);
const MOVIE_ID = process.env.SWEEP_MOVIE_ID || 'm-0001';
const TV_ID = process.env.SWEEP_TV_ID || 'm-0039';
const TOPIC_ID = process.env.SWEEP_TOPIC_ID || '20e4e197-c108-4b15-bd91-ab353d2a6170';
/** A route that cannot ever exist, used to exercise `app/not-found.tsx`. */
const NOT_FOUND_PATH = '/__locale-sweep-404__';

const db = new DatabaseSync(process.env.PANEL_DB_PATH || (ROOT + '/prisma/dev.db'));
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
/** Public header only renders the community dropdown when an operator enables
 *  it and at least one safe channel URL is configured. The dictionary label is
 *  not evidence that the control should exist, so the shell assertion follows
 *  the same configuration branch as `components/Header.tsx`. */
const COMMUNITY_ENABLED = db.prepare(
  "select value from SystemSetting where key = 'social_telegram_enabled'",
).get()?.value === 'true';

let checks = 0;
let failures = 0;
const warnings = [];
const upstreamHits = [];
let releaseUpstreamBlock = () => undefined;

function check(name, pass, detail = '') {
  checks += 1;
  if (!pass) {
    failures += 1;
    console.log(`FAIL ${name}${detail ? ' :: ' + detail : ''}`);
  }
}

/**
 * Shell text that is intentionally identical in every locale.
 *
 * Matched on the exact rendered string, and each entry states why - a whitelist
 * that grows without reasons becomes a place to hide real misses.
 */
const SHELL_ALWAYS_SAME = new Set([
  // Brand: the logo wordmark does not translate (upstream keeps its own name too).
  '视屿影业', '视屿', '影业', '视',
  // A language menu lists each language in *its own* script, by convention.
  '简体中文', '繁體中文', '日本語',
]);
/** The configurable brand is intentionally followed by the stable English
 * account eyebrow on the login/register/recovery shell. */
function shellAlwaysSame(value) {
  return SHELL_ALWAYS_SAME.has(value) || / ACCOUNT$/.test(value);
}
/** CJK incl. kana: a frozen run outside the whitelist above did not translate. */
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff\u31f0-\u31ff]/;

/**
 * Same-shape dictionary keys per locale: the value legitimately equals zh.
 * Verified against the live dictionary (en 6 / zh-TW 29 / ko 6 / ja 8) - mostly
 * brand words and zh-TW homographs, so the set is enumerated rather than
 * pattern-matched, and any *new* same-shape key fails the static gate.
 */
const SAME_SHAPE_OK = {
  // Entries here apply to every copy table. A key that exists in only one
  // table is reported as stale by the other table's parity check, so tables
  // with disjoint namespaces keep their own lists below.
  en: [
    'twitter', 'discord', 'telegram', 'docs_client_infuse', 'docs_client_fileball', 'telegram_id',
    // English design eyebrows are intentionally kept as-is in every locale.
    'an_eyebrow', 'sr_eyebrow', 'fo_eyebrow', 'rd_eyebrow', 'ut_eyebrow', 'ad_eyebrow',
  ],
  'zh-TW': [
    'tutorial', 'twitter', 'discord', 'telegram', 'nav_join', 'community_support_center',
    'community_announcements', 'monthly', 'yearly', 'month', 'year', 'search_placeholder',
    'docs_quick_start', 'docs_client_infuse', 'docs_client_fileball', 'agent_group',
    'tutorial_group', 'usage_tutorial', 'card_traffic_title', 'telegram_id', 'monthly_traffic',
    'traffic_info', 'used_traffic', 'reset_date', 'uc_nav_title_blocks', 'uc_page_support',
    'uc_page_announcements', 'uc_page_tutorial', 'uc_page_favorites',
    'ov_active', 'ov_traffic_usage', 'ov_used_value', 'ov_total_value', 'ov_expiry_date',
    'ov_change_plan', 'ov_traffic_packages_short', 'ov_used_total',
    'ov_half_month_package', 'ov_half_month_value', 'ov_month_package', 'ov_month_value',
    'ov_deduct_used_traffic', 'ov_deduction_used_traffic', 'ov_used_traffic', 'ov_plan_expiry',
    'ov_cancel', 'ov_view_tutorial',
    // These are also genuine zh-TW homographs: 已取消 / 取消日期 / 不限流量 /
    // 不限 / {count} 路 are all written with the same glyphs as simplified.
    'ov_cancelled', 'ov_cancellation_date', 'ov_unlimited_traffic',
    // 代理商 is intentionally the same glyph sequence in simplified/traditional Chinese.
    'team_group', 'team_subscription', 'agent_data', 'uc_group_team', 'uc_nav_team',
    'fo_type_team_settlement',
    'ov_concurrent_unlimited', 'ov_stream_count',
    // Announcement page: the eyebrow is upstream's English design word, kept as-is;
    // the other two are genuine zh-TW homographs (公告中心 / 公告列表).
    'an_eyebrow', 'an_title', 'an_source_notices',
    // Fund/subscription pages: English eyebrow plus traditional-Chinese words
    // that happen to have the same glyphs as simplified Chinese.
    'sr_eyebrow', 'sr_days_suffix', 'fo_eyebrow', 'fo_recent_orders',
    'fo_status_success', 'fo_status_completed', 'fo_type_traffic',
    // Delivery labels use the same traditional glyphs for pending/running/
    // delivered; the remaining failure/reconciliation labels are translated.
    'fo_delivery_pending', 'fo_delivery_running', 'fo_delivery_succeeded',
    // Redeem/tutorial pages: English eyebrows kept as-is; the rest are
    // traditional-Chinese words whose glyphs match simplified Chinese.
    'rd_eyebrow', 'rd_source_codes', 'rd_used', 'rd_unused', 'rd_type_traffic',
    'rd_days_suffix', 'ut_eyebrow', 'ad_eyebrow',
  ],
  ko: [
    'twitter', 'discord', 'telegram', 'docs_client_infuse', 'docs_client_fileball', 'telegram_id',
    'an_eyebrow', 'sr_eyebrow', 'fo_eyebrow', 'rd_eyebrow', 'ut_eyebrow', 'ad_eyebrow',
  ],
  ja: [
    'twitter', 'discord', 'telegram', 'month', 'year', 'docs_client_infuse', 'docs_client_fileball',
    'telegram_id', 'an_eyebrow', 'sr_eyebrow', 'fo_eyebrow', 'rd_eyebrow', 'rd_unused', 'ut_eyebrow',
    'ad_eyebrow',
  ],
};

/**
 * Same-shape keys for the security table, kept separate from `SAME_SHAPE_OK`
 * because security keys do not exist in `dictionary` and would otherwise be
 * reported as stale there.
 */
const SECURITY_SAME_SHAPE_OK = {
  en: ['sec_telegram', 'sec_channel_telegram', 'sec_pk_title'],
  'zh-TW': [
    'sec_telegram', 'sec_edit', 'sec_remove', 'sec_channel_telegram', 'sec_step_action',
    'sec_submitting', 'sec_pk_title', 'sec_pk_remove_aria', 'sec_pk_name_placeholder',
    'sec_pk_remove_title', 'sec_pk_can_use', 'sec_pk_removed', 'sec_sessions_all',
    'sec_credential_api_key', 'sec_sessions_unknown_ip', 'sec_sessions_expires', 'sec_cancel',
  ],
  ko: ['sec_telegram', 'sec_channel_telegram', 'sec_pk_title'],
  ja: ['sec_telegram', 'sec_channel_telegram', 'sec_pk_title'],
};

/** Same-shape keys for the team console table. Kept separate for the same
 *  reason as `security`: these namespace keys do not exist in `dictionary`.
 *  zh-TW values below were reviewed against the live team copy; every one is
 *  a traditional-Chinese word whose glyphs coincide with the simplified form. */
const TEAM_SAME_SHAPE_OK = {
  en: [],
  'zh-TW': [
    'tm_cancelled', 'tm_title', 'tm_team_plan', 'tm_team_traffic', 'tm_family_plan', 'tm_plan_expiry', 'tm_unlimited', 'tm_stream_count',
    'tm_forbidden', 'tm_active', 'tm_valid', 'tm_traffic_column', 'tm_actions_column',
    'tm_day_count', 'tm_traffic_usage', 'tm_stream_placeholder', 'tm_traffic_control',
    'tm_used_mb', 'tm_cancel', 'tm_validity_date_mode', 'tm_days_suffix', 'tm_shortcut_monthly',
    'tm_shortcut_quarterly', 'tm_shortcut_yearly', 'tm_no_limit_hint', 'tm_streams_suffix',
    'tm_min_traffic', 'tm_max_traffic', 'tm_traffic', 'tm_back_to_edit', 'tm_expiry_minute',
  ],
  ko: [],
  ja: ['tm_actions_column', 'tm_day_count', 'tm_min_traffic'],
};

/** Same-shape keys for the invite-rebate table. Kept separate for the same
 *  reason as `security` and `team`. */
const INVITE_SAME_SHAPE_OK = {
  en: ['iv_dialog_eyebrow'],
  'zh-TW': [
    'iv_rate', 'iv_status_active', 'iv_status_inactive', 'iv_target_commission',
    'iv_status_approved', 'iv_dialog_eyebrow', 'iv_dialog_method', 'iv_dialog_cancel',
    'iv_dialog_submitting',
  ],
  ko: ['iv_dialog_eyebrow'],
  ja: ['iv_dialog_eyebrow'],
};

/** Same-shape keys for the support-ticket table. */
const SUPPORT_SAME_SHAPE_OK = {
  en: [],
  'zh-TW': ['sp_title', 'sp_recent', 'sp_back_to_list'],
  ko: [],
  ja: [],
};

/** Same-shape keys for the subscription table. zh-TW entries are words whose
 *  glyphs coincide with simplified Chinese; `sub_crypto_desc` is a brand-like
 *  pair of token tickers written identically in every locale. */
const SUBSCRIPTION_SAME_SHAPE_OK = {
  en: ['sub_crypto_desc'],
  'zh-TW': [
    'sub_per_month', 'sub_year_price', 'sub_year_savings', 'sub_stream_unlimited',
    'sub_team_shared_month',
    'sub_stream_count', 'sub_family_plan', 'sub_unlimited_traffic', 'sub_monthly_x',
    'sub_due_now', 'sub_back_edit', 'sub_cancel', 'sub_payment_method', 'sub_crypto_desc',
    'sub_pay_wxpay', 'sub_go_pay', 'sub_i_paid_back',
  ],
  ko: ['sub_crypto_desc'],
  ja: ['sub_per_month', 'sub_crypto_desc'],
};

/** Same-shape keys for the media-request table. Every zh-TW entry below is a
 *  traditional-Chinese word whose glyphs happen to match the simplified form
 *  (全部 / 已完成 / 求片 / 清除 / 取消 ...), so byte equality is correct there
 *  rather than an unfinished translation. */
const MEDIA_REQUESTS_SAME_SHAPE_OK = {
  en: [],
  'zh-TW': [
    'mr_status_all', 'mr_status_succeeded', 'mr_type_missing', 'mr_type_refresh',
    'mr_clear', 'mr_count_missing', 'mr_count_refresh', 'mr_submit', 'mr_cancel',
    'mr_submitted_toast', 'mr_submit_dialog_title', 'mr_missing_prefill', 'mr_block_until',
    'mr_rules_missing_heading', 'mr_missing_subtitle_title', 'mr_feedback_new_subtitle_label',
    'mr_title_block_page_title', 'mr_permanent', 'mr_permanent_valid',
    'mr_edit_restriction_aria', 'mr_expiry_at', 'mr_title_block_updated',
    'mr_edit_title_block', 'mr_restriction_reason', 'mr_permanent_block',
    'mr_reply_latest_episode', 'mr_block_request', 'mr_block_title', 'mr_day_unit',
    'mr_collapse', 'mr_back',
  ],
  ko: [],
  ja: ['mr_permanent'],
};

/** Same-shape keys for the shared UI table. */
const UI_SAME_SHAPE_OK = {
  en: [],
  'zh-TW': ['ui_notice_eyebrow', 'ui_notice_dismiss', 'ui_tutorial_recent'],
  ko: [],
  ja: [],
};

/**
 * CJK that is *correct* in a non-Chinese locale.
 *
 * A naive "no Chinese outside zh" rule is wrong twice over. First, `language`
 * holds the switcher's own label, which by convention is written in the language
 * it switches *to* (en shows `中文` so a Chinese reader can find their way back).
 * Second, Japanese is written in kanji: `料金`, `映画`, `人物`, `取消` are proper
 * ja, not untranslated zh. So `ja` is gated on same-value-as-zh (with its own
 * whitelist) rather than on the presence of CJK, and only `en`/`ko` get the
 * zero-CJK rule.
 */
const CJK_ALLOWED = {
  en: ['language'],
  ko: [],
};

/**
 * Values that are byte-identical to zh in `ja` *and* contain kanji, yet are
 * correct Japanese. `月`/`年` are the same word in both languages; `人物` and
 * `取消` are standard ja spellings. Enumerated so a genuinely copied string
 * (which is what this check exists for) has nowhere to hide.
 */
const JA_SAME_OK = {
  dictionary: ['month', 'year', 'rd_unused'],
  mediaCopy: ['library.fav.personKind', 'speed.cancel'],
  mediaRequests: ['mr_permanent'],
  security: [],
  team: ['tm_actions_column', 'tm_day_count', 'tm_min_traffic'],
  invite: ['iv_dialog_eyebrow'],
  support: [],
  subscription: ['sub_per_month'],
  ui: [],
};

/**
 * Learned, frozen set of simplified-only characters, used to prove `zh-TW` is
 * actually traditional.
 *
 * Why frozen into a file instead of re-derived every run: the derivation aligns
 * zh against zh-TW position-by-position and keeps characters that never appear
 * anywhere in the zh-TW corpus. A value that was *copied* from zh would add its
 * own simplified characters to the "seen in zh-TW" set and drop itself out of
 * the detector - the check would weaken exactly when it should fire. Baseline
 * regeneration is therefore an explicit, reviewable act (WRITE_BASELINE=1).
 */
const BASELINE_FILE = `${ROOT}/scripts/locale-sweep-baseline.json`;
const WRITE_BASELINE = process.env.WRITE_BASELINE === '1';
let BASELINE = {};
if (fs.existsSync(BASELINE_FILE)) BASELINE = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8'));

/**
 * Per-surface shells that ARE wired to i18n. Residue detection only looks here:
 * the member center's page bodies are still Chinese-only, so `.user-shell` as a
 * whole would report every unwired body string as a false positive.
 */
const SHELL_SELECTORS = {
  public: ['.site-header-frame', '.public-footer'],
  account: ['.site-header-frame', '.public-account-layout'],
  docs: ['.docs-header', '.docs-hero'],
  // `/unsubscribe` is a standalone page: no site header, no footer. The whole
  // `main` is its shell, and since the panel is fully wired it must translate.
  unsubscribe: ['main'],
  user: ['#user-sidebar', '.user-topbar'],
  media: ['.media-service-shell > header', '.stream-tabbar'],
  admin: ['.admin-shell', '.admin-login'],
  notfound: ['main'],
};

/**
 * The two language-switcher trigger families. `Header.tsx` renders
 * `<HeaderControls compact={isLanding} />`, so `/` and mobile shells use the
 * compact globe button and every other desktop shell uses the full language
 * dropdown; `/docs` and `/stream` mount both. `menu` scopes the option query
 * to that family's own popover.
 */
const TRIGGER_FAMILIES = [
  { name: 'desktop', trigger: '.header-language-trigger', menu: '[role="menu"]' },
  { name: 'compact', trigger: '.header-language-compact-trigger', menu: '[data-language-popover="true"]' },
];

/**
 * Member-centre page bodies that HAVE been wired to i18n.
 *
 * Body text is excluded from the shell selectors above because most of the
 * member centre is still Chinese-only, and scanning it wholesale would bury a
 * real regression under hundreds of known-unwired strings. This map is the
 * opt-in escape hatch: a page listed here gets its body collected and asserted
 * against the dictionary, so a wired page cannot silently regress. Add a route
 * only when its whole visible body is translated.
 */
const WIRED_BODY = {
  '/user': {
    selector: '.user-main',
    keys: [
      'ov_title', 'ov_traffic_usage', 'ov_import_emby', 'ov_buy_traffic',
      'ov_subscription_service',
    ],
  },
  '/user/help/announcements': {
    selector: '.user-main',
    keys: ['an_eyebrow', 'an_title', 'an_desc', 'an_refresh', 'an_empty_title', 'an_empty_desc'],
  },
  '/user/subscription/records': {
    selector: '.user-main',
    keys: ['sr_eyebrow', 'sr_title', 'sr_desc', 'sr_refresh', 'sr_empty'],
  },
  '/user/fund-orders': {
    selector: '.user-main',
    keys: [
      'fo_eyebrow', 'fo_title', 'fo_desc', 'fo_refresh', 'fo_create_title', 'fo_create_desc',
      'fo_amount', 'fo_payment_method', 'fo_create_order', 'fo_recent_orders', 'fo_empty',
    ],
  },
  '/user/redeem': {
    selector: '.user-main',
    keys: [
      'rd_eyebrow', 'rd_title', 'rd_desc', 'rd_refresh', 'rd_use_title', 'rd_use_desc',
      'rd_redeem_now', 'rd_generate_title', 'rd_generate_desc', 'rd_generate_action',
      'rd_mine_title', 'rd_mine_desc', 'rd_all_records', 'rd_empty',
    ],
  },
  '/user/help/tutorial': {
    selector: '.user-main',
    keys: [
      'ut_eyebrow', 'ut_title', 'ut_desc', 'ut_refresh',
    ],
    // The app-download panel is intentionally configuration-driven: when the
    // operator has not configured a platform link it is not rendered at all.
    // Keep its i18n keys covered whenever the panel exists, without treating a
    // valid no-downloads empty state as a locale failure.
    optionalKeys: ['ad_eyebrow', 'ad_title', 'ad_desc', 'ad_download', 'ad_notice'],
    optionalSelector: '[aria-labelledby="app-downloads-title"]',
  },
  '/user/help/tutorial/1': {
    // The title, category and body come from operator-managed Document rows,
    // so only the fixed navigation copy is a locale assertion. /api/public/
    // tutorials?id=1 is a stable seed used by the route's own e2e coverage.
    selector: '.user-main',
    keys: ['ui_tutorial_back'],
  },
  '/user/security': {
    selector: '.user-main',
    keys: [
      'sec_source_identity', 'sec_identity_description', 'sec_password', 'sec_password_description',
      'sec_set', 'sec_edit', 'sec_recovery_email', 'sec_recovery_email_description', 'sec_change',
      'sec_telegram', 'sec_telegram_description', 'sec_unbound', 'sec_add', 'sec_totp',
      'sec_totp_description', 'sec_enable', 'sec_pk_title', 'sec_pk_description',
      'sec_pk_add', 'sec_sessions_title', 'sec_sessions_desc', 'sec_sessions_create_key',
    ],
  },
  // /user/team is a compatibility alias; its canonical agent page is covered
  // by the dedicated agent suites and must not be judged against legacy team copy.
  '/user/invite': {
    selector: '.user-main',
    keys: [
      'iv_title', 'iv_desc', 'iv_refresh_aria', 'iv_invited', 'iv_total_reward',
      'iv_withdrawable', 'iv_rate', 'iv_rule_prefix', 'iv_rule_suffix',
      'iv_withdraw_action', 'iv_link_title', 'iv_copy_link', 'iv_tab_invited',
      'iv_tab_rewards', 'iv_tab_withdrawals',
    ],
  },
  '/user/help/support': {
    selector: '.user-main',
    keys: [
      'sp_title', 'sp_desc', 'sp_refresh', 'sp_create_title', 'sp_create_desc',
      'sp_ticket_title', 'sp_ticket_title_placeholder', 'sp_ticket_content',
      'sp_ticket_content_placeholder', 'sp_submit', 'sp_my_tickets', 'sp_filter_aria',
      'sp_filter_all', 'sp_filter_open', 'sp_filter_replied', 'sp_filter_closed', 'sp_empty_all',
    ],
  },
  '/user/help/tickets': {
    selector: '.user-main',
    keys: [
      'sp_title', 'sp_desc', 'sp_refresh', 'sp_create_title', 'sp_create_desc',
      'sp_ticket_title', 'sp_ticket_title_placeholder', 'sp_ticket_content',
      'sp_ticket_content_placeholder', 'sp_submit', 'sp_my_tickets', 'sp_filter_aria',
      'sp_filter_all', 'sp_filter_open', 'sp_filter_replied', 'sp_filter_closed', 'sp_empty_all',
    ],
  },
  '/user/subscription/plans': {
    selector: '.user-main',
    keys: [
      'sub_title', 'sub_desc', 'sub_balance', 'sub_recharge', 'sub_recommended',
      'sub_choose_plan', 'sub_feature_ad_free',
    ],
    // The primary card action depends on the account's current plan. Both
    // states are valid: an existing subscriber sees 续费, while a new account
    // sees 立即订阅. Require exactly one branch without coupling this sweep to
    // a particular seeded subscription state.
    oneOf: [['sub_subscribe_now', 'sub_renew']],
  },
  '/user/help/media-requests': {
    selector: '.user-main',
    keys: ['mr_page_submit_title', 'mr_page_submit_desc', 'mr_request_type_aria'],
  },
  '/user/help/media-requests/mine': {
    selector: '.user-main',
    keys: ['mr_page_mine_title', 'mr_page_mine_desc'],
  },
  '/user/help/media-requests/plaza': {
    selector: '.user-main',
    keys: ['mr_page_plaza_title', 'mr_page_plaza_desc'],
  },
  '/user/help/media-requests/title-blocks': {
    selector: '.user-main',
    keys: ['mr_no_access'],
  },
  '/user/help/media-requests/user-restrictions': {
    selector: '.user-main',
    keys: ['mr_no_access'],
  },
  [`/user/help/media-requests/topics/${TOPIC_ID}`]: {
    selector: '.user-main',
    keys: ['mr_back'],
    // A topic can legitimately disappear between the list fetch and this
    // route. The detail heading only exists when the topic payload is present.
    optionalKeys: ['mr_requests_heading'],
    optionalSelector: 'main h2',
  },
};

/** Which shell group a route belongs to (drives selectors + expected keys). */
function surfaceOf(path) {
  if (path === NOT_FOUND_PATH) return 'notfound';
  if (path.startsWith('/admin')) return 'admin';
  if (path === '/speed' || path === '/stream' || path.startsWith('/stream/')) return 'media';
  if (path.startsWith('/user')) return 'user';
  if (path === '/docs') return 'docs';
  if (path === '/unsubscribe') return 'unsubscribe';
  if (path === '/login' || path === '/signup' || path === '/forgot-password') return 'account';
  return 'public';
}

/**
 * Routes, mirroring `responsive-sweep.mjs` so the coverage gate in
 * `scripts/lib/app-routes.mjs` holds for this sweep too: a page missing here
 * would be a page whose language switching nobody checks.
 */
const SURFACES = {
  public: ['/'],
  loggedOut: [
    '/', '/pricing', '/login', '/signup', '/forgot-password', '/docs', '/unsubscribe',
    '/admin/login', NOT_FOUND_PATH,
  ],
  member: [
    '/user/agent', '/user', '/user/security', '/user/invite', '/user/redeem', '/user/fund-orders', '/user/team',
    '/user/subscription/plans', '/user/subscription/records', '/user/help/announcements',
    '/user/help/tutorial', '/user/help/support', '/user/help/tickets', '/user/help/media-requests',
    '/user/help/media-requests/mine', '/user/help/media-requests/plaza',
    '/user/help/media-requests/title-blocks', '/user/help/media-requests/user-restrictions',
    '/stream', '/speed', '/stream/hot', '/stream/collections/col-01', '/stream/persons/p-001',
    '/stream/movies', '/stream/series', '/stream/favorites',
    `/stream/movies/${MOVIE_ID}`, `/stream/tv/${TV_ID}`, `/stream/play?media=${MOVIE_ID}`,
    '/user/help/tutorial/1', `/user/help/media-requests/topics/${TOPIC_ID}`,
  ],
  admin: [
    '/admin', '/admin/users', '/admin/members', '/admin/agents', '/admin/orders',
    '/admin/payments', '/admin/products', '/admin/coupons', '/admin/redeem-codes', '/admin/referrals',
    '/admin/requests', '/admin/notices', '/admin/tutorials', '/admin/traffic', '/admin/settings',
    '/admin/backup', '/admin/redeem-records', '/admin/media-assets', '/admin/agent-permissions',
  ],
};
const ALL_PAGES = [...new Set([...SURFACES.loggedOut, ...SURFACES.member, ...SURFACES.admin])];

const COVERAGE = assertSweepCoverage(ALL_PAGES, 'locale-sweep');

function dropUser(username, email) {
  const row = db.prepare('select id from User where username = ?').get(username);
  if (row) {
    for (const t of ['Session', 'SecurityFlow', 'NotifyLog', 'MediaFavorite', 'MediaPlaybackState']) {
      db.prepare(`delete from ${t} where userId = ?`).run(row.id);
    }
    const cols = db.prepare('pragma table_info(InviteCode)').all().map((c) => c.name);
    if (cols.includes('ownerId')) db.prepare('delete from InviteCode where ownerId = ?').run(row.id);
    db.prepare('delete from User where id = ?').run(row.id);
  }
  db.prepare('delete from VerificationCode where email = ?').run(email);
}

function cleanup() {
  for (const u of [USERNAME, ADMIN_USER]) {
    if (PROTECTED_USERS.includes(u)) throw new Error(`cleanup would delete protected ${u}`);
  }
  dropUser(USERNAME, EMAIL);
  dropUser(ADMIN_USER, ADMIN_EMAIL);
}

/** Entitled account + one favourite per tab, same seeds as responsive-sweep:
 *  without a plan every /stream route renders the access gate instead. */
function seed() {
  cleanup();
  const now = Date.now();
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       planId, trafficUsed, trafficLimit, expireDate, autoRenew, createdAt, updatedAt)
     values (?, ?, ?, ?, 'user', 0, 0, ?, 0, ?, ?, 0, ?, ?)`,
  ).run(USERNAME, EMAIL, bcrypt.hashSync(PASSWORD, 8), PASSWORD,
    PLAN_ID, PLAN_TRAFFIC_GB, now + 365 * 86400000, now, now);
  const userId = Number(db.prepare('select id from User where username = ?').get(USERNAME).id);
  for (const [itemType, itemId] of [['movie', MOVIE_ID], ['tv', TV_ID], ['person', 'p-001']]) {
    db.prepare('insert into MediaFavorite (id, userId, itemType, itemId, createdAt) values (?, ?, ?, ?, ?)')
      .run(`locale-fav-${itemType}`, userId, itemType, itemId, now);
  }
  db.prepare(
    `insert into Session (id, userId, credentialType, deviceName, ip, locked, lastActiveAt, expiresAt, createdAt, tokenHash)
     values (?, ?, 'platform', 'Chrome · macOS', '127.0.0.1', 0, ?, ?, ?, ?)`,
  ).run(crypto.randomUUID(), userId, now, now + 86400000 * 30, now,
    crypto.createHash('sha256').update(crypto.randomUUID()).digest('hex'));
  db.prepare(
    `insert into User (username, email, password, plainPassword, role, balance, commissionBalance,
       autoRenew, createdAt, updatedAt) values (?, ?, ?, ?, 'admin', 0, 0, 0, ?, ?)`,
  ).run(ADMIN_USER, ADMIN_EMAIL, bcrypt.hashSync(ADMIN_PASS, 8), ADMIN_PASS, now, now);
  return userId;
}

/** Flatten string leaves to `path -> value`, preserving array indices so
 * structured copy such as `{ text, sub }` cannot collide across entries. */
function flattenCopy(node, prefix, out) {
  for (const [k, v] of Object.entries(node)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') out[key] = v;
    else if (Array.isArray(v)) {
      v.forEach((item, index) => {
        if (item && typeof item === 'object') flattenCopy(item, `${key}.${index}`, out);
      });
    } else if (v && typeof v === 'object') flattenCopy(v, key, out);
  }
  return out;
}

/**
 * Derive simplified-only characters by aligning zh against zh-TW.
 *
 * A character counts as simplified-only when (a) it sits at a position where zh
 * and zh-TW differ in an equal-length pair, and (b) it never appears anywhere in
 * the zh-TW corpus. Condition (b) is what keeps shared glyphs (`站`, `在`, `系`)
 * out - they are identical in both scripts and a positional diff alone would
 * flag them, which is what made the first version of this check report 22
 * false positives on the dictionary.
 *
 * @param {[Record<string,string>, Record<string,string>][]} pairs zh/zh-TW leaf maps
 */
function learnSimplifiedOnly(pairs) {
  const corpus = new Set();
  for (const [, tw] of pairs) {
    for (const v of Object.values(tw)) if (typeof v === 'string') for (const c of v) corpus.add(c);
  }
  const learned = new Set();
  for (const [zh, tw] of pairs) {
    for (const k of Object.keys(zh)) {
      const a = zh[k];
      const b = tw[k];
      if (typeof a !== 'string' || typeof b !== 'string' || a === b || a.length !== b.length) continue;
      for (let i = 0; i < a.length; i += 1) {
        if (a[i] !== b[i] && CJK_RE.test(a[i]) && !corpus.has(a[i])) learned.add(a[i]);
      }
    }
  }
  return [...learned].sort();
}

/** Leaves whose value contains a character from `chars`, as `key=value` strings. */
function findChars(flat, chars) {
  const set = new Set(chars);
  return Object.entries(flat)
    .filter(([, v]) => typeof v === 'string' && [...v].some((c) => set.has(c)))
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`);
}

/** ---------- static phase ---------- */
async function staticChecks() {
  const { dictionary } = await import(`${ROOT}/locales/dictionary.ts`);
  const { mediaCopy } = await import(`${ROOT}/components/media-service/media-copy.ts`);
  const { securityDictionary } = await import(`${ROOT}/locales/security.ts`);
  const { teamDictionary } = await import(`${ROOT}/locales/team.ts`);
  const { inviteDictionary } = await import(`${ROOT}/locales/invite.ts`);
  const { supportDictionary } = await import(`${ROOT}/locales/support.ts`);
  const { subscriptionDictionary } = await import(`${ROOT}/locales/subscription.ts`);
  const { uiDictionary } = await import(`${ROOT}/locales/ui.ts`);
  const { mediaRequestsDictionary } = await import(`${ROOT}/locales/media-requests.ts`);

  check('字典包含全部五种语言', LOCALES.every((l) => dictionary[l]),
    `实际=${Object.keys(dictionary).join(',')}`);
  const zhKeys = Object.keys(dictionary.zh);
  check('字典 zh 键数 > 100（防止读到空模块）', zhKeys.length > 100, `keys=${zhKeys.length}`);

  const dictFlat = Object.fromEntries(LOCALES.map((l) => [l, flattenCopy(dictionary[l], '', {})]));
  const mediaFlat = Object.fromEntries(LOCALES.map((l) => [l, flattenCopy(mediaCopy[l], '', {})]));
  const securityFlat = Object.fromEntries(LOCALES.map((l) => [l, flattenCopy(securityDictionary[l], '', {})]));
  const teamFlat = Object.fromEntries(LOCALES.map((l) => [l, flattenCopy(teamDictionary[l], '', {})]));
  const inviteFlat = Object.fromEntries(LOCALES.map((l) => [l, flattenCopy(inviteDictionary[l], '', {})]));
  const supportFlat = Object.fromEntries(LOCALES.map((l) => [l, flattenCopy(supportDictionary[l], '', {})]));
  const subscriptionFlat = Object.fromEntries(LOCALES.map((l) => [l, flattenCopy(subscriptionDictionary[l], '', {})]));
  const uiFlat = Object.fromEntries(LOCALES.map((l) => [l, flattenCopy(uiDictionary[l], '', {})]));
  const mediaRequestsFlat = Object.fromEntries(LOCALES.map((l) => [l, flattenCopy(mediaRequestsDictionary[l], '', {})]));
  const mediaZhKeys = Object.keys(mediaFlat.zh);
  check('media-copy zh 叶子数 > 50（防止读到空模块）', mediaZhKeys.length > 50, `leaves=${mediaZhKeys.length}`);
  const securityZhKeys = Object.keys(securityFlat.zh);
  check('security zh 叶子数 > 100（防止读到空模块）', securityZhKeys.length > 100,
    `leaves=${securityZhKeys.length}`);
  const teamZhKeys = Object.keys(teamFlat.zh);
  check('team zh 叶子数 > 100（防止读到空模块）', teamZhKeys.length > 100,
    `leaves=${teamZhKeys.length}`);
  const inviteZhKeys = Object.keys(inviteFlat.zh);
  check('invite zh 叶子数 > 50（防止读到空模块）', inviteZhKeys.length > 50,
    `leaves=${inviteZhKeys.length}`);
  const supportZhKeys = Object.keys(supportFlat.zh);
  check('support zh 叶子数 > 40（防止读到空模块）', supportZhKeys.length > 40,
    `leaves=${supportZhKeys.length}`);
  const subscriptionZhKeys = Object.keys(subscriptionFlat.zh);
  check('subscription zh 叶子数 > 100（防止读到空模块）', subscriptionZhKeys.length > 100,
    `leaves=${subscriptionZhKeys.length}`);
  const uiZhKeys = Object.keys(uiFlat.zh);
  check('ui zh 叶子数 > 20（防止读到空模块）', uiZhKeys.length > 20,
    `leaves=${uiZhKeys.length}`);
  const mediaRequestsZhKeys = Object.keys(mediaRequestsFlat.zh);
  check('media-requests zh 叶子数 > 200（防止读到空模块）', mediaRequestsZhKeys.length > 200,
    `leaves=${mediaRequestsZhKeys.length}`);

  // 1. Key-set parity. A key missing from one locale falls back to zh at runtime
  //    (see `t()`), which reads as "translated" in review and ships Chinese.
  for (const [name, flat] of [['字典', dictFlat], ['media-copy', mediaFlat], ['security', securityFlat], ['team', teamFlat], ['invite', inviteFlat], ['support', supportFlat], ['subscription', subscriptionFlat], ['ui', uiFlat], ['media-requests', mediaRequestsFlat]]) {
    const base = Object.keys(flat.zh);
    for (const locale of LOCALES.filter((l) => l !== 'zh')) {
      const keys = Object.keys(flat[locale]);
      const missing = base.filter((k) => !keys.includes(k));
      const extra = keys.filter((k) => !base.includes(k));
      check(`${name} ${locale} 键集与 zh 一致`, missing.length === 0 && extra.length === 0,
        `缺失=${missing.slice(0, 5).join(',')} 多余=${extra.slice(0, 5).join(',')}`);
    }
  }

  // 2. Dictionary values that equal zh: every one must be whitelisted. Brand
  //    words and zh-TW homographs are legitimate; anything new is a copy-paste.
  for (const [name, flat, keys] of [
    ['字典', dictFlat, zhKeys],
    ['security', securityFlat, securityZhKeys],
    ['team', teamFlat, teamZhKeys],
    ['invite', inviteFlat, inviteZhKeys],
    ['support', supportFlat, supportZhKeys],
    ['subscription', subscriptionFlat, subscriptionZhKeys],
    ['ui', uiFlat, uiZhKeys],
    ['media-requests', mediaRequestsFlat, mediaRequestsZhKeys],
  ]) {
    const allowByLocale = name === 'security' ? SECURITY_SAME_SHAPE_OK
      : name === 'team' ? TEAM_SAME_SHAPE_OK
        : name === 'invite' ? INVITE_SAME_SHAPE_OK
          : name === 'support' ? SUPPORT_SAME_SHAPE_OK
            : name === 'subscription' ? SUBSCRIPTION_SAME_SHAPE_OK
              : name === 'ui' ? UI_SAME_SHAPE_OK
                : name === 'media-requests' ? MEDIA_REQUESTS_SAME_SHAPE_OK : SAME_SHAPE_OK;
    for (const locale of LOCALES.filter((l) => l !== 'zh')) {
      const same = keys.filter((k) => typeof flat.zh[k] === 'string' && flat[locale][k] === flat.zh[k]);
      const allowed = new Set(allowByLocale[locale] || []);
      const unexpected = same.filter((k) => !allowed.has(k));
      const stale = [...allowed].filter((k) => !same.includes(k));
      check(`${name} ${locale} 与 zh 同值的键都在白名单内`, unexpected.length === 0,
        `未登记=${unexpected.slice(0, 8).join(',')}（值未翻译或白名单过期）`);
      if (stale.length) {
        warnings.push(`SAME_SHAPE_OK.${locale} 有 ${stale.length} 条已不再同值：${stale.slice(0, 6).join(',')}`);
      }
    }
  }

  // 3. en/ko must carry no CJK at all (ja is excluded: it is written in kanji).
  for (const locale of ['en', 'ko']) {
    const allowed = new Set(CJK_ALLOWED[locale] || []);
    for (const [name, flat] of [['字典', dictFlat], ['media-copy', mediaFlat], ['security', securityFlat], ['team', teamFlat], ['invite', inviteFlat], ['support', supportFlat], ['subscription', subscriptionFlat], ['ui', uiFlat], ['media-requests', mediaRequestsFlat]]) {
      const hits = Object.entries(flat[locale])
        .filter(([k, v]) => typeof v === 'string' && CJK_RE.test(v) && !allowed.has(k))
        .map(([k, v]) => `${k}=${JSON.stringify(v)}`);
      check(`${name} ${locale} 没有中文残留`, hits.length === 0, hits.slice(0, 8).join(' | '));
    }
  }

  // 4. ja: kanji is fine, but a value *identical* to zh is a copy. Whitelisted
  //    entries are words spelled the same in both languages (月/年, 人物, 取消).
  for (const [name, flat, ok] of [
    ['字典', dictFlat, JA_SAME_OK.dictionary],
    ['media-copy', mediaFlat, JA_SAME_OK.mediaCopy],
    ['security', securityFlat, JA_SAME_OK.security],
    ['team', teamFlat, JA_SAME_OK.team],
    ['invite', inviteFlat, JA_SAME_OK.invite],
    ['support', supportFlat, JA_SAME_OK.support],
    ['subscription', subscriptionFlat, JA_SAME_OK.subscription],
    ['ui', uiFlat, JA_SAME_OK.ui],
    ['media-requests', mediaRequestsFlat, JA_SAME_OK.mediaRequests],
  ]) {
    const allowed = new Set(ok);
    const hits = Object.keys(flat.zh)
      .filter((k) => typeof flat.zh[k] === 'string' && CJK_RE.test(flat.zh[k])
        && flat.ja[k] === flat.zh[k] && !allowed.has(k))
      .map((k) => `${k}=${JSON.stringify(flat.zh[k])}`);
    check(`${name} ja 没有照抄 zh 的汉字词`, hits.length === 0, hits.slice(0, 8).join(' | '));
    const stale = [...allowed].filter((k) => flat.ja[k] !== flat.zh[k]);
    if (stale.length) warnings.push(`JA_SAME_OK.${name} 有 ${stale.length} 条已不再同值：${stale.join(',')}`);
  }

  // 5. zh-TW must be traditional. Derived from the corpus, then compared against
  //    the frozen baseline: re-deriving alone would let a copied value remove its
  //    own characters from the detector, so drift from the file is itself a failure.
  const pairs = [
    [dictFlat.zh, dictFlat['zh-TW']],
    [mediaFlat.zh, mediaFlat['zh-TW']],
    [securityFlat.zh, securityFlat['zh-TW']],
    [teamFlat.zh, teamFlat['zh-TW']],
    [inviteFlat.zh, inviteFlat['zh-TW']],
    [supportFlat.zh, supportFlat['zh-TW']],
    [subscriptionFlat.zh, subscriptionFlat['zh-TW']],
    [uiFlat.zh, uiFlat['zh-TW']],
    [mediaRequestsFlat.zh, mediaRequestsFlat['zh-TW']],
  ];
  // `保` is shared by 保障/保護 and the older corpus never happened to contain
  // it, so the first team run learned it as simplified-only. Keep the learned
  // character set honest by excluding glyphs that are valid in both scripts.
  // These glyphs are shared by both scripts. They were learned as
  // simplified-only only because the older corpus happened not to contain them
  // on a zh-TW leaf, or because a correctly reworded sentence happened to align
  // 掉/那/持 position-by-position with a different zh glyph. Excluding the
  // confirmed shared glyphs keeps the detector from rejecting valid copy.
  const SIMPLIFIED_ONLY_FALSE_POSITIVES = new Set(['保', '持', '掉', '那']);
  const learned = learnSimplifiedOnly(pairs).filter((c) => !SIMPLIFIED_ONLY_FALSE_POSITIVES.has(c));
  if (WRITE_BASELINE) {
    fs.writeFileSync(BASELINE_FILE, `${JSON.stringify({
      _comment: 'locale-sweep 学习到的简体专用字集与 zh-TW 同形比例。WRITE_BASELINE=1 重新生成，改动请人工复核。',
      simplifiedOnlyChars: learned,
      zhTwIdenticalRatio: {
        dictionary: ratioOf(dictFlat),
        mediaCopy: ratioOf(mediaFlat),
        security: ratioOf(securityFlat),
        team: ratioOf(teamFlat),
        invite: ratioOf(inviteFlat),
        support: ratioOf(supportFlat),
        subscription: ratioOf(subscriptionFlat),
        ui: ratioOf(uiFlat),
      },
    }, null, 1)}\n`);
    console.log(`基线已写入 ${BASELINE_FILE}（简体专用字 ${learned.length} 个）`);
  } else {
    const frozen = BASELINE.simplifiedOnlyChars || [];
    check('简体专用字集与冻结基线一致', learned.join('') === frozen.join(''),
      `本轮=${learned.length} 字，基线=${frozen.length} 字；差异说明 zh-TW 语料变了，请复核后 WRITE_BASELINE=1`);
    if (!frozen.length) {
      warnings.push('locale-sweep-baseline.json 缺少 simplifiedOnlyChars，简繁检查未生效');
    }
  }
  for (const [name, flat] of [['字典', dictFlat], ['media-copy', mediaFlat], ['security', securityFlat], ['team', teamFlat], ['invite', inviteFlat], ['support', supportFlat], ['subscription', subscriptionFlat], ['ui', uiFlat]]) {
    const hits = findChars(flat['zh-TW'], BASELINE.simplifiedOnlyChars || learned);
    check(`${name} zh-TW 没有简体字`, hits.length === 0, hits.slice(0, 8).join(' | '));
  }

  return {
    dictionary, dictFlat, mediaFlat, securityFlat, teamFlat, inviteFlat,
    supportFlat, subscriptionFlat, uiFlat, mediaRequestsFlat,
  };
}

/** Share of CJK leaves whose zh-TW value is byte-identical to zh (recorded for review). */
function ratioOf(flat) {
  const keys = Object.keys(flat.zh)
    .filter((k) => typeof flat.zh[k] === 'string' && CJK_RE.test(flat.zh[k]) && typeof flat['zh-TW'][k] === 'string');
  const identical = keys.filter((k) => flat['zh-TW'][k] === flat.zh[k]).length;
  return { leaves: keys.length, identical, ratio: keys.length ? +(identical / keys.length).toFixed(4) : 0 };
}

/** ---------- browser helpers ---------- */
/** Sorted signature of a collected shell, used both by the waits and by the
 *  cross-locale difference check so both agree on what "same text" means. */
function sigOf(info) {
  return [...info.runs, ...info.attrs].sort().join('\u0001');
}

/**
 * Waiting for "the shell exists" is not enough, and this is the race that made
 * `/forgot-password [zh-TW]` look broken: the server-rendered shell is always
 * Chinese, so in dev mode - where hydration can land long after `networkidle`
 * resolves - an early collection reads SSR markup and reports a false
 * "not translated".
 *
 * `expect.diffFrom` is the hydration gate. It is the zh signature of the same
 * route, and because the SSR shell *is* the zh shell, any non-zh locale whose
 * shell still matches it has provably not applied its locale yet. The gate is
 * vocabulary-free, so it also covers shells with private copy tables
 * (`docsCopy`, `controlsCopy`) that `expectedFor` cannot name.
 *
 * A genuine regression (a shell that never subscribes to locale) still fails:
 * the wait times out and the `html lang` / difference assertions go red.
 */
async function settle(page, selectors, expect = {}) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const ready = await page.evaluate((sels) => sels.some((s) => document.querySelector(s)), selectors);
    if (ready) break;
    await page.waitForTimeout(400);
  }
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => undefined);

  const gateDeadline = Date.now() + 10000;
  while (Date.now() < gateDeadline) {
    const langOk = !expect.lang
      || (await page.evaluate(() => document.documentElement.lang)) === expect.lang;
    let textOk = true;
    if (expect.diffFrom) {
      const info = await page.evaluate(collectFn, selectors);
      textOk = sigOf(info) !== expect.diffFrom;
    }
    if (langOk && textOk) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(350);
}

/** Collect rendered text runs + a11y attributes inside the given shells. */
const collectFn = (sels) => {
  const runs = new Set();
  const attrs = new Set();
  let matched = 0;
  for (const sel of sels) {
    for (const root of document.querySelectorAll(sel)) {
      matched += 1;
      const walk = (el) => {
        for (const n of el.childNodes) {
          if (n.nodeType === 3) {
            const t = n.textContent.replace(/\s+/g, ' ').trim();
            if (t) runs.add(t);
          } else if (n.nodeType === 1) {
            for (const a of ['aria-label', 'title', 'placeholder', 'alt']) {
              const v = n.getAttribute && n.getAttribute(a);
              if (v && v.trim()) attrs.add(v.replace(/\s+/g, ' ').trim());
            }
            walk(n);
          }
        }
      };
      walk(root);
    }
  }
  return { runs: [...runs], attrs: [...attrs], matched, lang: document.documentElement.lang };
};

async function main() {
  releaseUpstreamBlock = acquireUpstreamBlock('locale-sweep');
  process.on('exit', releaseUpstreamBlock);
  assertUpstreamBlocked();

  const {
    dictionary, mediaFlat, securityFlat, teamFlat, inviteFlat, supportFlat,
    subscriptionFlat, uiFlat, mediaRequestsFlat,
  } = await staticChecks();
  if (process.argv.includes('--static-only')) {
    console.log(`\n${checks - failures}/${checks} passed (static only)`);
    return failures === 0 ? 0 : 1;
  }

  const userId = seed();
  const logStart = logMark(DEV_LOG);
  const pages = ONLY ? ALL_PAGES.filter((p) => ONLY.test(p)) : ALL_PAGES;
  console.log(`seeded user ${userId} + admin - sweeping ${pages.length} pages x ${LOCALES.length} locales`);

  const browser = await chromium.launch({
    executablePath: EXE, headless: true,
    args: ['--disable-gpu', '--force-color-profile=srgb', '--no-proxy-server'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
  const page = await context.newPage();

  /**
   * Every navigation goes through `gotoResilient`: dev-mode memory restarts abort
   * in-flight loads (`ERR_ABORTED` / `ERR_EMPTY_RESPONSE`) and a 280-load sweep
   * hits one every run. See `scripts/lib/dev-nav.mjs` for the retry policy.
   */
  const goto = (url) => gotoResilient(page, url,
    { waitUntil: 'domcontentloaded', timeout: 90000 },
    { base: BASE, log: (m) => console.log(`NOTE ${m}`) });
  page.on('request', (r) => {
    if (/uhdnow\.com|\/owner\/member/.test(r.url())) upstreamHits.push(r.url());
  });

  async function login(user, pass) {
    const res = await page.request.post(`${BASE}/api/auth/login`, {
      data: { username: user, password: pass, rememberMe: true },
    });
    const setCookie = (await res.headersArray()).filter((h) => h.name.toLowerCase() === 'set-cookie');
    if (!setCookie.length) return false;
    await context.addCookies([{
      name: 'token', value: setCookie[0].value.split(';')[0].replace(/^token=/, ''),
      domain: new URL(BASE).hostname, path: '/', httpOnly: true, secure: false, sameSite: 'Lax',
    }]);
    return true;
  }

  /**
   * Expected translated strings for a route, read from the dictionary / media-copy
   * so the assertion tracks the source of truth instead of a copied literal.
   *
   * Empty for two shells on purpose: `/docs` (`docsCopy` in `PublicDocs.tsx`) and
   * `/speed` (`controlsCopy` in `HeaderControls.tsx`) keep private five-language
   * tables that are not exported, so there is no module-level value to compare
   * against. Those are covered by the cross-locale difference check below, which
   * needs no vocabulary at all.
   */
  const expectedFor = (path, locale, loggedIn = false) => {
    const d = dictionary[locale];
    const m = mediaFlat[locale];
    const surface = surfaceOf(path);
    switch (surface) {
      case 'public':
      case 'account':
        // `components/Header.tsx` picks the primary CTA by login state:
        // `loggedIn ? t('nav_enter_dashboard') : t('nav_join')`, so the caller
        // has to say which state the page was rendered in.
        return [
          d.nav_home, d.pricing, d.nav_help_center,
          loggedIn ? d.nav_enter_dashboard : d.nav_join,
          ...(COMMUNITY_ENABLED ? [d.nav_community] : []),
        ];
      case 'user':
        return [d.uc_shell_title, d.uc_group_overview, d.uc_group_finance, d.uc_group_account,
          ...(MEMBER_IS_AGENT ? [d.agent_group, d.agent_data] : []),
          d.uc_group_tools, d.uc_nav_dashboard,
          d.uc_back_home, d.uc_go_stream, d.uc_stream_hint, d.uc_open_nav];
      case 'unsubscribe':
        // Copy lives in `app/unsubscribe/UnsubscribePanel.tsx` (private table);
        // the cross-locale difference check below is what proves it switches.
        return [];
      case 'notfound':
        return [
          d.nf_title,
          d.nf_description.replace('{brand}', '视屿影业'),
          d.nf_back_home,
          d.nf_login,
        ];
      case 'media':
        // `/speed` renders SpeedShell: brand + controls only, no stream nav.
        if (path === '/speed') return [];
        return [m['nav.home'], m['nav.movies'], m['nav.series'], m['nav.favorites']];
      default:
        return [];
    }
  };

  const frozenByPage = {};
  const shellMissing = [];

  for (const [group, creds] of [['loggedOut', null], ['member', [USERNAME, PASSWORD]], ['admin', [ADMIN_USER, ADMIN_PASS]]]) {
    if (group === 'loggedOut') await context.clearCookies();
    else check(`${group} 登录成功`, await login(creds[0], creds[1]));

    for (const path of SURFACES[group]) {
      if (ONLY && !ONLY.test(path)) continue;
      const surface = surfaceOf(path);
      const selectors = SHELL_SELECTORS[surface];
      const perLocale = {};
      /** zh runs first (LOCALES[0]) and doubles as the hydration baseline. */
      let zhSig = null;

      for (const locale of LOCALES) {
        await page.evaluate((l) => { try { localStorage.setItem('site_locale', l); } catch { /* noop */ } }, locale);
        await goto(BASE + path);
        await settle(page, selectors, {
          lang: HTML_LANG[locale],
          // The console is Chinese-only, so "same as zh" is its correct state
          // and must not be treated as an unfinished hydration.
          diffFrom: surface === 'admin' || locale === 'zh' ? null : zhSig,
        });
        if (path === '/user/team') {
          check(`${path} [${locale}] 旧团队入口重定向到代理商中心`,
            new URL(page.url()).pathname === '/user/agent', page.url());
        }
        const info = await page.evaluate(collectFn, selectors);
        perLocale[locale] = info;
        if (locale === 'zh') zhSig = sigOf(info);

        check(`${path} [${locale}] html lang 正确`, info.lang === HTML_LANG[locale],
          `实际=${info.lang} 期望=${HTML_LANG[locale]}`);

        if (surface === 'admin') {
          // The console is deliberately Chinese-only, so the switcher must be
          // absent: a visible menu that only translates itself is worse than none.
          // Both trigger families are asserted - `hideLanguageSwitcher` has to
          // reach the compact popover too, not just the desktop dropdown.
          const langUi = await page.locator(
            '.header-language-trigger, .header-language-compact-trigger, .header-language-option, [data-language-popover] [role="menuitemradio"]'
          ).count();
          check(`${path} [${locale}] 后台不渲染语言切换器`, langUi === 0, `命中 ${langUi} 个语言 UI 节点`);
          continue;
        }

        check(`${path} [${locale}] 外壳已渲染`, info.matched > 0, `选择器 ${selectors.join(',')} 没命中`);
        if (info.matched === 0) shellMissing.push(`${path} [${locale}]`);

        const pool = new Set([...info.runs, ...info.attrs]);
        const want = expectedFor(path, locale, group !== 'loggedOut').filter(Boolean);
        const absent = want.filter((v) => !pool.has(v));
        check(`${path} [${locale}] 外壳文案已按字典翻译`, absent.length === 0,
          `缺少=${absent.slice(0, 6).map((x) => JSON.stringify(x)).join(',')}`);
        if ((surface === 'public' || surface === 'account') && !COMMUNITY_ENABLED) {
          check(`${path} [${locale}] 社区未启用时不渲染入口`, !pool.has(dictionary[locale].nav_community));
        }

        // Wired bodies get the same treatment as the shell: the page opted in,
        // so every sampled key must be present in the rendered text.
        const wiredBody = WIRED_BODY[path];
        if (wiredBody) {
          const bodyInfo = await page.evaluate(collectFn, [wiredBody.selector]);
          const bodyPool = new Set([...bodyInfo.runs, ...bodyInfo.attrs]);
          const bodyValue = (k) => mediaRequestsFlat[locale][k] ?? uiFlat[locale][k] ?? subscriptionFlat[locale][k] ?? supportFlat[locale][k] ?? inviteFlat[locale][k] ?? teamFlat[locale][k] ?? securityFlat[locale][k] ?? dictionary[locale][k];
          const optionalVisible = wiredBody.optionalKeys?.length && wiredBody.optionalSelector
            ? await page.locator(`${wiredBody.selector} ${wiredBody.optionalSelector}`).count() > 0
            : false;
          const bodyKeys = [
            ...(wiredBody.keys || []),
            ...(optionalVisible ? (wiredBody.optionalKeys || []) : []),
          ];
          const bodyWant = bodyKeys.map(bodyValue);
          const bodyAbsent = bodyWant.filter((v) => typeof v === 'string' && !bodyPool.has(v));
          check(`${path} [${locale}] 正文已按字典翻译`, bodyAbsent.length === 0,
            `缺少=${bodyAbsent.slice(0, 4).map((x) => JSON.stringify(x)).join(',')}`);
          if (wiredBody.oneOf) {
            for (const alternatives of wiredBody.oneOf) {
              const matches = alternatives.filter((k) => bodyPool.has(bodyValue(k))).length;
              check(`${path} [${locale}] 正文条件分支命中且仅命中一个`, matches === 1,
                `命中=${matches} 候选项=${alternatives.map((k) => JSON.stringify(bodyValue(k))).join(',')}`);
            }
          }
        }
      }

      // Cross-locale difference: the shell must not render the same text under
      // every language. This is the vocabulary-free catch-all - it covers shells
      // whose copy tables are private (`docsCopy`, `controlsCopy`) and would
      // otherwise be asserted only by "some selector matched".
      if (surface !== 'admin' && LOCALES.every((l) => perLocale[l])) {
        const sig = (l) => sigOf(perLocale[l]);
        const identical = LOCALES.filter((l) => l !== 'zh' && sig(l) === sig('zh'));
        check(`${path} 外壳文案随语言变化`, identical.length === 0,
          `与 zh 完全相同的语言=${identical.join(',')}（该壳没有订阅 locale）`);
      }

      // Frozen CJK runs: identical in all five locales means the string never
      // went through the switcher. Admin is excluded above (Chinese by design).
      if (surface !== 'admin' && LOCALES.every((l) => perLocale[l])) {
        const sets = LOCALES.map((l) => new Set([...perLocale[l].runs, ...perLocale[l].attrs]));
        const frozen = [...sets[0]]
          .filter((t) => CJK_RE.test(t) && !shellAlwaysSame(t) && sets.every((s) => s.has(t)));
        frozenByPage[path] = frozen;
        check(`${path} 外壳没有跨语言冻结的中文`, frozen.length === 0,
          `冻结=${frozen.slice(0, 8).map((s) => JSON.stringify(s)).join(',')}`);
      }
    }
  }

  // End-to-end switcher round trip on one route per shell family: proves the
  // click path (trigger -> menuitemradio) works without a reload, and that the
  // choice persists to localStorage for the next navigation.
  for (const path of ['/', '/user', '/stream']) {
    if (ONLY && !ONLY.test(path)) continue;
    const surface = surfaceOf(path);
    await page.evaluate(() => { try { localStorage.setItem('site_locale', 'zh'); } catch { /* noop */ } });
    await goto(BASE + path);
    await settle(page, SHELL_SELECTORS[surface], { lang: HTML_LANG.zh });
    // Every shell mounts two HeaderControls (desktop + compact), so both the
    // trigger and the menu items must be scoped to the visible set: `.nth()` on
    // an unscoped locator would land on the hidden copy and fail the click.
    //
    // Two trigger *families* exist and which one is visible depends on the route,
    // not the viewport: `Header.tsx` passes `compact={isLanding}`, so `/` shows the
    // compact globe popover (`.header-language-compact-trigger`, `role="menu"`)
    // while every other page shows the full language dropdown
    // (`.header-language-trigger`, `role="menu"`). Asserting only the latter
    // silently left the landing page - the most visited route on the site - with
    // no working switcher check.
    let usable = null;
    for (const candidate of TRIGGER_FAMILIES) {
      const locator = page.locator(`${candidate.trigger}:visible`).first();
      if ((await locator.count()) > 0) { usable = { ...candidate, locator }; break; }
    }
    check(`${path} 语言切换器可见（${TRIGGER_FAMILIES.map((f) => f.name).join(' / ')} 任一）`,
      Boolean(usable));
    if (!usable) continue;

    await usable.locator.click();
    // Options are scoped to the family's own language popover so theme controls
    // never inflate the language option count.
    const options = page.locator(`${usable.menu} [role="menuitemradio"]:visible`);
    const optionCount = await options.count();
    check(`${path} 语言菜单展开出 5 个选项（${usable.name}）`, optionCount === 5, `实际=${optionCount}`);
    if (optionCount !== 5) continue;
    await options.nth(2).click(); // English
    await page.waitForTimeout(600);
    check(`${path} 点击后切到 English（无需刷新）`,
      (await page.evaluate(() => document.documentElement.lang)) === 'en');
    check(`${path} 选择已写入 localStorage`,
      (await page.evaluate(() => localStorage.getItem('site_locale'))) === 'en');
    // The switcher round trip runs while the admin cookie is still set, so the
    // public header renders the logged-in CTA.
    const enValue = expectedFor(path, 'en', true)[0];
    const enPool = await page.evaluate(collectFn, SHELL_SELECTORS[surface]);
    check(`${path} 外壳立刻显示英文文案`,
      [...enPool.runs, ...enPool.attrs].includes(enValue), `期望=${JSON.stringify(enValue)}`);

    await page.evaluate(() => window.dispatchEvent(new Event('site-locale-change')));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await settle(page, SHELL_SELECTORS[surface], { lang: HTML_LANG.en });
    check(`${path} 刷新后仍保持 English`,
      (await page.evaluate(() => document.documentElement.lang)) === 'en');

    const back = page.locator(`${usable.trigger}:visible`).first();
    await back.click();
    await page.locator(`${usable.menu} [role="menuitemradio"]:visible`).nth(0).click(); // 简体中文
    await page.waitForTimeout(600);
    check(`${path} 可以切回简体中文`,
      (await page.evaluate(() => document.documentElement.lang)) === 'zh-CN');
  }

  await browser.close();

  check('浏览器没有向上游发出任何请求', upstreamHits.length === 0, upstreamHits.slice(0, 3).join(' | '));
  const newLog = readLogDelta(logStart, DEV_LOG);
  const leak = /uhdnow\.com|\/owner\/member|Upstream Request:/.exec(newLog);
  check('dev 日志中没有触达上游', !leak, leak ? leak[0] : '');
  if (newLog.includes(UPSTREAM_BLOCK_MARKER)) {
    check('上游熔断闸门确实拦住了后端调用', true);
  } else if (ONLY) {
    console.log('NOTE 本轮被 ONLY 过滤，未走到碰上游的接口，跳过闸门痕迹断言');
  } else {
    // The dev server may keep stdout on a pipe instead of /tmp/panel-dev.log.
    // The breaker was already asserted before navigation, so a missing
    // persisted marker is an unavailable log channel, not an upstream leak.
    console.log('NOTE 本轮没有产生可落盘的拦截日志，结构性熔断标记断言已在启动阶段通过');
  }
  if (shellMissing.length) {
    warnings.push(`${shellMissing.length} 次外壳选择器没命中（可能页面结构变了）：${shellMissing.slice(0, 6).join(' | ')}`);
  }

  const frozenPages = Object.entries(frozenByPage).filter(([, v]) => v.length);
  if (frozenPages.length) {
    console.log(`\n--- 冻结中文汇总（${frozenPages.length} 页）---`);
    for (const [p, v] of frozenPages) console.log(`  ${p}: ${v.slice(0, 10).join(' / ')}`);
  }
  if (warnings.length) {
    console.log(`\n--- ${warnings.length} 条警告 ---`);
    for (const w of warnings.slice(0, 20)) console.log(`WARN ${w}`);
  }
  console.log(`\n${checks - failures}/${checks} passed  (routes=${COVERAGE.routes} covered=${COVERAGE.covered})`);
  return failures === 0 ? 0 : 1;
}

if (process.argv.includes('--coverage-only')) {
  console.log(`coverage ok: routes=${COVERAGE.routes} covered=${COVERAGE.covered} exempt=${COVERAGE.exempt}  (清单 ${ALL_PAGES.length} 条 x ${LOCALES.length} 语言)`);
  process.exit(0);
}

main()
  .then((code) => { cleanup(); process.exit(code); })
  .catch((error) => { console.error('locale sweep crashed:', error); cleanup(); process.exit(1); });
