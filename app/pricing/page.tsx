'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  Globe,
  Headphones,
  Shield,
  Star,
  Zap,
} from 'lucide-react';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import { useLanguage } from '@/context/LanguageContext';
import type { Locale } from '@/locales/dictionary';
import { localizeCurrencyWord, walletSymbol } from '@/lib/currency';
import { externalLinkProps, safeHref } from '@/lib/safe-link';
import { usePublicAccount } from '@/lib/use-public-account';
import {
  fallbackPlans,
  formatPlanPrice,
  formatPlanTraffic,
  getDurationLabel,
  normalizePlans,
  parsePlanFeatures,
  type PublicPlan,
} from '@/lib/plan-utils';

type PricingCopy = {
  eyebrow: string;
  title: string;
  intro: string | ((count: number) => string);
  loading: string;
  planCount: string;
  recommended: string;
  choose: string;
  per: string;
  validity: string;
  episodes: string;
  movies: string;
  episodesUnit: string;
  noLimit: string;
  included: string;
  yearlyPrefix: string;
  yearlySuffix: string;
  shared: string;
  perMonth: string;
  lineCn: string;
  lineGlobal: string;
  subAccounts: string;
  cnWarning: string;
  teamEyebrow: string;
  teamTitle: string;
  teamDescription: string;
  teamPoints: string[];
  contactTitle: string;
  contactDescription: string;
  email: string;
  telegram: string;
  faqTitle: string;
  faqs: Array<{ question: string; answer: string }>;
  note: string;
};

