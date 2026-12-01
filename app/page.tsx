'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type RefObject } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  ArrowDown,
  ArrowRight,
  Ban,
  Film,
  Monitor,
  Sparkles,
} from 'lucide-react';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import SmoothScroll from '@/components/SmoothScroll';
import { useLanguage } from '@/context/LanguageContext';
import { updatePointerGlowPosition } from '@/lib/pointer-glow';
import { scrollToSection } from '@/lib/smooth-scroll';
import type { Locale } from '@/locales/dictionary';
import { usePublicAccount } from '@/lib/use-public-account';

type HomeCopy = {
  eyebrow: string;
  title: string;
  titleAccent: string;
  description: string[];
  cta: string;
  register: string;
  stream: string;
  explore: string;
  qualities: Array<{ value: string; label: string }>;
  partnersLabel: string;
  partnersTitle: string;
  partnersDescription: string;
  cinemaLabel: string;
  pictureTitle: string;
  pictureDescription: string;
  soundLabel: string;
  soundTitle: string;
  soundDescription: string;
  essentialsLabel: string;
  essentialsTitle: string;
  essentialsDescription: string;
  syncLabel: string;
  syncTitle: string;
  syncDescription: string;
  synced: string;
  devices: string[];
  interruptionLabel: string;
  interruptionTitle: string;
  interruptionDescription: string;
  content: string;
  adMarkers: string;
  libraryLabel: string;
  libraryTitle: string;
  libraryDescription: string;
  resources: string;
  storage: string;
  updateRate: string;
  updating: string;
};

