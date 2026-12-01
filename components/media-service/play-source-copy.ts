import type { Locale } from '@/locales/dictionary';

/**
 * Copy for upstream's `PlaySourceDialog`.
 *
 * The dialog is shared by movie and episode pages and keeps all of its labels
 * client-side. Translations stay in one small module instead of widening the
 * already large library dictionary solely for this overlay.
 */
export type PlaySourceCopy = {
  close: string;
  movieEyebrow: string;
  episodeEyebrow: string;
  markWatched: string;
  removeWatched: string;
  versions: string;
  noVersionInfo: string;
  versionCount: (count: number) => string;
  noPlayableVideo: string;
  unsupported: string;
  subtitles: string;
  subtitleCount: (count: number) => string;
  routes: string;
  noRoutes: string;
  ready: string;
  resolving: string;
  start: string;
  opening: string;
  preparing: string;
  noPlayableVersion: string;
  fetchingFailed: string;
  fetching: string;
  retry: string;
  copied: string;
  copyPrompt: string;
  copyPlayLink: string;
  downloadMovie: string;
  copySubtitleLink: string;
  downloadSubtitle: string;
  linkAndDownload: string;
  movieActions: string;
  expandDetails: (name: string) => string;
  collapseDetails: (name: string) => string;
  details: {
    container: string;
    encoding: string;
    profile: string;
    resolution: string;
    frameRate: string;
    pixelFormat: string;
    bitDepth: string;
    dynamicRange: string;
    color: string;
    videoBitrate: string;
    totalBitrate: string;
    fileSize: string;
    duration: string;
  };
};

const zh: PlaySourceCopy = {
  close: '关闭',
  movieEyebrow: '立即播放',
  episodeEyebrow: '选集播放',
  markWatched: '标记已观看',
  removeWatched: '移除观看记录',
  versions: '影片版本',
  noVersionInfo: '暂无版本信息',
  versionCount: (count) => `${count} 个可选版本`,
  noPlayableVideo: '当前资源暂无可播放视频版本',
  unsupported: '不支持网页播放',
  subtitles: '字幕',
  subtitleCount: (count) => `${count} 个字幕`,
  routes: '播放线路',
  noRoutes: '暂无线路',
  ready: '已就绪',
  resolving: '准备中',
  start: '开始播放',
  opening: '正在打开播放器',
  preparing: '正在准备线路',
  noPlayableVersion: '暂无可播放版本',
  fetchingFailed: '资源或线路获取失败',
  fetching: '正在获取资源和线路',
  retry: '重新获取',
  copied: '已复制',
  copyPrompt: '复制以下链接',
  copyPlayLink: '复制播放地址',
  downloadMovie: '下载影片',
  copySubtitleLink: '复制字幕链接',
  downloadSubtitle: '下载字幕',
  linkAndDownload: '链接与下载',
  movieActions: '影片操作',
  expandDetails: (name) => `展开${name}的详细信息`,
  collapseDetails: (name) => `收起${name}的详细信息`,
  details: {
    container: '容器', encoding: '编码', profile: 'Profile', resolution: '分辨率', frameRate: '帧率',
    pixelFormat: '像素格式', bitDepth: '位深', dynamicRange: '动态范围', color: '色彩',
    videoBitrate: '视频码率', totalBitrate: '总码率', fileSize: '文件大小', duration: '时长',
  },
};

const en: PlaySourceCopy = {
  close: 'Close',
  movieEyebrow: 'Play now',
  episodeEyebrow: 'Play episode',
  markWatched: 'Mark as watched',
  removeWatched: 'Remove watch history',
  versions: 'Video versions',
  noVersionInfo: 'No version information',
  versionCount: (count) => `${count} available ${count === 1 ? 'version' : 'versions'}`,
  noPlayableVideo: 'No web-playable video version is available',
  unsupported: 'Web playback unavailable',
  subtitles: 'Subtitles',
  subtitleCount: (count) => `${count} ${count === 1 ? 'subtitle' : 'subtitles'}`,
  routes: 'Playback route',
  noRoutes: 'No route available',
  ready: 'Ready',
  resolving: 'Preparing',
  start: 'Start playback',
  opening: 'Opening player',
  preparing: 'Preparing route',
  noPlayableVersion: 'No playable version',
  fetchingFailed: 'Could not load the source or routes',
  fetching: 'Loading sources and routes',
  retry: 'Try again',
  copied: 'Copied',
  copyPrompt: 'Copy the following link',
  copyPlayLink: 'Copy playback address',
  downloadMovie: 'Download video',
  copySubtitleLink: 'Copy subtitle link',
  downloadSubtitle: 'Download subtitle',
  linkAndDownload: 'Links and downloads',
  movieActions: 'Video actions',
  expandDetails: (name) => `Show details for ${name}`,
  collapseDetails: (name) => `Hide details for ${name}`,
  details: {
    container: 'Container', encoding: 'Encoding', profile: 'Profile', resolution: 'Resolution', frameRate: 'Frame rate',
    pixelFormat: 'Pixel format', bitDepth: 'Bit depth', dynamicRange: 'Dynamic range', color: 'Colour',
    videoBitrate: 'Video bitrate', totalBitrate: 'Total bitrate', fileSize: 'File size', duration: 'Duration',
  },
};