const pricingCopy: Record<Locale, PricingCopy> = {
  zh: {
    eyebrow: 'Pricing',
    title: '选择适合你的方案',
    intro: (count) => `${count} 款套餐功能完全一致，按需选择流量与线路`,
    loading: '正在读取套餐配置',
    planCount: '个可购买方案',
    recommended: '推荐',
    choose: '选择方案',
    per: '月',
    validity: '有效期',
    episodes: '可播约',
    movies: '部电影',
    noLimit: '不限量',
    included: '套餐包含',
    episodesUnit: '集剧集，或',
    yearlyPrefix: '年付',
    yearlySuffix: '/ 年',
    shared: '流量池',
    perMonth: '月',
    lineCn: '国内优化 + 国际线路',
    lineGlobal: '国际线路',
    subAccounts: '下级账号',
    cnWarning: '福建和江苏,部分地市可能无法访问，谨慎购买',
    teamEyebrow: 'Agent Partnership',
    teamTitle: '定制代理商合作方案',
    teamDescription: '标准套餐无法覆盖代理商业务时，可按下级账号规模、流量池与网络线路定制合作方案。',
    teamPoints: ['下级账号创建与管理', '独立代理商流量池', '业务数据与权限隔离'],
    contactTitle: '有合作需求？',
    contactDescription: '联系官方渠道，沟通需求后我们为你定制专属方案并报价。',
    email: '发送邮件',
    telegram: 'Telegram 联系',
    faqTitle: '常见问题',
    faqs: [
      { question: '为什么要限制观影流量？', answer: '4K 剧集和电影会消耗较多服务器带宽。合理的月度流量上限可以避免少数用户过度占用资源，保障整体播放体验。正常观影通常不会触及上限，流量用完后也可以在用户后台购买补充包。' },
      { question: '支持哪些支付方式？', answer: '目前支持支付宝、微信支付，以及 USDT、USDC。' },
      { question: '什么是中国大陆直连访问优化？', answer: 'China 优化版使用面向中国大陆网络环境优化的线路，无需额外代理工具，连接更稳定、延迟更低。' },
      { question: '订阅后如何观看内容？', answer: '订阅激活后，登录账号即可在用户后台、流媒体页面或客户端中访问全部内容。' },
      { question: '到期后内容会消失吗？', answer: '订阅到期后账号无法播放视频，历史播放记录和片单会保留，重新订阅后即可恢复访问权限。' },
    ],
    // `{unit}` 由 `localizeCurrencyWord()` 按后台「货币单位」填入。只有简体中文这条
    // 脚注声明了币种，其余四种语言早先已改写成「以后台已上架的订阅设定为准」，
    // 不含币种断言，所以占位符只出现在这一条里（找不到就是无操作）。
    note: '以上价格以{unit}计。所有套餐功能一致，仅流量与线路不同。',
  },
  'zh-TW': {
    eyebrow: 'Pricing',
    title: '選擇適合你的方案',
    intro: '按需選擇流量與線路，所有方案都提供完整的影音體驗。',
    loading: '正在讀取方案設定',
    planCount: '個可購買方案',
    recommended: '推薦',
    choose: '選擇方案',
    per: '月',
    validity: '有效期',
    episodes: '可播放約',
    movies: '部電影',
    noLimit: '不限量',
    included: '方案包含',
    episodesUnit: '集影集，或',
    yearlyPrefix: '年付',
    yearlySuffix: '/ 年',
    shared: '流量池',
    perMonth: '月',
    lineCn: '國內優化 + 國際線路',
    lineGlobal: '國際線路',
    subAccounts: '下級帳號',
    cnWarning: '福建和江蘇，部分地市可能無法存取，謹慎購買',
    teamEyebrow: 'Agent Partnership',
    teamTitle: '定制代理商合作方案',
    teamDescription: '標準方案無法覆蓋代理商業務時，可按下級帳戶規模、流量池與網路線路訂製合作方案。',
    teamPoints: ['下級帳戶建立與管理', '獨立代理商流量池', '業務資料與權限隔離'],
    contactTitle: '有合作需求？',
    contactDescription: '聯繫官方渠道，溝通需求後我們為你定制專屬方案並報價。',
    email: '發送郵件',
    telegram: 'Telegram 聯繫',
    faqTitle: '常見問題',
    faqs: [
      { question: '為什麼要限制觀影流量？', answer: '4K 影集和電影會消耗較多伺服器頻寬。合理的月度流量上限可以保障整體播放體驗。' },
      { question: '支援哪些付款方式？', answer: '可用付款方式由後台設定決定，登入後即可查看目前帳戶可用的付款渠道。' },
      { question: '訂閱後如何觀看內容？', answer: '訂閱啟用後，登入帳戶即可在會員中心、串流頁面或相容客戶端中存取內容。' },
      { question: '到期後內容會消失嗎？', answer: '訂閱到期後將無法播放，歷史記錄與片單會保留，重新訂閱即可恢復權限。' },
    ],
    note: '以上價格與權益以後台已上架的訂閱設定為準。',
  },
  en: {
    eyebrow: 'Pricing',
    title: 'Choose your way to watch',
    intro: 'Pick the traffic and route that fit you. Every plan keeps the full viewing experience intact.',
    loading: 'Loading plan configuration',
    planCount: 'plans available',
    recommended: 'Recommended',
    choose: 'Choose plan',
    per: 'mo',
    validity: 'Validity',
    episodes: 'Approx.',
    movies: 'movies',
    noLimit: 'Unlimited',
    included: 'What is included',
    episodesUnit: 'episodes or',
    yearlyPrefix: 'Yearly',
    yearlySuffix: '/ year',
    shared: 'traffic pool',
    perMonth: 'mo',
    lineCn: 'China optimized + global lines',
    lineGlobal: 'Global lines',
    subAccounts: 'downstream accounts',
    cnWarning: 'Some cities in Fujian and Jiangsu may be unreachable. Purchase with caution.',
    teamEyebrow: 'Agent Partnership',
    teamTitle: 'Custom agent partnership plans',
    teamDescription: 'Shape a partner plan around downstream accounts, traffic pools and network routes when a standard plan is not enough.',
    teamPoints: ['Create and manage downstream accounts', 'Dedicated agent traffic pool', 'Isolated data and permissions'],
    contactTitle: 'Interested in collaborating?',
    contactDescription: 'Contact us and we will design a dedicated plan and quote for your needs.',
    email: 'Send email',
    telegram: 'Contact on Telegram',
    faqTitle: 'Frequently asked questions',
    faqs: [
      { question: 'Why is viewing traffic limited?', answer: '4K shows and films use more server bandwidth. A sensible monthly limit protects playback quality for everyone, and top-up packages remain available in the user center.' },
      { question: 'Which payment methods are supported?', answer: 'Available payment methods are controlled by the admin configuration and shown when you sign in to recharge or subscribe.' },
      { question: 'How do routes work?', answer: 'Routes are tuned for different network environments. Use the speed test page in your user center to find the best available entry point.' },
      { question: 'How do I watch after subscribing?', answer: 'Once active, sign in to access the media pages or connect a compatible client using the details provided in your user center.' },
      { question: 'Does my history disappear after expiry?', answer: 'Playback history and lists remain on your account. Renewing restores access to the media service.' },
    ],
    note: 'Prices and benefits follow the active plans configured by the administrator.',
  },
  ko: {
    eyebrow: 'Pricing',
    title: '나에게 맞는 요금제 선택',
    intro: '필요한 트래픽과 경로를 선택하세요. 모든 요금제에서 완성된 시청 경험을 제공합니다.',
    loading: '요금제 설정을 불러오는 중',
    planCount: '개 요금제 이용 가능',
    recommended: '추천',
    choose: '요금제 선택',
    per: '월',
    validity: '유효 기간',
    episodes: '약',
    movies: '편 영화',
    noLimit: '무제한',
    included: '포함 사항',
    episodesUnit: '개 에피소드 또는',
    yearlyPrefix: '연간',
    yearlySuffix: '/ 년',
    shared: '트래픽 풀',
    perMonth: '월',
    lineCn: '중국 최적화 + 국제 회선',
    lineGlobal: '국제 회선',
    subAccounts: '하위 계정',
    cnWarning: '푸젠성과 장쑤성 일부 지역은 접속이 어려울 수 있으니 신중히 구매하세요.',
    teamEyebrow: 'Agent Partnership',
    teamTitle: '에이전트 협력 맞춤 플랜',
    teamDescription: '하위 계정 수, 트래픽 풀, 네트워크 경로에 맞춰 에이전트 협력 플랜을 구성할 수 있습니다.',
    teamPoints: ['하위 계정 생성 및 관리', '에이전트 트래픽 풀', '업무 데이터와 권한 격리'],
    contactTitle: '협력 문의가 있으신가요?',
    contactDescription: '공식 채널로 문의하시면 요구에 맞는 전용 플랜과 견적을 안내해 드립니다.',
    email: '이메일 보내기',
    telegram: 'Telegram 문의',
    faqTitle: '자주 묻는 질문',
    faqs: [
      { question: '시청 트래픽을 제한하는 이유는 무엇인가요?', answer: '4K 콘텐츠는 더 많은 대역폭을 사용합니다. 월간 한도를 통해 모든 사용자의 재생 품질을 안정적으로 유지합니다.' },
      { question: '어떤 결제 수단을 지원하나요?', answer: '관리자 설정에 따라 사용 가능한 결제 수단이 달라지며 로그인 후 확인할 수 있습니다.' },
      { question: '구독 후 어떻게 시청하나요?', answer: '구독이 활성화되면 사용자 센터의 미디어 페이지 또는 호환 클라이언트에서 콘텐츠를 이용할 수 있습니다.' },
      { question: '만료되면 기록이 사라지나요?', answer: '시청 기록과 목록은 유지됩니다. 다시 구독하면 이용 권한이 복원됩니다.' },
    ],
    note: '가격과 혜택은 관리자가 활성화한 요금제 설정을 따릅니다.',
  },
  ja: {
    eyebrow: 'Pricing',
    title: 'あなたに合うプランを選ぶ',
    intro: '必要な通信量とルートを選択。どのプランでも充実した視聴体験を楽しめます。',
    loading: 'プラン設定を読み込み中',
    planCount: '件のプランを購入可能',
    recommended: 'おすすめ',
    choose: 'プランを選ぶ',
    per: '月',
    validity: '有効期間',
    episodes: '約',
    movies: '本の映画',
    noLimit: '無制限',
    included: '含まれる内容',
    episodesUnit: '話または',
    yearlyPrefix: '年払い',
    yearlySuffix: '/ 年',
    shared: 'トラフィックプール',
    perMonth: '月',
    lineCn: '中国最適化 + 国際回線',
    lineGlobal: '国際回線',
    subAccounts: '下位アカウント',
    cnWarning: '福建省・江蘇省の一部地域では接続できない場合があります。ご注意ください。',
    teamEyebrow: 'Agent Partnership',
    teamTitle: '代理店向けカスタム連携プラン',
    teamDescription: '下位アカウント数、通信量プール、ネットワークルートに合わせて代理店プランを設計できます。',
    teamPoints: ['下位アカウントの管理', '代理店通信量プール', '業務データと権限の分離'],
    contactTitle: '連携のご相談はこちら',
    contactDescription: '公式チャネルまでご連絡ください。ご要望に合わせた専用プランとお見積もりをご用意願います。',
    email: 'メールを送る',
    telegram: 'Telegram で連絡',
    faqTitle: 'よくある質問',
    faqs: [
      { question: '視聴通信量に上限があるのはなぜですか？', answer: '4K作品は多くの帯域を使用します。月間上限により、すべてのユーザーの再生品質を安定させています。' },
      { question: 'どの支払い方法に対応していますか？', answer: '利用できる支払い方法は管理者設定によって異なり、ログイン後に確認できます。' },
      { question: '購読後はどのように視聴しますか？', answer: '購読が有効になると、ユーザーセンターのメディアページや対応クライアントから視聴できます。' },
      { question: '期限が切れると履歴は消えますか？', answer: '視聴履歴とリストは保持されます。再購読するとアクセス権が復元されます。' },
    ],
    note: '価格と特典は管理者が有効にしたプラン設定に基づきます。',
  },
};