const homeCopy: Record<Locale, HomeCopy> = {
  zh: {
    eyebrow: 'SHIYU MEDIA SERVICE',
    title: '为热爱观影的人',
    titleAccent: '打造私人影音世界',
    description: [
      '汇聚全球优质影视资源，支持超高清画质与沉浸式音效。',
      '在你常用的每一块屏幕上，享受身临其境的观影体验。',
      '无广告打扰，畅享流畅的观看体验，尽情沉浸在精彩内容中。',
      '丰富多样的影视类别，让你随时发现新鲜好片，不再错过精彩瞬间。',
      '随时随地观看，无论是在家还是外出，轻松享受优质娱乐时光。',
    ],
    cta: '进入后台',
    register: '免费注册',
    stream: '前往流媒体',
    explore: '向下探索更多精彩',
    qualities: [
      { value: '4K', label: '超高清' },
      { value: 'HDR10+', label: '高动态范围' },
      { value: 'Dolby Vision', label: '杜比视界' },
      { value: '无广告干扰', label: '沉浸体验' },
    ],
    partnersLabel: 'Streaming Partners',
    partnersTitle: '一站接入，主流影音平台全部覆盖',
    partnersDescription: '内外兼修，覆盖全球主流流媒体与国内头部视频平台，无需多端切换。',
    cinemaLabel: 'Cinema Experience',
    pictureTitle: '极致的影院级画质',
    pictureDescription: '4K Ultra HD · HDR10+ · Dolby Vision 支持，还原导演的色彩意图。',
    soundLabel: 'Audio Experience',
    soundTitle: '环绕立体的声场',
    soundDescription: 'Dolby Atmos · Hi-Res Audio · 空间音频 · DTS:X 全兼容，每一次回响都在你身边流动。',
    essentialsLabel: 'Service Essentials',
    essentialsTitle: '一份订阅，处处随行',
    essentialsDescription: '进度、片单与品质，在每一块屏幕之间无缝流动；零广告插入，让你只与故事相处。',
    syncLabel: 'Multi-Device Sync',
    syncTitle: '一个账户，跨越每一块屏幕',
    syncDescription: '电视、电脑、平板、手机 —— 播放进度与片单实时同步，离开沙发也不丢失剧情。',
    synced: '已同步 · 01:24:18 / 02:18:52',
    devices: ['电视', '电脑', '平板', '手机'],
    interruptionLabel: 'Zero Interruption',
    interruptionTitle: '无广告打扰',
    interruptionDescription: '没有片头贴片，没有中插，没有跳过倒计时 —— 一进入就是正片。',
    content: '100% 主内容',
    adMarkers: '前贴 · 中插 · 后贴',
    libraryLabel: 'PB-Scale Library',
    libraryTitle: 'PB+ 资源库，每周持续生长',
    libraryDescription: '本地 2PB 规模硬盘集群存储，配合自研架构与高速固态缓存池，零延迟起播。',
    resources: '20,000',
    storage: '存储容量',
    updateRate: '每周',
    updating: '持续更新',
  },
  'zh-TW': {
    eyebrow: 'SHIYU MEDIA SERVICE',
    title: '為熱愛觀影的人',
    titleAccent: '打造私人影音世界',
    description: [
      '匯聚全球優質影視資源，支援超高清畫質與沉浸式音效。',
      '在你常用的每一塊螢幕上，享受身臨其境的觀影體驗。',
      '無廣告打擾，暢享流暢的觀看體驗，盡情沉浸在精彩內容中。',
      '豐富多樣的影視類別，讓你隨時發現新鮮好片，不再錯過精彩瞬間。',
      '隨時隨地觀看，無論是在家還是外出，輕鬆享受優質娛樂時光。',
    ],
    cta: '進入後台',
    register: '免費註冊',
    stream: '前往串流媒體',
    explore: '向下探索更多精彩',
    qualities: [
      { value: '4K', label: '超高清' },
      { value: 'HDR10+', label: '高動態範圍' },
      { value: 'Dolby Vision', label: '杜比視界' },
      { value: '無廣告干擾', label: '沉浸體驗' },
    ],
    partnersLabel: 'Streaming Partners',
    partnersTitle: '一站接入，主流影音平台任你選擇',
    partnersDescription: '內外兼修，覆蓋全球主流串流媒體與國內頭部影片平台，無需多端切換。',
    cinemaLabel: 'Cinema Experience',
    pictureTitle: '極致的影院級畫質',
    pictureDescription: '4K Ultra HD、HDR10+ 與 Dolby Vision 支援，還原創作者的色彩意圖。',
    soundLabel: 'Audio Experience',
    soundTitle: '環繞立體的聲場',
    soundDescription: 'Dolby Atmos、Hi-Res Audio、空間音訊與 DTS:X 全相容，每一次回響都在你身邊流動。',
    essentialsLabel: 'Service Essentials',
    essentialsTitle: '一份訂閱，處處隨行',
    essentialsDescription: '進度、片單與品質，在每一塊螢幕之間無縫流動；零廣告插入，讓你只與故事相處。',
    syncLabel: 'Multi-Device Sync',
    syncTitle: '一個帳戶，跨越每一塊螢幕',
    syncDescription: '電視、電腦、平板、手機，播放進度與片單即時同步，離開沙發也不遺失劇情。',
    synced: '已同步 · 01:24:18 / 02:18:52',
    devices: ['電視', '電腦', '平板', '手機'],
    interruptionLabel: 'Zero Interruption',
    interruptionTitle: '無廣告打擾',
    interruptionDescription: '沒有片頭貼片，沒有中插，沒有跳過倒數，一進入就是正片。',
    content: '100% 主內容',
    adMarkers: '前貼 · 中插 · 後貼',
    libraryLabel: 'PB-Scale Library',
    libraryTitle: 'PB+ 資源庫，每週持續成長',
    libraryDescription: '本地大規模儲存叢集配合高速快取池，持續更新，快速起播。',
    resources: '20,000',
    storage: '儲存容量',
    updateRate: '每週',
    updating: '持續更新',
  },
  en: {
    eyebrow: 'SHIYU MEDIA SERVICE',
    title: 'A private cinema',
    titleAccent: 'for people who love to watch',
    description: [
      'Discover outstanding films and series from around the world in Ultra HD with immersive sound.',
      'Enjoy an immersive viewing experience on every screen you use.',
      'Watch without ads and stay immersed in every story from beginning to end.',
      'Explore a rich variety of genres and discover something new whenever you want.',
      'Watch at home or on the go, and enjoy premium entertainment wherever you are.',
    ],
    cta: 'Enter Dashboard',
    register: 'Sign up free',
    stream: 'Start streaming',
    explore: 'Explore what comes next',
    qualities: [
      { value: '4K', label: 'Ultra HD' },
      { value: 'HDR10+', label: 'High dynamic range' },
      { value: 'Dolby Vision', label: 'Cinema colour' },
      { value: 'No ads', label: 'Pure viewing' },
    ],
    partnersLabel: 'Streaming Partners',
    partnersTitle: 'One place for the platforms you already love',
    partnersDescription: 'Global streaming services and leading local platforms, brought together without the constant app switching.',
    cinemaLabel: 'Cinema Experience',
    pictureTitle: 'Cinema-grade picture',
    pictureDescription: '4K Ultra HD, HDR10+ and Dolby Vision support preserve the colour and intent of every frame.',
    soundLabel: 'Audio Experience',
    soundTitle: 'A soundstage around you',
    soundDescription: 'Dolby Atmos, Hi-Res Audio, spatial audio and DTS:X support let every echo move through the room.',
    essentialsLabel: 'Service Essentials',
    essentialsTitle: 'One subscription, every screen',
    essentialsDescription: 'Progress, lists and quality move with you; zero ad interruptions keep the story in focus.',
    syncLabel: 'Multi-Device Sync',
    syncTitle: 'One account across every screen',
    syncDescription: 'TV, computer, tablet or phone. Your progress and lists stay in sync when you leave the sofa.',
    synced: 'SYNCED · 01:24:18 / 02:18:52',
    devices: ['TV', 'Computer', 'Tablet', 'Phone'],
    interruptionLabel: 'Zero Interruption',
    interruptionTitle: 'Nothing between you and the story',
    interruptionDescription: 'No pre-rolls, no mid-rolls and no countdowns. Press play and the feature begins.',
    content: '100% main content',
    adMarkers: 'Pre-roll · Mid-roll · Post-roll',
    libraryLabel: 'PB-Scale Library',
    libraryTitle: 'A library that keeps growing',
    libraryDescription: 'Large-scale local storage and a fast cache pool keep new releases moving from shelf to screen.',
    resources: '20,000',
    storage: 'Storage capacity',
    updateRate: 'Weekly',
    updating: 'Always updating',
  },
  ko: {
    eyebrow: 'SHIYU MEDIA SERVICE',
    title: '영화를 사랑하는 사람을 위한',
    titleAccent: '나만의 프라이빗 시네마',
    description: [
      '전 세계의 우수한 영화와 시리즈를 초고화질 화면과 몰입형 사운드로 만나보세요.',
      '자주 사용하는 모든 화면에서 몰입감 넘치는 시청 경험을 즐겨보세요.',
      '광고 방해 없이 끊김 없이 시청하며 이야기에 온전히 빠져보세요.',
      '다양한 영화와 시리즈를 둘러보고 언제든 새로운 작품을 발견해 보세요.',
      '집에서도 외출 중에도 언제 어디서나 편안하게 프리미엄 엔터테인먼트를 즐겨보세요.',
    ],
    cta: '대시보드로 이동',
    register: '무료 가입',
    stream: '스트리밍으로 이동',
    explore: '더 많은 기능 살펴보기',
    qualities: [
      { value: '4K', label: 'Ultra HD' },
      { value: 'HDR10+', label: '고명암비' },
      { value: 'Dolby Vision', label: '돌비 비전' },
      { value: '광고 없음', label: '몰입 경험' },
    ],
    partnersLabel: 'Streaming Partners',
    partnersTitle: '좋아하는 스트리밍을 한곳에서',
    partnersDescription: '글로벌 스트리밍과 주요 로컬 플랫폼을 앱을 오갈 필요 없이 만나보세요.',
    cinemaLabel: 'Cinema Experience',
    pictureTitle: '영화관급 화질',
    pictureDescription: '4K Ultra HD, HDR10+, Dolby Vision으로 장면의 색과 의도를 그대로 전합니다.',
    soundLabel: 'Audio Experience',
    soundTitle: '공간을 채우는 사운드',
    soundDescription: 'Dolby Atmos, Hi-Res Audio, 공간 음향, DTS:X를 지원합니다.',
    essentialsLabel: 'Service Essentials',
    essentialsTitle: '하나의 구독, 모든 화면',
    essentialsDescription: '시청 기록과 리스트가 모든 화면에서 이어지고 광고가 흐름을 끊지 않습니다.',
    syncLabel: 'Multi-Device Sync',
    syncTitle: '모든 화면을 잇는 하나의 계정',
    syncDescription: 'TV, 컴퓨터, 태블릿, 휴대폰 어디서든 재생 위치와 리스트가 동기화됩니다.',
    synced: '동기화됨 · 01:24:18 / 02:18:52',
    devices: ['TV', '컴퓨터', '태블릿', '휴대폰'],
    interruptionLabel: 'Zero Interruption',
    interruptionTitle: '이야기와 나 사이에 아무것도 없이',
    interruptionDescription: '프리롤도 중간 광고도 카운트다운도 없습니다. 재생하면 바로 시작됩니다.',
    content: '100% 본편',
    adMarkers: '시작 · 중간 · 종료 광고',
    libraryLabel: 'PB-Scale Library',
    libraryTitle: '매주 자라는 대형 라이브러리',
    libraryDescription: '대규모 로컬 스토리지와 빠른 캐시로 새로운 콘텐츠를 빠르게 재생합니다.',
    resources: '20,000',
    storage: '저장 용량',
    updateRate: '매주',
    updating: '지속 업데이트',
  },
  ja: {
    eyebrow: 'SHIYU MEDIA SERVICE',
    title: '映像を愛する人のための',
    titleAccent: 'プライベートシネマ',
    description: [
      '世界中の優れた映画やシリーズを、超高画質と没入感のあるサウンドでお楽しみください。',
      'いつものすべての画面で、没入感のある視聴体験を楽しめます。',
      '広告に邪魔されず、物語の世界にじっくり浸れます。',
      '豊富なジャンルから、いつでも新しい作品と出会えます。',
      '自宅でも外出先でも、いつでもどこでも上質なエンターテインメントをお楽しみください。',
    ],
    cta: '管理画面へ',
    register: '無料登録',
    stream: 'ストリーミングへ',
    explore: 'さらに詳しく見る',
    qualities: [
      { value: '4K', label: 'Ultra HD' },
      { value: 'HDR10+', label: '高ダイナミックレンジ' },
      { value: 'Dolby Vision', label: 'ドルビービジョン' },
      { value: '広告なし', label: '没入体験' },
    ],
    partnersLabel: 'Streaming Partners',
    partnersTitle: '好きな配信サービスをひとつの場所へ',
    partnersDescription: '世界の主要ストリーミングと国内の人気サービスを、アプリを行き来せず楽しめます。',
    cinemaLabel: 'Cinema Experience',
    pictureTitle: 'シネマ級の映像美',
    pictureDescription: '4K Ultra HD、HDR10+、Dolby Visionで一枚一枚の色と意図を再現します。',
    soundLabel: 'Audio Experience',
    soundTitle: '部屋を包むサウンド',
    soundDescription: 'Dolby Atmos、Hi-Res Audio、空間オーディオ、DTS:Xに対応しています。',
    essentialsLabel: 'Service Essentials',
    essentialsTitle: 'ひとつの契約、すべての画面',
    essentialsDescription: '視聴履歴とリストは画面をまたいで同期。広告に物語を邪魔させません。',
    syncLabel: 'Multi-Device Sync',
    syncTitle: 'すべての画面をつなぐアカウント',
    syncDescription: 'テレビ、パソコン、タブレット、スマートフォンで再生位置とリストが同期します。',
    synced: '同期済み · 01:24:18 / 02:18:52',
    devices: ['テレビ', 'パソコン', 'タブレット', 'スマートフォン'],
    interruptionLabel: 'Zero Interruption',
    interruptionTitle: '物語との間に何も置かない',
    interruptionDescription: '冒頭広告も途中広告もカウントダウンもありません。再生すれば本編が始まります。',
    content: '100% 本編',
    adMarkers: '冒頭 · 途中 · 終了広告',
    libraryLabel: 'PB-Scale Library',
    libraryTitle: '毎週成長するライブラリ',
    libraryDescription: '大規模なローカルストレージと高速キャッシュで、新しい作品もすぐに再生できます。',
    resources: '20,000',
    storage: 'ストレージ容量',
    updateRate: '毎週',
    updating: '継続更新',
  },
};