const ko: PlaySourceCopy = {
  ...en,
  close: '닫기', movieEyebrow: '바로 재생', episodeEyebrow: '에피소드 재생', markWatched: '시청 완료로 표시',
  removeWatched: '시청 기록 삭제', versions: '영상 버전', noVersionInfo: '버전 정보 없음',
  versionCount: (count) => `${count}개 버전`, noPlayableVideo: '웹에서 재생할 수 있는 버전이 없습니다',
  unsupported: '웹 재생 불가', subtitles: '자막', subtitleCount: (count) => `자막 ${count}개`, routes: '재생 회선',
  noRoutes: '사용 가능한 회선 없음', ready: '준비됨', resolving: '준비 중', start: '재생 시작', opening: '플레이어 여는 중',
  preparing: '회선 준비 중', noPlayableVersion: '재생 가능한 버전 없음', fetchingFailed: '리소스 또는 회선을 불러오지 못했습니다',
  fetching: '리소스와 회선을 불러오는 중', retry: '다시 시도', copied: '복사됨', copyPrompt: '다음 링크 복사', copyPlayLink: '재생 주소 복사',
  downloadMovie: '영상 다운로드', copySubtitleLink: '자막 링크 복사', downloadSubtitle: '자막 다운로드',
  linkAndDownload: '링크 및 다운로드', movieActions: '영상 작업', expandDetails: (name) => `${name} 상세 정보 펼치기`,
  collapseDetails: (name) => `${name} 상세 정보 접기`,
  details: { ...en.details, container: '컨테이너', encoding: '코덱', resolution: '해상도', frameRate: '프레임률', pixelFormat: '픽셀 형식', bitDepth: '비트 심도', dynamicRange: '다이내믹 레인지', color: '색상', videoBitrate: '영상 비트레이트', totalBitrate: '전체 비트레이트', fileSize: '파일 크기', duration: '재생 시간' },
};

const ja: PlaySourceCopy = {
  ...en,
  close: '閉じる', movieEyebrow: '今すぐ再生', episodeEyebrow: 'エピソード再生', markWatched: '視聴済みにする',
  removeWatched: '視聴履歴を削除', versions: '動画バージョン', noVersionInfo: 'バージョン情報なし',
  versionCount: (count) => `${count} バージョン`, noPlayableVideo: 'Web で再生できる動画バージョンがありません',
  unsupported: 'Web 再生非対応', subtitles: '字幕', subtitleCount: (count) => `字幕 ${count} 件`, routes: '再生回線',
  noRoutes: '利用可能な回線がありません', ready: '準備完了', resolving: '準備中', start: '再生開始', opening: 'プレイヤーを開いています',
  preparing: '回線を準備中', noPlayableVersion: '再生可能なバージョンなし', fetchingFailed: 'リソースまたは回線を取得できませんでした',
  fetching: 'リソースと回線を取得中', retry: '再取得', copied: 'コピー済み', copyPrompt: '以下のリンクをコピー', copyPlayLink: '再生アドレスをコピー',
  downloadMovie: '動画をダウンロード', copySubtitleLink: '字幕リンクをコピー', downloadSubtitle: '字幕をダウンロード',
  linkAndDownload: 'リンクとダウンロード', movieActions: '動画操作', expandDetails: (name) => `${name}の詳細を展開`,
  collapseDetails: (name) => `${name}の詳細を閉じる`,
  details: { ...en.details, container: 'コンテナ', encoding: 'エンコード', resolution: '解像度', frameRate: 'フレームレート', pixelFormat: 'ピクセル形式', bitDepth: 'ビット深度', dynamicRange: 'ダイナミックレンジ', color: '色', videoBitrate: '映像ビットレート', totalBitrate: '合計ビットレート', fileSize: 'ファイルサイズ', duration: '再生時間' },
};

const zhTW: PlaySourceCopy = {
  ...zh,
  close: '關閉', movieEyebrow: '立即播放', episodeEyebrow: '選集播放', markWatched: '標記已觀看',
  removeWatched: '移除觀看記錄', versions: '影片版本', noVersionInfo: '暫無版本資訊',
  versionCount: (count) => `${count} 個可選版本`, noPlayableVideo: '目前資源暫無可播放影片版本',
  unsupported: '不支援網頁播放', subtitles: '字幕', subtitleCount: (count) => `${count} 個字幕`, routes: '播放線路',
  noRoutes: '暫無線路', ready: '已就緒', resolving: '準備中', start: '開始播放', opening: '正在開啟播放器',
  preparing: '正在準備線路', noPlayableVersion: '暫無可播放版本', fetchingFailed: '資源或線路取得失敗',
  fetching: '正在取得資源和線路', retry: '重新取得', copied: '已複製', copyPrompt: '複製以下連結', copyPlayLink: '複製播放位址',
  downloadMovie: '下載影片', copySubtitleLink: '複製字幕連結', downloadSubtitle: '下載字幕',
  linkAndDownload: '連結與下載', movieActions: '影片操作', expandDetails: (name) => `展開${name}的詳細資訊`,
  collapseDetails: (name) => `收合${name}的詳細資訊`,
  details: { container: '容器', encoding: '編碼', profile: 'Profile', resolution: '解析度', frameRate: '幀率', pixelFormat: '像素格式', bitDepth: '位元深度', dynamicRange: '動態範圍', color: '色彩', videoBitrate: '影片位元率', totalBitrate: '總位元率', fileSize: '檔案大小', duration: '時長' },
};

export const playSourceCopy: Record<Locale, PlaySourceCopy> = { zh, en, ko, ja, 'zh-TW': zhTW };