/**
 * Upstream maps one icon per plan tier: Zap (Global), Globe (China optimized),
 * Shield (Global agent), Star (China agent). Derive it from the plan flags so
 * admin-managed plans keep the right glyph without hardcoding ids.
 */
function planIcon(plan: PublicPlan) {
  const cn = Boolean(plan.cnOptimized);
  const family = Boolean(plan.isFamily);
  if (family) return cn ? Star : Shield;
  return cn ? Globe : Zap;
}

function defaultFeatures(locale: Locale) {
  switch (locale) {
    case 'en':
      return ['Ad-free access on every platform', '4K / HDR / Dolby quality', 'Cloud playback sync', 'Multiple devices online', 'Telegram community support'];
    case 'ko':
      return ['모든 플랫폼 광고 없는 이용', '4K / HDR / Dolby 화질', '재생 기록 클라우드 동기화', '여러 기기 동시 접속', 'Telegram 커뮤니티 지원'];
    case 'ja':
      return ['全プラットフォーム広告なし', '4K / HDR / Dolby 品質', '再生履歴をクラウド同期', '複数デバイスで同時利用', 'Telegram コミュニティサポート'];
    case 'zh-TW':
      return ['全平台無廣告存取', '4K / HDR / Dolby 畫質', '播放記錄雲端同步', '多裝置同時在線', 'Telegram 社群支援'];
    default:
      return ['全平台无广告访问', '4K / HDR / Dolby 画质', '播放记录云端同步', '多设备同时在线', 'Telegram 社区支持'];
  }
}