const platforms = [
  { name: 'Netflix', image: '/landing/netflix.svg' },
  { name: 'Disney+', image: '/landing/disneyplus.svg' },
  { name: 'HBO Max', image: '/landing/hbomax.svg' },
  { name: 'Prime Video', image: '/landing/primevideo.svg' },
  { name: 'Apple TV+', image: '/landing/appletv.svg' },
  { name: '爱奇艺', image: '/landing/iqiyi.svg' },
  { name: '腾讯视频', image: '/landing/tencent-video.svg' },
  { name: '优酷', image: '/landing/youku.svg' },
  { name: '哔哩哔哩', image: '/landing/bilibili.svg' },
];
const qualityIcons = [Monitor, Sparkles, Film, Ban];
const posterTileHues = [
  188, 214, 246, 276, 318,
  160, 198, 232, 302, 344,
  42, 72, 128, 178, 262,
  12, 94, 224, 286, 332,
];

type RevealState = 'idle' | 'pending' | 'visible';

function subscribeToReducedMotion(callback: () => void) {
  const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  mediaQuery.addEventListener('change', callback);
  return () => mediaQuery.removeEventListener('change', callback);
}

function getReducedMotionSnapshot() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function getReducedMotionServerSnapshot() {
  return false;
}

function usePrefersReducedMotion() {
  return useSyncExternalStore(
    subscribeToReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot
  );
}

function useViewportReveal<T extends Element>(
  targetRef: RefObject<T | null>,
  reducedMotion: boolean,
  rootMargin = '0px 0px -12% 0px'
) {
  const [state, setState] = useState<RevealState>('pending');

  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;

    if (reducedMotion) return;

    if (!('IntersectionObserver' in window)) {
      const timer = setTimeout(() => setState('visible'), 0);
      return () => clearTimeout(timer);
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setState('visible');
        observer.disconnect();
      },
      { rootMargin, threshold: 0.12 }
    );

    observer.observe(target);
    const revealIfVisible = () => {
      const rect = target.getBoundingClientRect();
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
      const visibleHeight = Math.max(0, Math.min(rect.bottom, viewportHeight) - Math.max(rect.top, 0));
      if (visibleHeight / Math.max(rect.height, 1) >= 0.12) {
        setState('visible');
        observer.disconnect();
      }
    };
    const frame = window.requestAnimationFrame(revealIfVisible);

    return () => {
      window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [reducedMotion, rootMargin, targetRef]);

  return reducedMotion ? 'visible' : state;
}

function useManagedVideoPlayback<T extends Element>(
  videoRef: RefObject<HTMLVideoElement | null>,
  targetRef: RefObject<T | null>,
  reducedMotion: boolean,
  threshold = 0.05
) {
  useEffect(() => {
    const video = videoRef.current;
    const target = targetRef.current;
    if (!video || !target) return;

    let isTargetVisible = false;
    let playRequest: Promise<void> | null = null;

    const syncPlayback = () => {
      const shouldPlay = !reducedMotion && isTargetVisible && document.visibilityState === 'visible';
      if (!shouldPlay) {
        video.pause();
        return;
      }

      if (!video.paused || playRequest) return;
      playRequest = video.play().catch(() => undefined).finally(() => {
        // A rejected autoplay promise must not immediately retry: some browsers
        // keep rejecting until the next visibility or intersection change.
        playRequest = null;
      });
    };

    const updateTargetVisibility = () => {
      const rect = target.getBoundingClientRect();
      const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
      const visibleHeight = Math.max(0, Math.min(rect.bottom, viewportHeight) - Math.max(rect.top, 0));
      const intersectionRatio = visibleHeight / Math.max(rect.height, 1);
      isTargetVisible = visibleHeight > 0 && intersectionRatio >= threshold;
    };

    let observer: IntersectionObserver | null = null;
    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver(
        ([entry]) => {
          isTargetVisible = Boolean(entry?.isIntersecting && entry.intersectionRatio >= threshold);
          syncPlayback();
        },
        { threshold: [0, threshold] }
      );
      observer.observe(target);
    } else {
      isTargetVisible = true;
    }

    updateTargetVisibility();
    syncPlayback();

    document.addEventListener('visibilitychange', syncPlayback);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', syncPlayback);
      video.pause();
    };
  }, [reducedMotion, targetRef, threshold, videoRef]);
}