/**
 * Localized names, blurbs and feature lists for the four canonical plan tiers.
 * Keyed by the fallback plan id (-1..-4) and matched against API plans by name,
 * so admin-managed plans still get translated copy.
 */
const fallbackPlanCopy: Record<Locale, Record<number, { name: string; summary: string; features: string[] }>> = {
  zh: {
    '-1': { name: 'Global 国际版', summary: '轻量入门，随时灵活订阅', features: ['全平台无广告访问', '4K / HDR / Dolby 画质', '播放记录云端同步', '多设备同时在线', 'Telegram 社区支持'] },
    '-2': { name: 'China 优化版', summary: '国内优化 + 国际双线路，大陆直连更稳定', features: ['全平台无广告访问', '4K / HDR / Dolby 画质', '播放记录云端同步', '多设备同时在线', 'Telegram 社区支持'] },
    '-3': { name: 'Global 代理商版', summary: '代理商流量池，可开 2 个下级账号，共 3 个车位', features: ['可开 2 个下级账号，共 3 个车位', '全平台无广告访问', '4K / HDR / Dolby 画质', '播放记录云端同步', '多设备同时在线', 'Telegram 社区支持'] },
    '-4': { name: 'China 代理商版', summary: '国内优化 + 国际双线路，代理商流量池可开 2 个下级账号', features: ['可开 2 个下级账号，共 3 个车位', '全平台无广告访问', '4K / HDR / Dolby 画质', '播放记录云端同步', '多设备同时在线', 'Telegram 社区支持'] },
  },
  'zh-TW': {
    '-1': { name: 'Global 國際版', summary: '輕量入門，隨時靈活訂閱', features: ['全平台無廣告存取', '4K / HDR / Dolby 畫質', '播放記錄雲端同步', '多裝置同時在線', 'Telegram 社群支援'] },
    '-2': { name: 'China 優化版', summary: '國內優化 + 國際雙線路，大陸直連更穩定', features: ['全平台無廣告存取', '4K / HDR / Dolby 畫質', '播放記錄雲端同步', '多裝置同時在線', 'Telegram 社群支援'] },
    '-3': { name: 'Global 代理商版', summary: '代理商流量池，可開 2 個下級帳號，共 3 個車位', features: ['可開 2 個下級帳號，共 3 個車位', '全平台無廣告存取', '4K / HDR / Dolby 畫質', '播放記錄雲端同步', '多裝置同時在線', 'Telegram 社群支援'] },
    '-4': { name: 'China 代理商版', summary: '國內優化 + 國際雙線路，代理商流量池可開 2 個下級帳號', features: ['可開 2 個下級帳號，共 3 個車位', '全平台無廣告存取', '4K / HDR / Dolby 畫質', '播放記錄雲端同步', '多裝置同時在線', 'Telegram 社群支援'] },
  },
  en: {
    '-1': { name: 'Global', summary: 'Lightweight entry, subscribe flexibly anytime', features: ['Ad-free access on every platform', '4K / HDR / Dolby quality', 'Cloud playback sync', 'Multiple devices online', 'Telegram community support'] },
    '-2': { name: 'China Optimized', summary: 'China-optimized plus global lines for steadier direct access', features: ['Ad-free access on every platform', '4K / HDR / Dolby quality', 'Cloud playback sync', 'Multiple devices online', 'Telegram community support'] },
    '-3': { name: 'Global Agent', summary: 'A dedicated traffic pool with 2 downstream accounts and 3 seats in total', features: ['Up to 2 downstream accounts, 3 seats in total', 'Ad-free access on every platform', '4K / HDR / Dolby quality', 'Cloud playback sync', 'Multiple devices online', 'Telegram community support'] },
    '-4': { name: 'China Agent', summary: 'China-optimized plus global lines with 2 downstream accounts', features: ['Up to 2 downstream accounts, 3 seats in total', 'Ad-free access on every platform', '4K / HDR / Dolby quality', 'Cloud playback sync', 'Multiple devices online', 'Telegram community support'] },
  },
  ko: {
    '-1': { name: 'Global 국제', summary: '가볍게 시작, 언제든 유연하게 구독', features: ['모든 플랫폼 광고 없는 이용', '4K / HDR / Dolby 화질', '재생 기록 클라우드 동기화', '여러 기기 동시 접속', 'Telegram 커뮤니티 지원'] },
    '-2': { name: 'China 최적화', summary: '중국 최적화 + 국제 회선, 본토 직접 연결이 더 안정적', features: ['모든 플랫폼 광고 없는 이용', '4K / HDR / Dolby 화질', '재생 기록 클라우드 동기화', '여러 기기 동시 접속', 'Telegram 커뮤니티 지원'] },
    '-3': { name: 'Global 에이전트', summary: '에이전트 트래픽 풀, 하위 계정 2개 개설 가능(총 3자리)', features: ['하위 계정 2개 개설 가능, 총 3자리', '모든 플랫폼 광고 없는 이용', '4K / HDR / Dolby 화질', '재생 기록 클라우드 동기화', '여러 기기 동시 접속', 'Telegram 커뮤니티 지원'] },
    '-4': { name: 'China 에이전트', summary: '중국 최적화 + 국제 회선, 하위 계정 2개를 운영하는 에이전트 풀', features: ['하위 계정 2개 개설 가능, 총 3자리', '모든 플랫폼 광고 없는 이용', '4K / HDR / Dolby 화질', '재생 기록 클라우드 동기화', '여러 기기 동시 접속', 'Telegram 커뮤니티 지원'] },
  },
  ja: {
    '-1': { name: 'Global 国際版', summary: '軽量エントリー、いつでも柔軟に購読', features: ['全プラットフォーム広告なし', '4K / HDR / Dolby 品質', '再生履歴をクラウド同期', '複数デバイスで同時利用', 'Telegram コミュニティサポート'] },
    '-2': { name: 'China 最適化版', summary: '中国最適化 + 国際回線、本土直結がより安定', features: ['全プラットフォーム広告なし', '4K / HDR / Dolby 品質', '再生履歴をクラウド同期', '複数デバイスで同時利用', 'Telegram コミュニティサポート'] },
    '-3': { name: 'Global ファミリー版', summary: 'ファミリー共有、メンバーアカウント2つ（計3席）', features: ['メンバーアカウント2つ、計3席', '全プラットフォーム広告なし', '4K / HDR / Dolby 品質', '再生履歴をクラウド同期', '複数デバイスで同時利用', 'Telegram コミュニティサポート'] },
    '-4': { name: 'China ファミリー版', summary: '中国最適化 + 国際回線、サブアカウント2つを共有', features: ['メンバーアカウント2つ、計3席', '全プラットフォーム広告なし', '4K / HDR / Dolby 品質', '再生履歴をクラウド同期', '複数デバイスで同時利用', 'Telegram コミュニティサポート'] },
  },
};