function PlatformRail() {
  const railRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [copies, setCopies] = useState(1);
  const [isAnimationActive, setIsAnimationActive] = useState(false);

  useEffect(() => {
    const rail = railRef.current;
    const group = groupRef.current;
    if (!rail || !group) return;

    let frame = 0;
    const updateCopies = () => {
      frame = 0;
      const groupWidth = group.getBoundingClientRect().width;
      if (groupWidth <= 0) return;

      const nextCopies = Math.max(1, Math.ceil(rail.clientWidth / groupWidth) + 1);
      setCopies((current) => (current === nextCopies ? current : nextCopies));
    };
    const scheduleUpdate = () => {
      if (!frame) frame = window.requestAnimationFrame(updateCopies);
    };

    scheduleUpdate();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', scheduleUpdate);
      return () => {
        if (frame) window.cancelAnimationFrame(frame);
        window.removeEventListener('resize', scheduleUpdate);
      };
    }

    const observer = new ResizeObserver(scheduleUpdate);
    observer.observe(rail);
    observer.observe(group);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (reducedMotion) return;

    const rail = railRef.current;
    if (!rail) return;

    let isVisible = false;
    const updateActivity = () => {
      setIsAnimationActive(isVisible && document.visibilityState === 'visible');
    };
    const handleVisibilityChange = () => updateActivity();

    let observer: IntersectionObserver | null = null;
    if ('IntersectionObserver' in window) {
      observer = new IntersectionObserver(
        ([entry]) => {
          isVisible = Boolean(entry?.isIntersecting && entry.intersectionRatio >= 0.05);
          updateActivity();
        },
        { threshold: [0, 0.05] }
      );
      observer.observe(rail);
    } else {
      isVisible = true;
      updateActivity();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [reducedMotion]);

  useEffect(() => {
    if (reducedMotion) return;

    const rail = railRef.current;
    if (!rail) return;

    const tracks = Array.from(rail.querySelectorAll<HTMLElement>('.landing-platform-track'));
    if (tracks.length === 0) return;

    let isVisible = false;
    let frame = 0;
    let velocity = 0;
    let lastScrollY = window.scrollY;
    let lastTimestamp = performance.now();

    const applyVelocity = () => {
      // Keep scroll inertia subtle. A normal trackpad gesture should not make
      // the rail jump from its calm baseline into a several-times-faster loop.
      const speedMultiplier = 1 + Math.min(0.35, Math.abs(velocity) / 3600);
      const direction = velocity >= 0 ? 'forward' : 'backward';

      tracks.forEach((track, index) => {
        const baseDuration = index === 0 ? 340 : 380;
        track.style.setProperty('--landing-platform-duration', `${baseDuration / speedMultiplier}s`);
        track.dataset.scrollDirection = direction;
      });
    };

    const decayVelocity = () => {
      frame = 0;
      velocity *= 0.9;
      applyVelocity();
      if (isVisible && document.visibilityState === 'visible' && Math.abs(velocity) > 2) {
        frame = window.requestAnimationFrame(decayVelocity);
      }
    };

    const handleScroll = () => {
      const now = performance.now();
      const elapsed = Math.max(16, now - lastTimestamp);
      const currentScrollY = window.scrollY;
      const instantVelocity = ((currentScrollY - lastScrollY) / elapsed) * 1000;
      lastScrollY = currentScrollY;
      lastTimestamp = now;
      velocity = velocity * 0.72 + instantVelocity * 0.28;

      if (!isVisible || document.visibilityState !== 'visible') return;
      if (!frame) frame = window.requestAnimationFrame(decayVelocity);
    };

    const observer = new IntersectionObserver(
      ([entry]) => {
        isVisible = Boolean(entry?.isIntersecting && entry.intersectionRatio >= 0.05);
        if (isVisible) {
          lastScrollY = window.scrollY;
          lastTimestamp = performance.now();
          applyVelocity();
        }
      },
      { threshold: [0, 0.05] },
    );

    observer.observe(rail);
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', handleScroll);
      tracks.forEach((track) => {
        track.style.removeProperty('--landing-platform-duration');
        delete track.dataset.scrollDirection;
      });
    };
  }, [reducedMotion]);

  return (
    <div
      ref={railRef}
      className="landing-platform-rail"
      aria-label={`Streaming platforms: ${platforms.map((platform) => platform.name).join(', ')}`}
    >
      {[false, true].map((reverse) => (
        <div
          className={`landing-platform-track${reverse ? ' landing-platform-track-reverse' : ''}`}
          data-animation-active={isAnimationActive && !reducedMotion}
          key={String(reverse)}
        >
          {[0, 1].map((sequence) => (
            <div className="landing-platform-sequence" key={sequence} aria-hidden="true">
              {Array.from({ length: copies }, (_, copyIndex) => (
                <div
                  className="landing-platform-group"
                  key={copyIndex}
                  ref={sequence === 0 && copyIndex === 0 ? groupRef : undefined}
                >
                  {platforms.map((platform) => (
                    <span className="landing-platform-item" key={`${sequence}-${copyIndex}-${platform.name}`}>
                      <Image src={platform.image} alt="" width={28} height={28} />
                      <span>{platform.name}</span>
                    </span>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function AnimatedCharacters({
  text,
  className = '',
  accessible = true,
  keepPunctuationTogether = false,
}: {
  text: string;
  className?: string;
  accessible?: boolean;
  keepPunctuationTogether?: boolean;
}) {
  const punctuation = /[\u3001\u3002\uff0c\uff01\uff1f\uff1b\uff1a\u2026,.!?;:'\u201d\u2019\u300d\u300f\uff09)]/;
  const characters = Array.from(text).reduce<string[]>((groups, character) => {
    if (keepPunctuationTogether && punctuation.test(character) && groups.length > 0) {
      groups[groups.length - 1] += character;
    } else {
      groups.push(character);
    }
    return groups;
  }, []);

  return (
    <>
      {accessible && <span className="sr-only">{text}</span>}
      <span className={className} aria-hidden="true">
        {characters.map((character, index) => (
          <span
            className="landing-character"
            key={`${character}-${index}`}
            style={{ '--character-index': index } as CSSProperties}
          >
            {character === ' ' ? '\u00a0' : character}
          </span>
        ))}
      </span>
    </>
  );
}

function HeroDescription({ descriptions }: { descriptions: string[] }) {
  const reducedMotion = usePrefersReducedMotion();
  const [activeIndex, setActiveIndex] = useState(0);
  const [previousIndex, setPreviousIndex] = useState<number | null>(null);
  const activeIndexRef = useRef(0);
  const activeDescription = descriptions[activeIndex] ?? descriptions[0] ?? '';
  const previousDescription = previousIndex === null ? '' : descriptions[previousIndex] ?? '';

  useEffect(() => {
    if (reducedMotion || descriptions.length < 2) return;

    let interval: number | undefined;
    const rotateDescription = () => {
      const currentIndex = activeIndexRef.current;
      const nextIndex = (currentIndex + 1) % descriptions.length;
      activeIndexRef.current = nextIndex;
      setPreviousIndex(currentIndex);
      setActiveIndex(nextIndex);
    };
    const stopRotation = () => {
      if (interval === undefined) return;
      window.clearInterval(interval);
      interval = undefined;
    };
    const startRotation = () => {
      if (document.visibilityState !== 'visible' || interval !== undefined) return;
      interval = window.setInterval(rotateDescription, 3000);
    };
    const syncRotation = () => {
      if (document.visibilityState === 'visible') startRotation();
      else stopRotation();
    };

    syncRotation();
    document.addEventListener('visibilitychange', syncRotation);
    return () => {
      stopRotation();
      document.removeEventListener('visibilitychange', syncRotation);
    };
  }, [descriptions.length, reducedMotion]);

  useEffect(() => {
    if (previousIndex === null) return;

    const timeout = window.setTimeout(() => setPreviousIndex(null), 1300);
    return () => window.clearTimeout(timeout);
  }, [activeIndex, previousIndex]);

  return (
    <div className="landing-hero-description-wrap">
      <p className="landing-hero-description">
        <span className="sr-only">{activeDescription}</span>
        <span className="landing-hero-description-stage" aria-hidden="true">
          {previousIndex !== null && (
            <span className="landing-hero-description-layer landing-hero-description-layer-outgoing">
              <AnimatedCharacters
                key={`outgoing-${previousIndex}`}
                text={previousDescription}
                accessible={false}
                keepPunctuationTogether
              />
            </span>
          )}
          <span className="landing-hero-description-layer landing-hero-description-layer-active">
            <AnimatedCharacters
              key={`active-${activeIndex}`}
              text={activeDescription}
              accessible={false}
              keepPunctuationTogether
            />
          </span>
        </span>
      </p>
    </div>
  );
}

function DeviceFrame({ type, label }: { type: 'tv' | 'computer' | 'tablet' | 'phone'; label: string }) {
  const dimensions = {
    tv: { width: 240, height: 162, viewBox: '0 0 240 162' },
    computer: { width: 220, height: 162, viewBox: '0 0 220 162' },
    tablet: { width: 110, height: 155, viewBox: '0 0 110 155' },
    phone: { width: 60, height: 125, viewBox: '0 0 60 125' },
  }[type];

  return (
    <div className={`landing-device-item landing-device-item-${type}`}>
      <svg
        aria-hidden="true"
        className="landing-device-svg"
        viewBox={dimensions.viewBox}
        width={dimensions.width}
        height={dimensions.height}
        focusable="false"
      >
        {type === 'tv' && <>
          <rect width="240" height="135" rx="8" fill="#0d1118" stroke="rgba(255,255,255,0.18)" strokeWidth="1" />
          <rect x="5" y="5" width="230" height="125" rx="3" fill="#06080d" />
          <circle cx="120" cy="62" r="18.7" fill="rgba(255,255,255,0.05)" />
          <circle cx="120" cy="62" r="11" fill="rgba(255,255,255,0.92)" />
          <polygon points="116.26,55.95 126.05,62 116.26,68.05" fill="#0a0c12" />
          <rect x="20" y="108" width="200" height="3" rx="1.5" fill="rgba(255,255,255,0.16)" />
          <rect x="20" y="108" width="116" height="3" rx="1.5" fill="rgba(255,255,255,0.95)" />
          <circle cx="136" cy="109.5" r="2.7" fill="white" />
          <path d="M108 135 L132 135 L137 150 L103 150 Z" fill="rgba(255,255,255,0.13)" />
          <rect x="80" y="150" width="80" height="4" rx="2" fill="rgba(255,255,255,0.18)" />
        </>}
        {type === 'computer' && <>
          <rect x="10" y="0" width="200" height="125" rx="6" fill="#0d1118" stroke="rgba(255,255,255,0.18)" strokeWidth="1" />
          <rect x="14" y="4" width="192" height="117" rx="2" fill="#06080d" />
          <circle cx="110" cy="2.5" r="0.8" fill="rgba(255,255,255,0.45)" />
          <circle cx="110" cy="56" r="17" fill="rgba(255,255,255,0.05)" />
          <circle cx="110" cy="56" r="10" fill="rgba(255,255,255,0.92)" />
          <polygon points="106.6,50.5 115.5,56 106.6,61.5" fill="#0a0c12" />
          <rect x="26" y="100" width="168" height="3" rx="1.5" fill="rgba(255,255,255,0.16)" />
          <rect x="26" y="100" width="97.44" height="3" rx="1.5" fill="rgba(255,255,255,0.95)" />
          <circle cx="123.44" cy="101.5" r="2.7" fill="white" />
          <path d="M0 130 L220 130 L210 150 L10 150 Z" fill="rgba(255,255,255,0.13)" />
          <rect x="92" y="130" width="36" height="3" rx="1.5" fill="rgba(255,255,255,0.22)" />
        </>}
        {type === 'tablet' && <>
          <rect width="110" height="155" rx="9" fill="#0d1118" stroke="rgba(255,255,255,0.18)" strokeWidth="1" />
          <rect x="6" y="9" width="98" height="137" rx="2.5" fill="#06080d" />
          <circle cx="55" cy="4.5" r="1" fill="rgba(255,255,255,0.45)" />
          <circle cx="55" cy="70" r="11.9" fill="rgba(255,255,255,0.05)" />
          <circle cx="55" cy="70" r="7" fill="rgba(255,255,255,0.92)" />
          <polygon points="52.62,66.15 58.85,70 52.62,73.85" fill="#0a0c12" />
          <rect x="14" y="130" width="82" height="2" rx="1" fill="rgba(255,255,255,0.16)" />
          <rect x="14" y="130" width="47.56" height="2" rx="1" fill="rgba(255,255,255,0.95)" />
          <circle cx="61.56" cy="131" r="1.8" fill="white" />
        </>}
        {type === 'phone' && <>
          <rect width="60" height="125" rx="9" fill="#0d1118" stroke="rgba(255,255,255,0.18)" strokeWidth="1" />
          <rect x="3" y="6" width="54" height="113" rx="5" fill="#06080d" />
          <rect x="22" y="3" width="16" height="3.5" rx="1.75" fill="#0d1118" />
          <circle cx="30" cy="56" r="8.5" fill="rgba(255,255,255,0.05)" />
          <circle cx="30" cy="56" r="5" fill="rgba(255,255,255,0.92)" />
          <polygon points="28.3,53.25 32.75,56 28.3,58.75" fill="#0a0c12" />
          <rect x="8" y="108" width="44" height="1.6" rx="0.8" fill="rgba(255,255,255,0.16)" />
          <rect x="8" y="108" width="25.52" height="1.6" rx="0.8" fill="rgba(255,255,255,0.95)" />
          <circle cx="33.52" cy="108.8" r="1.44" fill="white" />
        </>}
      </svg>
      <span>{label}</span>
    </div>
  );
}

function PosterTileGrid() {
  return (
    <div className="landing-poster-tile-grid" aria-hidden="true">
      {posterTileHues.map((hue, index) => (
        <span
          key={`${hue}-${index}`}
          style={{
            '--poster-hue': hue,
            '--poster-index': index,
            '--poster-entry-delay': `${720 + ((index * 71) % 500)}ms`,
          } as CSSProperties}
        />
      ))}
    </div>
  );
}

export default function HomePage() {
  const { locale } = useLanguage();
  const account = usePublicAccount();
  const [siteName, setSiteName] = useState('视屿影业');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/public/config', { cache: 'no-store', signal: controller.signal })
      .then((response) => (response.ok ? response.json() : {}))
      .then((config: { site_name?: string }) => {
        const next = config.site_name?.trim();
        if (next) setSiteName(next);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const rawCopy = homeCopy[locale];
  const copy = {
    ...rawCopy,
    eyebrow: rawCopy.eyebrow.replaceAll('SHIYU', siteName),
  };
  const scrollProgressRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement>(null);
  const heroVideoRef = useRef<HTMLVideoElement>(null);
  const cinemaRef = useRef<HTMLElement>(null);
  const cinemaMediaRef = useRef<HTMLDivElement>(null);
  const cinemaVideoRef = useRef<HTMLVideoElement>(null);
  const [heroVideoReady, setHeroVideoReady] = useState(false);
  const [cinemaVideoReady, setCinemaVideoReady] = useState(false);
  const partnersRef = useRef<HTMLElement>(null);
  const essentialsRef = useRef<HTMLElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const partnersRevealState = useViewportReveal(partnersRef, reducedMotion);
  const cinemaIntroState = useViewportReveal(cinemaRef, reducedMotion, '0px 0px -30% 0px');
  const essentialsRevealState = useViewportReveal(essentialsRef, reducedMotion);

  useManagedVideoPlayback(heroVideoRef, heroRef, reducedMotion);
  useManagedVideoPlayback(cinemaVideoRef, cinemaMediaRef, reducedMotion);

  useEffect(() => {
    const indicator = scrollProgressRef.current;
    if (!indicator) return;

    let frame = 0;
    const update = () => {
      frame = 0;
      const scrollableHeight = document.documentElement.scrollHeight - window.innerHeight;
      const progress = scrollableHeight > 0 ? Math.min(1, Math.max(0, window.scrollY / scrollableHeight)) : 0;
      indicator.style.setProperty('--scroll-progress', String(progress));
    };
    const requestUpdate = () => {
      if (!frame) frame = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener('scroll', requestUpdate, { passive: true });
    window.addEventListener('resize', requestUpdate);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', requestUpdate);
      window.removeEventListener('resize', requestUpdate);
    };
  }, []);

  useEffect(() => {
    const section = cinemaRef.current;
    if (!section) return;

    const setStaticState = () => {
      section.style.setProperty('--cinema-picture-opacity', '1');
      section.style.setProperty('--cinema-picture-shift', '0px');
      section.style.setProperty('--cinema-picture-blur', '0px');
      section.style.setProperty('--cinema-picture-scale', '1');
      section.style.setProperty('--cinema-ring-1-opacity', '0');
      section.style.setProperty('--cinema-ring-2-opacity', '0');
      section.style.setProperty('--cinema-ring-3-opacity', '0');
      section.style.setProperty('--cinema-ring-1-scale', '.55');
      section.style.setProperty('--cinema-ring-2-scale', '.55');
      section.style.setProperty('--cinema-ring-3-scale', '.55');
      section.style.setProperty('--cinema-audio-eyebrow-opacity', '0');
      section.style.setProperty('--cinema-audio-eyebrow-shift', '60px');
      section.style.setProperty('--cinema-audio-eyebrow-blur', '14px');
      section.style.setProperty('--cinema-audio-eyebrow-spacing', '.7em');
      section.style.setProperty('--cinema-audio-title-opacity', '0');
      section.style.setProperty('--cinema-audio-title-shift', '110px');
      section.style.setProperty('--cinema-audio-title-blur', '22px');
      section.style.setProperty('--cinema-audio-title-scale', '.92');
      section.style.setProperty('--cinema-audio-lede-opacity', '0');
      section.style.setProperty('--cinema-audio-lede-shift', '60px');
      section.style.setProperty('--cinema-audio-lede-blur', '12px');
      section.style.setProperty('--cinema-vignette-opacity', '0');
      section.style.setProperty('--cinema-media-scale', '1');
    };

    if (reducedMotion) {
      setStaticState();
      return;
    }

    let frame = 0;
    let isActive = false;
    const clamp = (value: number) => Math.min(1, Math.max(0, value));
    const setRingState = (ring: number, start: number, progress: number) => {
      const reveal = clamp((progress - start) / 0.18);
      const fade = clamp((progress - (start + 0.18)) / 0.28);
      const opacity = reveal < 1 ? reveal * 0.6 : (1 - fade) * 0.6;
      const scale = reveal < 1 ? 0.55 + reveal * 0.5 : 1.05 + fade * 0.6;
      section.style.setProperty(`--cinema-ring-${ring}-opacity`, String(opacity));
      section.style.setProperty(`--cinema-ring-${ring}-scale`, String(scale));
    };

    const update = () => {
      frame = 0;
      const rect = section.getBoundingClientRect();
      const sectionTop = rect.top + window.scrollY;
      const travel = Math.max(1, section.offsetHeight - window.innerHeight);
      const progress = clamp((window.scrollY - sectionTop) / travel);
      const pictureExit = clamp((progress - 0.32) / 0.18);
      const audioEyebrow = clamp((progress - 0.5) / 0.18);
      const audioTitle = clamp((progress - 0.54) / 0.22);
      const audioLede = clamp((progress - 0.62) / 0.2);

      section.style.setProperty('--cinema-picture-opacity', String(1 - pictureExit));
      section.style.setProperty('--cinema-picture-shift', `${-50 * pictureExit}px`);
      section.style.setProperty('--cinema-picture-blur', `${14 * pictureExit}px`);
      section.style.setProperty('--cinema-picture-scale', '1');
      setRingState(1, 0.42, progress);
      setRingState(2, 0.49, progress);
      setRingState(3, 0.56, progress);
      section.style.setProperty('--cinema-audio-eyebrow-opacity', String(audioEyebrow));
      section.style.setProperty('--cinema-audio-eyebrow-shift', `${(1 - audioEyebrow) * 60}px`);
      section.style.setProperty('--cinema-audio-eyebrow-blur', `${(1 - audioEyebrow) * 14}px`);
      section.style.setProperty('--cinema-audio-eyebrow-spacing', `${0.7 - audioEyebrow * 0.26}em`);
      section.style.setProperty('--cinema-audio-title-opacity', String(audioTitle));
      section.style.setProperty('--cinema-audio-title-shift', `${(1 - audioTitle) * 110}px`);
      section.style.setProperty('--cinema-audio-title-blur', `${(1 - audioTitle) * 22}px`);
      section.style.setProperty('--cinema-audio-title-scale', String(0.92 + audioTitle * 0.08));
      section.style.setProperty('--cinema-audio-lede-opacity', String(audioLede));
      section.style.setProperty('--cinema-audio-lede-shift', `${(1 - audioLede) * 60}px`);
      section.style.setProperty('--cinema-audio-lede-blur', `${(1 - audioLede) * 12}px`);
      section.style.setProperty('--cinema-vignette-opacity', String(clamp((progress - 0.3) / 0.22)));
      section.style.setProperty('--cinema-media-scale', String(1 + progress * 0.045));
    };

    const requestUpdate = () => {
      if (isActive && !frame) frame = window.requestAnimationFrame(update);
    };

    const startUpdates = () => {
      if (isActive) return;
      isActive = true;
      update();
      window.addEventListener('scroll', requestUpdate, { passive: true });
      window.addEventListener('resize', requestUpdate);
      window.addEventListener('orientationchange', requestUpdate);
    };
    const stopUpdates = () => {
      isActive = false;
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      window.removeEventListener('scroll', requestUpdate);
      window.removeEventListener('resize', requestUpdate);
      window.removeEventListener('orientationchange', requestUpdate);
    };

    if (!('IntersectionObserver' in window)) {
      startUpdates();
      return stopUpdates;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) startUpdates();
        else stopUpdates();
      },
      { rootMargin: '70% 0px', threshold: 0 },
    );
    observer.observe(section);
    return () => {
      observer.disconnect();
      stopUpdates();
    };
  }, [reducedMotion]);

  return (
    <div className="landing-page public-page-enter">
      {/* Upstream renders <SmoothScroll /> as the landing's first child. */}
      <SmoothScroll />
      <Header account={account} />
      <div ref={scrollProgressRef} className="landing-scroll-progress" aria-hidden="true" />

      <main>
        <section className="landing-hero" ref={heroRef}>
          <div className="landing-hero-media" aria-hidden="true">
            <video
              ref={heroVideoRef}
              src="/landing/hero-prism.mp4"
              poster="/landing/hero-prism.jpeg"
              muted
              loop
              playsInline
              preload="metadata"
              className={heroVideoReady ? 'is-ready' : undefined}
              onCanPlay={() => setHeroVideoReady(true)}
            />
          </div>
          <div className="landing-hero-overlay" aria-hidden="true" />
          <div className="landing-hero-inner">
            <div className="landing-hero-copy">
              <p className="landing-eyebrow">{copy.eyebrow}</p>
              <h1>
                <span>{copy.title}</span>
                <span className="landing-title-accent">{copy.titleAccent}</span>
              </h1>
              <HeroDescription key={locale} descriptions={copy.description} />
              <div className="landing-hero-actions" aria-busy={account.loading}>
                <Link
                  href={account.loggedIn ? '/user' : '/login?redirect=/user/subscription/plans'}
                  className={`landing-solid-button${account.loggedIn ? ' landing-account-button' : ''}`}
                  data-pointer-glow="true"
                  onPointerMove={updatePointerGlowPosition}
                >
                  {account.loggedIn ? copy.cta : copy.register}
                  <ArrowRight aria-hidden="true" />
                </Link>
                {account.loggedIn && account.hasSubscription && (
                  <Link href="/stream" className="landing-stream-button">
                    {copy.stream}
                    <ArrowRight aria-hidden="true" />
                  </Link>
                )}
              </div>
            </div>
          </div>

          <div className="landing-quality-strip">
            {copy.qualities.map((item, index) => {
              const Icon = qualityIcons[index];
              return <div className="landing-quality-item" key={item.value}>
                <div><Icon aria-hidden="true" /><strong>{item.value}</strong></div>
                <span>{item.label}</span>
              </div>;
            })}
          </div>

          <a
            className="landing-explore"
            href="#platforms"
            onClick={(event) => {
              // Lenis owns the scrollbar once mounted, so the plain hash jump
              // would snap instead of easing. Upstream routes anchors through
              // the same helper (-88px header offset, 1.1s move).
              event.preventDefault();
              scrollToSection('platforms');
            }}
          >
            <ArrowDown aria-hidden="true" />
            <span>{copy.explore}</span>
          </a>
        </section>

        <section
          className="landing-partners"
          data-reveal-state={partnersRevealState}
          id="platforms"
          ref={partnersRef}
        >
          <div className="landing-section-heading">
            <p className="landing-eyebrow">{copy.partnersLabel}</p>
            <h2 className="landing-partners-title">
              <AnimatedCharacters text={copy.partnersTitle} />
            </h2>
            <p>{copy.partnersDescription}</p>
          </div>
          <PlatformRail />
        </section>

        <section id="experience" className="landing-cinema" data-intro-state={cinemaIntroState} ref={cinemaRef}>
          <div className="landing-cinema-sticky">
            <div className="landing-cinema-media" ref={cinemaMediaRef} aria-hidden="true">
              <div className="landing-cinema-poster" />
              <video
                ref={cinemaVideoRef}
                src="/landing/cinema-experience-bg.webm"
                poster="/landing/cinema-experience-poster.png"
                muted
                loop
                playsInline
                preload="metadata"
                className={cinemaVideoReady ? 'is-ready' : undefined}
                onCanPlay={() => setCinemaVideoReady(true)}
              />
            </div>
            <div className="landing-cinema-vignette" aria-hidden="true" />
            <div className="landing-audio-rings" aria-hidden="true">
              <span /><span /><span />
            </div>
            <div className="landing-cinema-copy landing-cinema-picture-copy">
              <div>
                <p className="landing-eyebrow cinema-eyebrow">{copy.cinemaLabel}</p>
                <h2 className="cinema-title">{copy.pictureTitle}</h2>
                <p className="cinema-lede">{copy.pictureDescription}</p>
              </div>
            </div>
            <div className="landing-cinema-copy landing-cinema-audio-copy">
              <div>
                <p className="landing-eyebrow cinema-audio-eyebrow">{copy.soundLabel}</p>
                <h2 className="cinema-audio-title">{copy.soundTitle}</h2>
                <p className="cinema-audio-lede">{copy.soundDescription}</p>
              </div>
            </div>
          </div>
        </section>

        <section
          id="service"
          className="landing-essentials"
          data-reveal-state={essentialsRevealState}
          ref={essentialsRef}
        >
          <div className="landing-section-heading landing-section-heading-centered">
            <p className="landing-eyebrow">{copy.essentialsLabel}</p>
            <h2>{copy.essentialsTitle}</h2>
            <p>{copy.essentialsDescription}</p>
          </div>

          <div className="landing-service-grid">
            <article className="landing-service-card landing-sync-card">
              <div className="landing-service-copy">
                <p className="landing-eyebrow">{copy.syncLabel}</p>
                <h3>{locale === 'zh' ? <>一个账户，<br />跨越每一块屏幕</> : copy.syncTitle}</h3>
                <p>{copy.syncDescription}</p>
                <div className="landing-device-labels" aria-hidden="true">
                  <span>TV</span>
                  <span>Computer</span>
                  <span>Tablet</span>
                  <span>Phone</span>
                </div>
              </div>
              <div className="landing-device-preview">
                <div className="landing-device-items">
                  {(['tv', 'computer', 'tablet', 'phone'] as const).map((type, index) => (
                    <DeviceFrame key={type} type={type} label={copy.devices[index]} />
                  ))}
                </div>
                <div className="landing-sync-beam" aria-hidden="true"><span /></div>
                <p className="landing-sync-caption">{copy.synced}</p>
              </div>
            </article>

            <article className="landing-service-card landing-no-ad-card">
              <div className="landing-service-copy">
                <p className="landing-eyebrow">{copy.interruptionLabel}</p>
                <h3>{copy.interruptionTitle}</h3>
                <p>{copy.interruptionDescription}</p>
              </div>
              <div className="landing-timeline" aria-hidden="true">
                <div className="landing-timeline-labels"><span>00:00</span><strong>{copy.content}</strong><span>02:18:52</span></div>
                <div className="landing-timeline-line"><i /></div>
                <div className="landing-no-ad-info">
                  <Ban aria-hidden="true" />
                  <span>{copy.adMarkers}<br /><s>0:30 / 0:45 / 0:30</s></span>
                </div>
              </div>
            </article>

            <article className="landing-service-card landing-library-card">
              <div className="landing-library-image"><PosterTileGrid /><div /></div>
              <div className="landing-library-copy">
                <p className="landing-eyebrow">{copy.libraryLabel}</p>
                <h3>{copy.libraryTitle}</h3>
                <p>{copy.libraryDescription}</p>
                <div className="landing-library-stats">
                  <div><strong>{copy.resources}<span>+</span></strong><span>{locale === 'en' ? 'titles' : locale === 'ko' ? '콘텐츠' : locale === 'ja' ? '作品' : locale === 'zh-TW' ? '影視資源' : '影视资源'}</span></div>
                  <div><strong>PB<span>+</span></strong><span>{copy.storage}</span></div>
                  <div><strong>{copy.updateRate}<span>·</span></strong><span>{copy.updating}</span></div>
                </div>
              </div>
            </article>
          </div>
        </section>

      </main>

      <Footer />
    </div>
  );
}