function usageEstimate(traffic: number) {
  if (!traffic || traffic <= 0) return { episodes: '∞', movies: '∞' };
  return { episodes: Math.max(1, Math.round(traffic / 4)), movies: Math.max(1, Math.round(traffic / 18)) };
}

export default function PricingPage() {
  const { locale } = useLanguage();
  const account = usePublicAccount();
  const copy = pricingCopy[locale];
  const [plans, setPlans] = useState<PublicPlan[]>(fallbackPlans);
  const [config, setConfig] = useState<Record<string, string>>({});

  useEffect(() => {
    let alive = true;
    Promise.all([
      fetch('/api/public/plans', { cache: 'no-store' }).then((response) => response.json()).catch(() => []),
      fetch('/api/public/config', { cache: 'no-store' }).then((response) => response.json()).catch(() => ({})),
    ])
      .then(([planData, configData]) => {
        if (!alive) return;
        setPlans(normalizePlans(planData));
        setConfig(configData || {});
      });
    return () => {
      alive = false;
    };
  }, []);

  const sortedPlans = useMemo(
    // Upstream keeps the canonical tier order (Global, China, Global family,
    // China family) and marks the recommended one with a badge instead of
    // promoting it to the front, so sort by sortOrder ascending only.
    () => [...plans].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)),
    [plans]
  );
  // 套餐价和钱包余额统一走人民币默认口径；运营者仍可在后台改展示符号。
  const currency = walletSymbol(config);
  const email = config.site_contact_email || config.contact_email || 'support@shiyu.media';
  const telegram = config.social_telegram_enabled === 'true'
    ? safeHref(config.tg_support_url || config.social_telegram || config.tg_group_url || config.tg_channel_url)
    : null;
  // Upstream sends both guests and signed-in users through the subscription
  // entry point. The login page preserves the destination for guests, while
  // an authenticated account goes straight to the plan picker.
  const planHref = account.loggedIn ? '/user/subscription/plans' : '/login?redirect=/user/subscription/plans';
  const intro = typeof copy.intro === 'function' ? copy.intro(sortedPlans.length) : copy.intro;

  return (
    <div className="pricing-page">
      <Header />
      <main>
        <section className="pricing-intro">
          <p className="pricing-eyebrow">{copy.eyebrow}</p>
          <h1>{copy.title}</h1>
          <p>{intro}</p>
        </section>

        <section className="pricing-plans" aria-label={copy.title}>
          <div className="grid gap-4 sm:grid-cols-2 sm:gap-5 xl:grid-cols-4">
            {sortedPlans.map((plan) => {
              const Icon = planIcon(plan);
              const usage = usageEstimate(plan.traffic);
              const canonicalFallback = fallbackPlans.find((fallbackPlan) => fallbackPlan.name === plan.name);
              const fallback = canonicalFallback ? fallbackPlanCopy[locale][canonicalFallback.id] : undefined;
              const features = fallback?.features || parsePlanFeatures(plan.features);
              const recommended = Boolean(plan.isPopular);
              const family = Boolean(plan.isFamily);
              const cnOptimized = Boolean(plan.cnOptimized);
              const trafficLabel = plan.traffic > 0 ? formatPlanTraffic(plan.traffic) : copy.noLimit;
              const yearly = Number(plan.yearlyPrice);
              const hasYearly = Number.isFinite(yearly) && yearly > 0;
              return (
                <article
                  key={plan.id}
                  className={`relative flex flex-col overflow-hidden rounded-3xl border p-6 backdrop-blur-sm transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-1 sm:p-7 ${recommended ? 'border-primary/40 bg-primary/[0.045] shadow-lg shadow-primary/10' : 'border-white/10 bg-white/[0.025] hover:border-primary/25'}`}
                >
                  {recommended && (
                    <div className="absolute right-5 top-5 rounded-full bg-primary px-3 py-0.5 text-[0.7rem] font-semibold text-primary-foreground">{copy.recommended}</div>
                  )}
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-primary/20 bg-primary/12 text-primary">
                    <Icon className="h-4.5 w-4.5" aria-hidden="true" />
                  </div>
                  <p className="mt-4 text-[0.7rem] font-medium uppercase tracking-[0.28em] text-white/60">{fallback?.name || plan.name}</p>
                  <div className="mt-2 flex items-end gap-1">
                    <span className="text-[2.6rem] font-semibold leading-none tracking-[-0.04em] text-white">{currency}{formatPlanPrice(plan.price)}</span>
                    <span className="mb-1 text-sm text-white/55">/ {copy.per}</span>
                  </div>
                  <p className="mt-1.5 text-[0.72rem] text-white/55">
                    {hasYearly
                      ? `${copy.yearlyPrefix} ${currency}${formatPlanPrice(yearly)} ${copy.yearlySuffix}`
                      : `${copy.validity}: ${getDurationLabel(plan.duration, locale)}`}
                  </p>
                  <p className="mt-3 min-h-10 text-[0.78rem] leading-5 text-white/65">{plan.summary || fallback?.summary || ''}</p>
                  <div className="mt-4 flex flex-wrap gap-1.5">
                    <span className="inline-flex items-center gap-1 rounded-lg border border-primary/25 bg-primary/8 px-2.5 py-1 text-[0.7rem] font-medium text-primary">
                      {`${trafficLabel}${family ? ` ${copy.shared}` : ''} / ${copy.perMonth}`}
                    </span>
                    {cnOptimized ? (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-primary/25 bg-primary/8 px-2.5 py-1 text-[0.7rem] font-medium text-primary">{copy.lineCn}</span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[0.7rem] font-medium text-white/60">{copy.lineGlobal}</span>
                    )}
                    {family && (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-1 text-[0.7rem] font-medium text-white/65">+{plan.memberQuota ?? 0} {copy.subAccounts}</span>
                    )}
                  </div>
                  {cnOptimized && (
                    <p className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-2.5 py-1.5 text-[0.68rem] leading-5 text-white/72">
                      <span>{copy.cnWarning}</span>
                    </p>
                  )}
                  <p className="mt-2.5 text-[0.7rem] text-white/55">{copy.episodes} {usage.episodes} {copy.episodesUnit} {usage.movies} {copy.movies}</p>
                  <div className="my-5 h-px bg-gradient-to-r from-primary/35 via-primary/15 to-transparent" />
                  <ul className="flex-1 space-y-2.5">
                    {(features.length ? features : defaultFeatures(locale)).map((feature) => (
                      <li key={feature} className="flex items-start gap-2.5">
                        <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                        <span className="text-[0.85rem] leading-[1.6] text-white/72">{feature}</span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-6">
                    <Link
                      href={planHref}
                      className={recommended
                        // Mirrors upstream's <Button variant="default" size="default"> after
                        // tailwind-merge resolves the per-use overrides: h-9 px-4 py-2,
                        // font-medium, gap-2, transition-all, focus-visible ring.
                        ? 'inline-flex h-9 w-full shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow-lg shadow-primary/20 outline-none transition-all hover:bg-primary/90 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.98]'
                        // Upstream's outline variant keeps its `dark:` classes through
                        // tailwind-merge, so in dark mode the button actually renders
                        // border-input + bg-input/30 (not white/15 + white/6).
                        : 'inline-flex h-9 w-full shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full border border-white/15 bg-white/[0.06] px-4 py-2 text-sm font-medium text-white shadow-none outline-none transition-all hover:border-primary/30 hover:bg-primary/10 hover:text-white focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 active:scale-[0.98] dark:border-input dark:bg-input/30 dark:hover:bg-input/50'}
                    >
                      {copy.choose}
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
          <p className="mt-5 text-center text-[0.72rem] text-white/55">{localizeCurrencyWord(copy.note, config)}</p>
        </section>

        <section className="pricing-team-section">
          <div className="pricing-team-card">
            <div className="pricing-team-main">
              <p className="pricing-eyebrow">{copy.teamEyebrow}</p>
              <h2>{copy.teamTitle}</h2>
              <p>{copy.teamDescription}</p>
              <div className="pricing-team-points">{copy.teamPoints.map((point) => <span key={point}><Check aria-hidden="true" />{point}</span>)}</div>
            </div>
            <div className="pricing-contact-block">
              <Headphones aria-hidden="true" />
              <h3>{copy.contactTitle}</h3>
              <p>{copy.contactDescription}</p>
              <div className="pricing-contact-actions">
                <a href={`mailto:${email}`}>{copy.email}<ArrowRight aria-hidden="true" /></a>
                {telegram && (
                  <a href={telegram} {...externalLinkProps(telegram)}>{copy.telegram}<ArrowRight aria-hidden="true" /></a>
                )}
              </div>
            </div>
          </div>
        </section>

        <section className="pricing-faq-section">
          <h2>{copy.faqTitle}</h2>
          <div className="pricing-faq-list">
            {copy.faqs.map((faq) => (
              <article className="pricing-faq-item" key={faq.question}>
                <h3>{faq.question}</h3>
                <p>{faq.answer}</p>
              </article>
            ))}
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
