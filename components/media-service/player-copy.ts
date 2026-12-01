import type { Locale } from '@/locales/dictionary';

/**
 * Web-player copy, transcribed from upstream's play chunk (zh verbatim) and
 * carried into the other four locales the site ships.
 */
export type PlayerCopy = {
  back: string;
  exit: string;
  preparing: string;
  preparingHint: string;
  preparingDecoder: string;
  startPlay: string;
  resumePlay: string;
  play: string;
  pause: string;
  back10: string;
  forward10: string;
  mute: string;
  unmute: string;
  volume: string;
  fullscreen: string;
  exitFullscreen: string;
  pip: string;
  pipBlocked: string;
  screenshot: string;
  more: string;
  speed: string;
  fastForward2x: string;
  subtitleDelay: string;
  subtitleEarlier: string;
  subtitleLater: string;
  subtitleOff: string;
  fontSize: string;
  fontSizeAuto: string;
  tracks: { video: string; audio: string; subtitle: string; attachment: string; other: string; videoTrack: string; external: string; embedded: string; default: string; none: string; unknownCodec: string; unspecified: string; multiLang: string; otherLang: string; noLang: string; mandarin: string; cantonese: string; simplified: string; traditional: string };
  diag: {
    title: string; close: string; pipeline: string; render: string; renderNative: string; renderSelf: string;
    hdr: string; hdrBrowser: string; hdrNote: string; sdr: string; colorTag: string; colorTagFixed: string;
    colorTagValue: string; subtitleRender: string; routeReason: string; rawLog: string; notes: string;
    notesSuffix: string; chainOk: string; dolbySource: string; closeHint: string;
    video: string; audio: string; network: string; jitter: string; realtime: string; hardDecode: string;
    hardware: string; native: string; software: string; sourceFps: string; audioDecodeCost: string;
    pixelFormat: string; threads: string; threadsOff: string; threadsOn: string; keyframeInterval: string;
    decode: string; undecodable: string;
    /** Upstream `ir`'s ` · 无法解码` suffix, separator included. */
    undecodableSuffix: string;
    /**
     * Upstream `Fo`'s last branch: the route reason shown when the browser took
     * over decoding without a more specific cause.
     */
    routeNative: string;
    /** Upstream `Ua`: Dolby Vision the web player cannot colour-manage. */
    dvUnplayableReason: string;
    dvContainerBlocked: string;
    /** Upstream `Ho`: the one-shot HDR / Dolby Vision notice cards. */
    notices: { dolbyVision: { title: string; body: string }; hdr: { title: string; body: string } };
    /** Inline `warn` strings upstream hardcodes inside the `zo` segments. */
    decodeBehind: (decoded: string, source: string) => string;
    decodeBehindAdvice: string;
    sdrFallback: (tag: string) => string;
    sdrFallbackAdvice: (reason: string) => string;
    /** Upstream's advice when there is no route reason to quote. */
    sdrFallbackBoundary: string;
    sourceTag: (tag: string) => string;
    sourceSdr: string;
    attachments: string;
  };
  errors: {
    expiredTitle: string; expiredBody: string;
    sessionTitle: string; sessionBody: string;
    serverTitle: string; serverBody: string;
    rateLimitTitle: string; rateLimitBody: string;
    unsupportedTitle: string; unsupportedBody: string;
    interruptedTitle: string; interruptedBody: string;
    retry: string; backToDetail: string; reload: string; backToPage: string;
    /**
     * Upstream `Xo` builds these two bodies out of fragments because both
     * interpolate an inline `<code>` and hard `<br/>` line breaks. The
     * fragments keep our markup identical to upstream's instead of flattening
     * the copy into one paragraph.
     */
    corsTitle: string;
    corsBodyPrefix: string;
    corsHead: string;
    corsBodyMid: string;
    corsBodyTail: string;
    audioUnsupportedTitle: string;
    audioOnlyPrefix: string;
    audioOnlyMid: string;
    audioOnlyNoDecoder: string;
    audioOnlySee: string;
    audioOnlyEnd: string;
    docsLink: string;
    docsHref: string;
    /** Upstream `Ui`: the per-status HTTP card copy. */
    http: {
      needLogin: { title: string; body: string };
      forbidden: { title: string; body: string };
      notFound: { title: string; body: string };
      expired: { title: string; body: string };
      rate: { title: string; body: string };
      server: { title: string; body: string };
      genericTitle: string;
      genericBody: (status: number) => string;
      tech: string;
      exit: string;
    };
    /** Upstream `Xo`: track-level unsupported reasons and the client links. */
    bitmapTitle: string;
    bitmapBody: string;
    trackBody: string;
    clients: {
      infuse: { title: string; subtitle: string };
      potplayer: { title: string; subtitle: string };
      nplayer: { title: string; subtitle: string };
      vlc: { title: string; subtitle: string };
    };
  };
  toast: { switchedSoft: string; hdrNative: string; noMse: string; noWasm: string; trackSwitchFailed: string; audioUndecodable: string; frameStepUnsupported: string };
  /**
   * Upstream `zi`: the load-stage lines the engine toast stack prints. We map
   * the native `<video>` events onto the same stage names, so the wording is
   * verbatim while the events come from the browser's own pipeline.
   */
  stages: {
    openFile: string;
    analyzeFile: string;
    loadVideoDecoder: string;
    loadAudioDecoder: string;
    slowNetwork: string;
    ready: string;
    failed: string;
  };
  /** Pre-play screen (upstream `Ki`) and in-player HUD chrome. */
  hud: {
    buffering: string;
    /** Upstream keeps this word in English in every locale. */
    reconnecting: string;
    reconnectingHint: string;
    lock: string;
    unlock: string;
    /**
     * Upstream hardcodes `aria-label="解锁播放器"` on the unlock chip while the
     * visible text is just "解锁"; keep both so screen readers match.
     */
    unlockLabel: string;
    showStats: string;
    hideStats: string;
    resetDelay: string;
    exitPip: string;
    pipPlaying: string;
    pipBack: string;
    pipReturn: string;
    networkTitle: string;
    networkBody: string;
    live: string;
    liveNote: string;
    size: { default: string; small: string; medium: string; large: string };
    preplay: {
      back: string; start: string; resume: string; fromStart: string;
      resumeFrom: (time: string) => string; movie: string; episode: string;
    };
    sessionInvalid: { title: string; body: string; home: string };
    segments: { source: string; network: string; demux: string; decode: string; render: string; display: string; detail: string };
    facts: {
      container: (format: string) => string;
      tracks: (total: number, video: number, audio: number, subtitle: number) => string;
      attachments: (count: number) => string;
      playing: (video: string, audio?: string) => string;
      realtime: string;
      speed: (ratio: string) => string;
      unsupportedHidden: string;
    };
  };
  progress: string;
};

const zh: PlayerCopy = {
  back: '返回',
  exit: '退出播放',
  preparing: '准备播放',
  preparingHint: '正在用纯 WASM 软解码这条流,稍候片刻。',
  preparingDecoder: '首次播放需要下载解码器(约 2–4 MB),缓存后下次秒开。',
  startPlay: '开始播放',
  resumePlay: '继续播放',
  play: '播放 (空格)',
  pause: '暂停 (空格)',
  back10: '后退 10 秒',
  forward10: '前进 10 秒',
  mute: '静音 (M)',
  unmute: '取消静音 (M)',
  volume: '音量',
  fullscreen: '全屏 (F)',
  exitFullscreen: '退出全屏 (F)',
  pip: '小窗播放',
  pipBlocked: '小窗打不开,可能被浏览器拦截了',
  screenshot: '截图',
  more: '更多',
  speed: '倍速',
  fastForward2x: '2× 快进中',
  subtitleDelay: '字幕延迟',
  subtitleEarlier: '字幕提前 100ms (Ctrl -)',
  subtitleLater: '字幕延后 100ms (Ctrl +)',
  subtitleOff: '关闭字幕',
  fontSize: '字号',
  fontSizeAuto: '按字幕文件自己的字号显示',
  tracks: {
    video: '视频', audio: '音轨', subtitle: '字幕', attachment: '附件', other: '其他', videoTrack: '视频轨',
    external: '外挂', embedded: '内嵌附件', default: '默认', none: '无', unknownCodec: '未知编码',
    unspecified: '未指定', multiLang: '多语种', otherLang: '其他语种', noLang: '无语言内容',
    mandarin: '国语', cantonese: '粤语', simplified: '简体中文', traditional: '繁体中文',
  },
  diag: {
    title: '技术细节', close: '关闭诊断面板', pipeline: '播放链路', render: '渲染',
    renderNative: '浏览器原生画面通道', renderSelf: '播放器自渲染画面',
    hdr: 'HDR 交由浏览器与显示器处理', hdrBrowser: '浏览器原生解码',
    hdrNote: '能否真正激活屏幕亮度还取决于你的浏览器和显示器;画面仍偏灰或过暗时,建议改用支持 HDR 的客户端。',
    sdr: 'SDR 呈现', colorTag: '色彩标注', colorTagFixed: '已补色彩标注',
    colorTagValue: 'BT.2020 + PQ(杜比 P8.1 基础层的定义)', subtitleRender: '字幕渲染',
    routeReason: '选路原因', rawLog: '原始日志', notes: '处需要注意', notesSuffix: ' 处需要注意',
    chainOk: '链路正常', dolbySource: '杜比视界片源', closeHint: '关闭提示',
    video: '视频', audio: '音频', network: '网络', jitter: '网络抖动', realtime: ' · 实时 ',
    hardDecode: '硬解', hardware: '硬件解码', native: '浏览器原生解码', software: '软件解码',
    sourceFps: '源帧率', audioDecodeCost: '音频解码开销', pixelFormat: '像素格式',
    threads: '多线程', threadsOff: '未启用(跑在主线程)', threadsOn: '已启用', keyframeInterval: '关键帧间隔',
    decode: '解码', undecodable: '无法解码',
    undecodableSuffix: ' · 无法解码',
    routeNative: '已交给浏览器原生解码通道',
    dvUnplayableReason: '杜比视界片源网页端无法正确还原颜色',
    dvContainerBlocked: 'libmedia: 该片源的容器标记指向杜比视界 Profile 5/7,网页端无法正确还原颜色,请用桌面客户端播放',
    notices: {
      dolbyVision: {
        title: '杜比视界片源',
        body: '网页端按 HDR10 兼容层播放,无法保证在你的设备上完全还原杜比视界的色彩与亮度。如果画面发灰、偏色或过暗,建议换用支持杜比视界的客户端观看。',
      },
      hdr: {
        title: 'HDR 片源',
        body: '网页端的画面输出是 SDR,即便你的屏幕支持 HDR 也无法呈现完整的亮度范围。如果觉得画面发灰或过暗,建议换用支持 HDR 的客户端观看。',
      },
    },
    decodeBehind: (decoded, source) => `解码只跑到 ${decoded},跟不上片源的 ${source},画面会卡顿。`,
    decodeBehindAdvice: '这个片源的编码规格超出了当前设备在网页端的解码能力,建议换用桌面客户端。',
    sdrFallback: (tag) => `片源是 ${tag},但当前走的是自渲染通道,只能输出 SDR —— 画面会偏灰、亮度上不去。`,
    sdrFallbackAdvice: (reason) => `原因:${reason}。`,
    sdrFallbackBoundary: '这是网页端这条路径的边界,不是片源的问题。',
    sourceTag: (tag) => `片源 ${tag}`,
    sourceSdr: '片源 SDR',
    attachments: '内嵌附件',
  },
  errors: {
    expiredTitle: '播放链接已经过期，请返回片源页面重新打开。',
    expiredBody: '文件可能已被删除或链接已失效，请返回重新选择。',
    sessionTitle: '播放会话已失效',
    sessionBody: '会话已过期或令牌无效，请重新登录后再试。',
    serverTitle: '服务暂不可用',
    serverBody: '服务端临时出错,可以稍后重试,或返回换一个源。',
    rateLimitTitle: '服务端限速中,稍等片刻再重试。',
    rateLimitBody: '服务端限速中,稍等片刻再重试。',
    unsupportedTitle: '网页播放器无法播放此源',
    unsupportedBody: '这个片源的编码规格超出了当前设备在网页端的解码能力,建议换用桌面客户端。',
    interruptedTitle: '播放中断',
    interruptedBody: '播放器需要重新加载',
    retry: '重试', backToDetail: '返回', reload: '重新加载', backToPage: '回到页面播放',
    corsTitle: '源站未允许跨域访问',
    corsBodyPrefix: '源站没设 ',
    corsHead: 'Access-Control-Allow-Origin',
    corsBodyMid: ' 头,',
    corsBodyTail: '网页 fetch 拉不到字节流。桌面客户端不受同源约束,可以直接打开。',
    audioUnsupportedTitle: '网页播放器无法解码此音轨',
    audioOnlyPrefix: '这个文件只有 ',
    audioOnlyMid: ' 编码的音轨,',
    audioOnlyNoDecoder: '网页端没有对应的解码器,播出来会没有声音。请用客户端打开,',
    audioOnlySee: '配置方法见',
    audioOnlyEnd: '。',
    docsLink: '文档站 · 配置客户端',
    docsHref: '/docs',
    http: {
      needLogin: { title: '需要登录', body: '会话已过期或令牌无效，请重新登录后再试。' },
      forbidden: { title: '没有访问权限', body: '此片源对当前账户不开放，或链接已被吊销。' },
      notFound: { title: '视频不存在', body: '文件可能已被删除或链接已失效，请返回重新选择。' },
      expired: { title: '链接已过期', body: '播放链接已经过期，请返回片源页面重新打开。' },
      rate: { title: '请求过于频繁', body: '服务端限速中,稍等片刻再重试。' },
      server: { title: '服务暂不可用', body: '服务端临时出错,可以稍后重试,或返回换一个源。' },
      genericTitle: '加载失败',
      genericBody: (status: number) => `服务器返回了 HTTP ${status}，无法播放此源。`,
      tech: '技术细节',
      exit: '退出播放',
    },
    bitmapTitle: '网页播放器不支持此字幕',
    bitmapBody: '此视频包含 PGS / DVD 等位图字幕,网页端暂不解码,请用桌面客户端打开。',
    trackBody: '浏览器和 WASM 软解都没法处理这个轨道,请用桌面客户端打开同一条流链接。',
    clients: {
      infuse: { title: 'Infuse', subtitle: 'iOS / macOS / tvOS' },
      potplayer: { title: 'PotPlayer', subtitle: 'Windows' },
      nplayer: { title: 'nPlayer', subtitle: 'iOS / Android' },
      vlc: { title: 'VLC', subtitle: '跨平台' },
    },
  },
  toast: {
    switchedSoft: '硬解失败,切换软解',
    hdrNative: '片源是 HDR,已交给浏览器原生解码以保留亮度',
    noMse: '这个浏览器不支持原生解码通道(MSE)',
    noWasm: '这个浏览器不支持 WebAssembly 解码,只能走原生通道',
    trackSwitchFailed: '切换音轨失败:',
    audioUndecodable: '这条音轨的编码网页端无法解码,已保持当前音轨',
    frameStepUnsupported: 'HDR 片源走浏览器原生解码通道以保留亮度,该通道不支持逐帧步进',
  },
  stages: {
    openFile: '正在打开源',
    analyzeFile: '正在分析容器',
    loadVideoDecoder: '正在加载视频解码器',
    loadAudioDecoder: '正在加载音频解码器',
    slowNetwork: '网速较慢,仍在读取',
    ready: '已就绪',
    failed: '加载失败',
  },
  hud: {
    buffering: '缓冲中…',
    reconnecting: 'Reconnecting',
    reconnectingHint: '正在恢复播放',
    lock: '锁定播放器,防止误触',
    unlock: '解锁',
    unlockLabel: '解锁播放器',
    showStats: '显示统计',
    hideStats: '隐藏统计',
    resetDelay: '重置字幕延迟',
    exitPip: '退出小窗',
    pipPlaying: '正在小窗播放',
    pipBack: '点击回到这里播放',
    pipReturn: '回到页面播放',
    networkTitle: '播放中断',
    networkBody: '网络连接出现问题，暂停后恢复播放可能导致此错误。',
    live: '直播',
    liveNote: '实时流',
    size: { default: '默认', small: '小', medium: '中', large: '大' },
    preplay: {
      back: '返回', start: '开始播放', resume: '继续播放', fromStart: '从头播放',
      resumeFrom: (time: string) => `从 ${time} 继续`, movie: '电影', episode: '剧集',
    },
    sessionInvalid: { title: '播放会话已失效', body: '请回到详情页重新选择资源和线路。', home: '返回首页' },
    segments: { source: '源', network: '网络', demux: '解封装', decode: '解码', render: '渲染', display: '显示', detail: '明细' },
    facts: {
      container: (format: string) => `${format} 容器`,
      tracks: (total, video, audio, subtitle) => `${total} 条轨道 · 视频 ${video} · 音频 ${audio} · 字幕 ${subtitle}`,
      attachments: (count: number) => `${count} 个`,
      playing: (video, audio) => (audio ? `正在播放 ${video} + ${audio}` : `正在播放 ${video}`),
      realtime: '实时',
      speed: (ratio: string) => `${ratio} 速度`,
      unsupportedHidden: '部分轨道的编码网页端无法解码,已从菜单隐藏',
    },
  },
  progress: '进度',
};

const en: PlayerCopy = {
  ...zh,
  back: 'Back',
  exit: 'Exit playback',
  preparing: 'Preparing playback',
  preparingHint: 'This stream is being decoded in pure WASM, one moment.',
  preparingDecoder: 'First play downloads the decoder (about 2–4 MB); cached afterwards for instant start.',
  startPlay: 'Start playback',
  resumePlay: 'Resume playback',
  play: 'Play (Space)',
  pause: 'Pause (Space)',
  back10: 'Back 10 seconds',
  forward10: 'Forward 10 seconds',
  mute: 'Mute (M)',
  unmute: 'Unmute (M)',
  volume: 'Volume',
  fullscreen: 'Fullscreen (F)',
  exitFullscreen: 'Exit fullscreen (F)',
  pip: 'Picture in picture',
  pipBlocked: 'Picture in picture was blocked by the browser',
  screenshot: 'Screenshot',
  more: 'More',
  speed: 'Speed',
  fastForward2x: '2× fast forward',
  subtitleDelay: 'Subtitle delay',
  subtitleEarlier: 'Subtitles 100ms earlier (Ctrl -)',
  subtitleLater: 'Subtitles 100ms later (Ctrl +)',
  subtitleOff: 'Subtitles off',
  fontSize: 'Font size',
  fontSizeAuto: 'Use the subtitle file’s own size',
  tracks: {
    video: 'Video', audio: 'Audio', subtitle: 'Subtitles', attachment: 'Attachments', other: 'Other', videoTrack: 'Video track',
    external: 'External', embedded: 'Embedded', default: 'Default', none: 'None', unknownCodec: 'Unknown codec',
    unspecified: 'Unspecified', multiLang: 'Multi-language', otherLang: 'Other languages', noLang: 'No language',
    mandarin: 'Mandarin', cantonese: 'Cantonese', simplified: 'Simplified Chinese', traditional: 'Traditional Chinese',
  },
  diag: {
    title: 'Technical details', close: 'Close diagnostics', pipeline: 'Playback pipeline', render: 'Render',
    renderNative: 'Browser native video path', renderSelf: 'Player-rendered canvas',
    hdr: 'HDR handled by browser and display', hdrBrowser: 'Browser native decode',
    hdrNote: 'Actual screen brightness still depends on your browser and display; if the picture looks grey or dim, prefer an HDR-capable client.',
    sdr: 'SDR presentation', colorTag: 'Colour tagging', colorTagFixed: 'Colour tags patched',
    colorTagValue: 'BT.2020 + PQ (Dolby P8.1 base layer)', subtitleRender: 'Subtitle rendering',
    routeReason: 'Routing reason', rawLog: 'Raw log', notes: ' need attention', notesSuffix: ' need attention',
    chainOk: 'Pipeline healthy', dolbySource: 'Dolby Vision source', closeHint: 'Dismiss',
    video: 'Video', audio: 'Audio', network: 'Network', jitter: 'Network jitter', realtime: ' · realtime ',
    hardDecode: 'HW', hardware: 'Hardware decode', native: 'Browser native decode', software: 'Software decode',
    sourceFps: 'Source fps', audioDecodeCost: 'Audio decode cost', pixelFormat: 'Pixel format',
    threads: 'Threads', threadsOff: 'Off (main thread)', threadsOn: 'Enabled', keyframeInterval: 'Keyframe interval',
    decode: 'decode', undecodable: 'undecodable',
    undecodableSuffix: ' · undecodable',
    routeNative: 'Handed to the browser’s native decode path',
    dvUnplayableReason: 'Dolby Vision cannot be colour-managed correctly in the browser',
    dvContainerBlocked: 'libmedia: this source’s container is tagged Dolby Vision Profile 5/7; the browser cannot restore its colours, please use a desktop client',
    notices: {
      dolbyVision: {
        title: 'Dolby Vision source',
        body: 'The web player runs this through the HDR10 compatibility layer, so the colour and brightness of Dolby Vision cannot be guaranteed on your device. If the picture looks grey, shifted or dim, prefer a Dolby Vision capable client.',
      },
      hdr: {
        title: 'HDR source',
        body: 'The web output is SDR, so even an HDR capable screen cannot show the full brightness range. If the picture looks grey or dim, prefer an HDR capable client.',
      },
    },
    decodeBehind: (decoded, source) => `Decoding only reaches ${decoded} and cannot keep up with the source's ${source}, so the picture will stutter.`,
    decodeBehindAdvice: 'This source exceeds what this device can decode in the browser, prefer a desktop client.',
    sdrFallback: (tag) => `The source is ${tag} but this path renders it itself, so only SDR can be output - the picture will look grey and dim.`,
    sdrFallbackAdvice: (reason) => `Reason: ${reason}.`,
    sdrFallbackBoundary: 'This is the boundary of the web path, not a problem with the source.',
    sourceTag: (tag) => `Source ${tag}`,
    sourceSdr: 'Source SDR',
    attachments: 'Embedded attachments',
  },
  errors: {
    expiredTitle: 'The playback link has expired, reopen it from the title page.',
    expiredBody: 'The file may have been deleted or the link invalidated, please pick it again.',
    sessionTitle: 'Playback session invalid',
    sessionBody: 'The session expired or the token is invalid, please sign in again.',
    serverTitle: 'Service unavailable',
    serverBody: 'The server hit a temporary error, retry later or pick another source.',
    rateLimitTitle: 'Server is rate limiting, retry in a moment.',
    rateLimitBody: 'Server is rate limiting, retry in a moment.',
    unsupportedTitle: 'The web player cannot play this source',
    unsupportedBody: 'This source exceeds what this device can decode in the browser, prefer a desktop client.',
    interruptedTitle: 'Playback interrupted',
    interruptedBody: 'The player needs to reload',
    retry: 'Retry', backToDetail: 'Back', reload: 'Reload', backToPage: 'Back to page playback',
    corsTitle: 'The origin does not allow cross-origin access',
    corsBodyPrefix: 'The origin sends no ',
    corsHead: 'Access-Control-Allow-Origin',
    corsBodyMid: ' header,',
    corsBodyTail: 'so the browser cannot fetch the byte stream. Desktop clients are not bound by CORS and can open it directly.',
    audioUnsupportedTitle: 'The web player cannot decode this audio track',
    audioOnlyPrefix: 'This file only carries ',
    audioOnlyMid: ' audio tracks;',
    audioOnlyNoDecoder: 'the browser has no decoder for them and playback would be silent. Open it in a client instead,',
    audioOnlySee: 'see ',
    audioOnlyEnd: ' for the setup.',
    docsLink: 'Docs · Configure a client',
    docsHref: '/docs',
    http: {
      needLogin: { title: 'Sign in required', body: 'The session expired or the token is invalid, please sign in again.' },
      forbidden: { title: 'No access', body: 'This source is not open to the current account, or the link was revoked.' },
      notFound: { title: 'Video missing', body: 'The file may have been deleted or the link invalidated, please pick it again.' },
      expired: { title: 'Link expired', body: 'The playback link has expired, reopen it from the title page.' },
      rate: { title: 'Too many requests', body: 'The server is rate limiting, retry in a moment.' },
      server: { title: 'Service unavailable', body: 'The server hit a temporary error, retry later or pick another source.' },
      genericTitle: 'Failed to load',
      genericBody: (status: number) => `The server returned HTTP ${status}; this source cannot be played.`,
      tech: 'Technical details',
      exit: 'Exit playback',
    },
    bitmapTitle: 'The web player cannot render these subtitles',
    bitmapBody: 'This video carries PGS / DVD bitmap subtitles, which the web player does not decode. Please open it in a desktop client.',
    trackBody: 'Neither the browser nor the WASM decoder can handle this track. Please open the same stream link in a desktop client.',
    clients: {
      infuse: { title: 'Infuse', subtitle: 'iOS / macOS / tvOS' },
      potplayer: { title: 'PotPlayer', subtitle: 'Windows' },
      nplayer: { title: 'nPlayer', subtitle: 'iOS / Android' },
      vlc: { title: 'VLC', subtitle: 'Cross-platform' },
    },
  },
  toast: {
    switchedSoft: 'Hardware decode failed, switched to software',
    hdrNative: 'HDR source handed to the browser’s native decoder to keep brightness',
    noMse: 'This browser lacks the native decode path (MSE)',
    noWasm: 'This browser lacks WebAssembly decoding, native path only',
    trackSwitchFailed: 'Audio track switch failed:',
    audioUndecodable: 'This track’s codec cannot be decoded in the browser, keeping the current track',
    frameStepUnsupported: 'HDR sources use the browser’s native path, which does not support frame stepping',
  },
  stages: {
    openFile: 'Opening source',
    analyzeFile: 'Analyzing container',
    loadVideoDecoder: 'Loading video decoder',
    loadAudioDecoder: 'Loading audio decoder',
    slowNetwork: 'Slow network, still reading',
    ready: 'Ready',
    failed: 'Load failed',
  },
  hud: {
    buffering: 'Buffering…',
    reconnecting: 'Reconnecting',
    reconnectingHint: 'Resuming playback',
    lock: 'Lock the player to avoid accidental taps',
    unlock: 'Unlock',
    unlockLabel: 'Unlock the player',
    showStats: 'Show stats',
    hideStats: 'Hide stats',
    resetDelay: 'Reset subtitle delay',
    exitPip: 'Exit picture-in-picture',
    pipPlaying: 'Playing in the mini window',
    pipBack: 'Tap to come back here',
    pipReturn: 'Back to page playback',
    networkTitle: 'Playback interrupted',
    networkBody: 'A network problem occurred; resuming after a pause can trigger this error.',
    live: 'Live',
    liveNote: 'Realtime stream',
    size: { default: 'Default', small: 'Small', medium: 'Medium', large: 'Large' },
    preplay: {
      back: 'Back', start: 'Start playback', resume: 'Resume', fromStart: 'Play from start',
      resumeFrom: (time: string) => `Resume from ${time}`, movie: 'Movie', episode: 'Episode',
    },
    sessionInvalid: { title: 'Playback session expired', body: 'Go back to the detail page and pick a resource and line again.', home: 'Back to home' },
    segments: { source: 'Source', network: 'Network', demux: 'Demux', decode: 'Decode', render: 'Render', display: 'Display', detail: 'Details' },
    facts: {
      container: (format: string) => `${format} container`,
      tracks: (total, video, audio, subtitle) => `${total} tracks · video ${video} · audio ${audio} · subtitle ${subtitle}`,
      attachments: (count: number) => `${count}`,
      playing: (video, audio) => (audio ? `Playing ${video} + ${audio}` : `Playing ${video}`),
      realtime: 'realtime',
      speed: (ratio: string) => `${ratio} speed`,
      unsupportedHidden: 'Some tracks use codecs the web cannot decode and were hidden from the menu',
    },
  },
  progress: 'Progress',
};

const ko: PlayerCopy = {
  ...en,
  back: '뒤로',
  exit: '재생 종료',
  preparing: '재생 준비 중',
  preparingHint: '이 스트림은 순수 WASM 소프트웨어 디코딩 중입니다, 잠시만 기다려 주세요.',
  preparingDecoder: '첫 재생 시 디코더를 다운로드합니다(약 2–4 MB), 이후에는 즉시 시작됩니다.',
  startPlay: '재생 시작',
  resumePlay: '이어서 재생',
  play: '재생 (스페이스)',
  pause: '일시정지 (스페이스)',
  back10: '10초 뒤로',
  forward10: '10초 앞으로',
  mute: '음소거 (M)',
  unmute: '음소거 해제 (M)',
  volume: '볼륨',
  fullscreen: '전체 화면 (F)',
  exitFullscreen: '전체 화면 종료 (F)',
  pip: '픽처 인 픽처',
  pipBlocked: '픽처 인 픽처가 브라우저에 의해 차단되었습니다',
  screenshot: '캡처',
  more: '더보기',
  speed: '배속',
  fastForward2x: '2× 배속 중',
  subtitleDelay: '자막 지연',
  subtitleEarlier: '자막 100ms 앞당김 (Ctrl -)',
  subtitleLater: '자막 100ms 늦춤 (Ctrl +)',
  subtitleOff: '자막 끄기',
  fontSize: '글자 크기',
  fontSizeAuto: '자막 파일의 크기 사용',
  tracks: { ...en.tracks, video: '비디오', audio: '오디오', subtitle: '자막', attachment: '첨부', other: '기타', videoTrack: '비디오 트랙', external: '외부', embedded: '내장', default: '기본', none: '없음', unknownCodec: '알 수 없는 코덱', unspecified: '미지정', multiLang: '다국어', otherLang: '기타 언어', noLang: '언어 없음', mandarin: '중국어(표준)', cantonese: '광둥어', simplified: '간체 중국어', traditional: '번체 중국어' },
  diag: { ...en.diag, title: '기술 세부 정보', close: '진단 패널 닫기', pipeline: '재생 경로', render: '렌더링', renderNative: '브라우저 네이티브 영상', renderSelf: '플레이어 자체 렌더링', hdr: 'HDR은 브라우저와 디스플레이가 처리', hdrBrowser: '브라우저 네이티브 디코딩', hdrNote: '실제 화면 밝기는 브라우저와 디스플레이에 따라 달라집니다. 화면이 회색이거나 어두우면 HDR 지원 클라이언트를 사용하세요.', sdr: 'SDR 표시', colorTag: '색상 태그', colorTagFixed: '색상 태그 보정됨', colorTagValue: 'BT.2020 + PQ (Dolby P8.1 베이스 레이어)', subtitleRender: '자막 렌더링', routeReason: '라우팅 사유', rawLog: '원본 로그', notes: ' 주의 필요', notesSuffix: ' 주의 필요', chainOk: '경로 정상', dolbySource: 'Dolby Vision 소스', closeHint: '닫기', video: '비디오', audio: '오디오', network: '네트워크', jitter: '네트워크 지터', realtime: ' · 실시간 ', hardDecode: 'HW', hardware: '하드웨어 디코딩', native: '브라우저 네이티브 디코딩', software: '소프트웨어 디코딩', sourceFps: '원본 fps', audioDecodeCost: '오디오 디코딩 비용', pixelFormat: '픽셀 포맷', threads: '멀티스레드', threadsOff: '비활성(메인 스레드)', threadsOn: '활성', keyframeInterval: '키레임 간격', decode: '디코딩', undecodable: '디코딩 불가', undecodableSuffix: ' · 디코딩 불가', routeNative: '브라우저 네이티브 디코딩 경로로 전달되었습니다', dvUnplayableReason: '돌비 비전 소스는 브라우저에서 색을 올바르게 복원할 수 없습니다', dvContainerBlocked: 'libmedia: 이 소스의 컨테이너는 돌비 비전 Profile 5/7로 표시됩니다. 브라우저에서는 색을 복원할 수 없으니 데스크톱 클라이언트를 사용하세요', sdrFallbackBoundary: '이것은 웹 경로의 한계이며 소스 자체의 문제는 아닙니다.' },
  errors: { ...en.errors, expiredTitle: '재생 링크가 만료되었습니다, 작품 페이지에서 다시 열어 주세요.', expiredBody: '파일이 삭제되었거나 링크가 무효화되었을 수 있습니다, 다시 선택해 주세요.', sessionTitle: '재생 세션이 만료되었습니다', sessionBody: '세션이 만료되었거나 토이 유효하지 않습니다, 다시 로그인해 주세요.', serverTitle: '서비스를 사용할 수 없습니다', serverBody: '서버에 일시적인 오류가 발생했습니다, 나중에 다시 시도하거나 다른 소스를 선택하세요.', rateLimitTitle: '서버 속도 제한 중입니다, 잠시 후 다시 시도하세요.', rateLimitBody: '서버 속도 제한 중입니다, 잠시 후 다시 시도하세요.', unsupportedTitle: '웹 플레이어에서 이 소스를 재생할 수 없습니다', unsupportedBody: '이 소스는 이 기기의 브라우저 디코딩 능력을 초과합니다, 데스크톱 클라이언트를 사용하세요.', interruptedTitle: '재생 중단', interruptedBody: '플레이어를 다시 불러와야 합니다', retry: '재시도', backToDetail: '뒤로', reload: '다시 불러오기', backToPage: '페이지 재생으로', corsTitle: '원본 서버가 교차 출처 접근을 허용하지 않습니다', corsBodyPrefix: '원본 서버에 ', corsBodyMid: ' 헤더가 없어,', corsBodyTail: '브라우저가 바이트 스트림을 가져올 수 없습니다. 데스크톱 클라이언트는 CORS 제약을 받지 않아 바로 열 수 있습니다.', audioUnsupportedTitle: '웹 플레이어에서 이 오디오 트랙을 디코딩할 수 없습니다', audioOnlyPrefix: '이 파일에는 ', audioOnlyMid: ' 코덱의 오디오 트랙만 있어,', audioOnlyNoDecoder: '브라우저에 디코더가 없어 소리가 나지 않습니다. 클라이언트로 열어 주세요,', audioOnlySee: '설정 방법은 ', audioOnlyEnd: ' 참고.', docsLink: '문서 · 클라이언트 설정', http: { ...en.errors.http, tech: '기술 세부 정보', exit: '재생 종료' } },
  toast: { ...en.toast, switchedSoft: '하드웨어 디코딩 실패, 소프트웨어로 전환', hdrNative: 'HDR 소스는 밝기 유지를 위해 브라우저 네이티브 디코더로 전달되었습니다', noMse: '이 브라우저는 네이티브 디코딩 경로(MSE)를 지원하지 않습니다', noWasm: '이 브라우저는 WebAssembly 디코딩을 지원하지 않습니다', trackSwitchFailed: '오디오 트랙 전환 실패:', audioUndecodable: '이 트랙의 코덱은 브라우저에서 디코딩할 수 없습니다, 현재 트랙 유지', frameStepUnsupported: 'HDR 소스는 브라우저 네이티브 경로를 사용하며 프레임 스텝을 지원하지 않습니다' },
  stages: { openFile: '소스 여는 중', analyzeFile: '컨테이너 분석 중', loadVideoDecoder: '비디오 디코더 로드 중', loadAudioDecoder: '오디오 디코더 로드 중', slowNetwork: '네트워크가 느려 계속 읽는 중', ready: '준비 완료', failed: '로드 실패' },
  hud: {
    buffering: '버퍼링…',
    reconnecting: 'Reconnecting',
    reconnectingHint: '재생을 복구하는 중',
    lock: '실수 터치를 막으려면 플레이어를 잠그세요',
    unlock: '잠금 해제',
    unlockLabel: '플레이어 잠금 해제',
    showStats: '통계 표시',
    hideStats: '통계 숨기기',
    resetDelay: '자막 지연 초기화',
    exitPip: '미니 윈도우 종료',
    pipPlaying: '미니 윈도우에서 재생 중',
    pipBack: '여기로 돌아오려면 탭하세요',
    pipReturn: '페이지 재생으로 돌아가기',
    networkTitle: '재생 중단',
    networkBody: '네트워크에 문제가 생겼습니다. 일시정지 후 다시 재생하면 이 오류가 발생할 수 있습니다.',
    live: '라이브',
    liveNote: '실시간 스트림',
    size: { default: '기본', small: '작게', medium: '중간', large: '크게' },
    preplay: {
      back: '뒤로', start: '재생 시작', resume: '이어서 재생', fromStart: '처음부터 재생',
      resumeFrom: (time: string) => `${time}부터 이어서`, movie: '영화', episode: '에피소드',
    },
    sessionInvalid: { title: '재생 세션이 만료되었습니다', body: '상세 페이지로 돌아가 리소스와 회선을 다시 선택하세요.', home: '홈으로' },
    segments: { source: '소스', network: '네트워크', demux: '디먹스', decode: '디코딩', render: '렌더링', display: '표시', detail: '상세' },
    facts: {
      container: (format: string) => `${format} 컨테이너`,
      tracks: (total, video, audio, subtitle) => `트랙 ${total}개 · 비디오 ${video} · 오디오 ${audio} · 자막 ${subtitle}`,
      attachments: (count: number) => `${count}개`,
      playing: (video, audio) => (audio ? `${video} + ${audio} 재생 중` : `${video} 재생 중`),
      realtime: '실시간',
      speed: (ratio: string) => `${ratio} 속도`,
      unsupportedHidden: '일부 트랙은 웹에서 디코딩할 수 없는 코덱이라 메뉴에서 숨겼습니다',
    },
  },
  progress: '진행',
};

const ja: PlayerCopy = {
  ...en,
  back: '戻る',
  exit: '再生を終了',
  preparing: '再生を準備中',
  preparingHint: 'このストリームは純 WASM ソフトデコード中です、少々お待ちください。',
  preparingDecoder: '初回再生時にデコーダをダウンロードします(約 2–4 MB)、以降は 즉시開始されます。',
  startPlay: '再生開始',
  resumePlay: '続きから再生',
  play: '再生 (スペース)',
  pause: '一時停止 (スペース)',
  back10: '10秒戻る',
  forward10: '10秒進む',
  mute: 'ミュート (M)',
  unmute: 'ミュート解除 (M)',
  volume: '音量',
  fullscreen: 'フルスクリーン (F)',
  exitFullscreen: 'フルスクリーン終了 (F)',
  pip: 'ピクチャーインピクチャー',
  pipBlocked: 'ピクチャーインピクチャーがブラウザにブロックされました',
  screenshot: 'スクリーンショット',
  more: 'その他',
  speed: '再生速度',
  fastForward2x: '2× 早送り中',
  subtitleDelay: '字幕遅延',
  subtitleEarlier: '字幕を100ms早く (Ctrl -)',
  subtitleLater: '字幕を100ms遅く (Ctrl +)',
  subtitleOff: '字幕オフ',
  fontSize: '文字サイズ',
  fontSizeAuto: '字幕ファイル自身のサイズを使用',
  tracks: { ...en.tracks, video: 'ビデオ', audio: '音声', subtitle: '字幕', attachment: '添付', other: 'その他', videoTrack: 'ビデオトラック', external: '外部', embedded: '内蔵', default: '既定', none: 'なし', unknownCodec: '不明なコーデック', unspecified: '未指定', multiLang: '多言語', otherLang: 'その他の言語', noLang: '言語なし', mandarin: '中国語(標準)', cantonese: '広東語', simplified: '簡体字中国語', traditional: '繁体字中国語' },
  diag: { ...en.diag, title: '技術詳細', close: '診断パネルを閉じる', pipeline: '再生パイプライン', render: 'レンダリング', renderNative: 'ブラウザネイティブ映像', renderSelf: 'プレイヤー描画キャンバス', hdr: 'HDR はブラウザとディスプレイが処理', hdrBrowser: 'ブラウザネイティブデコード', hdrNote: '実際の画面輝度はブラウザとディスプレイに依存します。画面が灰色または暗い場合は HDR 対応クライアントをご利用ください。', sdr: 'SDR 表示', colorTag: 'カラータグ', colorTagFixed: 'カラータグ補完済み', colorTagValue: 'BT.2020 + PQ (Dolby P8.1 ベースレイヤー)', subtitleRender: '字幕レンダリング', routeReason: 'ルーティング理由', rawLog: '生ログ', notes: ' に注意', notesSuffix: ' に注意', chainOk: 'パイプライン正常', dolbySource: 'Dolby Vision ソース', closeHint: '閉じる', video: 'ビデオ', audio: '音声', network: 'ネットワーク', jitter: 'ネットワークジッタ', realtime: ' · リアルタイム ', hardDecode: 'HW', hardware: 'ハードウェアデコード', native: 'ブラウザネイティブデコード', software: 'ソフトウェアデコード', sourceFps: 'ソース fps', audioDecodeCost: '音声デコード負荷', pixelFormat: 'ピクセル形式', threads: 'マルチスレッド', threadsOff: '無効(メインスレッド)', threadsOn: '有効', keyframeInterval: 'キーフレーム間隔', decode: 'デコード', undecodable: 'デコード不可', undecodableSuffix: ' · デコード不可', routeNative: 'ブラウザのネイティブデコード経路に引き渡しました', dvUnplayableReason: 'Dolby Vision ソースはブラウザで色を正しく復元できません', dvContainerBlocked: 'libmedia: このソースのコンテナは Dolby Vision Profile 5/7 を示しています。ブラウザでは色を復元できないためデスクトップクライアントをご利用ください', sdrFallbackBoundary: 'これはウェブ経路の限界であり、ソース自体の問題ではありません。' },
  errors: { ...en.errors, expiredTitle: '再生リンクの有効期限が切れました、作品ページから開き直してください。', expiredBody: 'ファイルが削除されたかリンクが無効化された可能性があります、選び直してください。', sessionTitle: '再生セッションが無効です', sessionBody: 'セッションの有効期限切れまたはトークンが無効です、再ログインしてください。', serverTitle: 'サービスを利用できません', serverBody: 'サーバーで一時的なエラーが発生しました、後で再試行するか別のソースを選択してください。', rateLimitTitle: 'サーバーがレート制限中です、しばらくしてから再試行してください。', rateLimitBody: 'サーバーがレート制限中です、しばらくしてから再試行してください。', unsupportedTitle: 'ウェブプレイヤーではこのソースを再生できません', unsupportedBody: 'このソースはこのデバイスのブラウザデコード能力を超えています、デスクトップクライアントをご利用ください。', interruptedTitle: '再生が中断されました', interruptedBody: 'プレイヤーの再読み込みが必要です', retry: '再試行', backToDetail: '戻る', reload: '再読み込み', backToPage: 'ページ再生へ', corsTitle: '配信元がクロスオリジンアクセスを許可していません', corsBodyPrefix: '配信元に ', corsBodyMid: ' ヘッダーがないため、', corsBodyTail: 'ブラウザはバイトストリームを取得できません。デスクトップクライアントは CORS の制約を受けないので直接開けます。', audioUnsupportedTitle: 'ウェブプレイヤーではこの音声トラックをデコードできません', audioOnlyPrefix: 'このファイルには ', audioOnlyMid: ' コーデックの音声トラックしかなく、', audioOnlyNoDecoder: 'ブラウザに対応デコーダがないため無音になります。クライアントで開いてください。', audioOnlySee: '設定方法は ', audioOnlyEnd: ' を参照。', docsLink: 'ドキュメント · クライアント設定', http: { ...en.errors.http, tech: '技術詳細', exit: '再生を終了' } },
  toast: { ...en.toast, switchedSoft: 'ハードウェアデコード失敗、ソフトウェアへ切替', hdrNative: 'HDR ソースは輝度保持のためブラウザネイティブデコーダへ渡されました', noMse: 'このブラウザはネイティブデコードパス(MSE)に対応していません', noWasm: 'このブラウザは WebAssembly デコードに対応していません', trackSwitchFailed: '音声トラック切替失敗:', audioUndecodable: 'このトラックのコーデックはブラウザでデコードできません、現在のトラックを維持', frameStepUnsupported: 'HDR ソースはブラウザネイティブパスを使用するためフレームステップ非対応です' },
  stages: { openFile: 'ソースを開いています', analyzeFile: 'コンテナを解析中', loadVideoDecoder: 'ビデオデコーダをロード中', loadAudioDecoder: 'オーディオデコーダをロード中', slowNetwork: '回線が遅く、読み込み継続中', ready: '準備完了', failed: '読み込み失敗' },
  hud: {
    buffering: 'バッファリング…',
    reconnecting: 'Reconnecting',
    reconnectingHint: '再生を復旧しています',
    lock: '誤タップ防止のためプレーヤーをロック',
    unlock: 'ロック解除',
    unlockLabel: 'プレーヤーのロック解除',
    showStats: '統計を表示',
    hideStats: '統計を非表示',
    resetDelay: '字幕遅延をリセット',
    exitPip: 'ミニウィンドウを終了',
    pipPlaying: 'ミニウィンドウで再生中',
    pipBack: 'ここに戻るにはタップ',
    pipReturn: 'ページ再生に戻る',
    networkTitle: '再生が中断されました',
    networkBody: 'ネットワークに問題が発生しました。一時停止後の復帰でこのエラーが起きることがあります。',
    live: 'ライブ',
    liveNote: 'リアルタイム配信',
    size: { default: 'デフォルト', small: '小', medium: '中', large: '大' },
    preplay: {
      back: '戻る', start: '再生を開始', resume: '続きを再生', fromStart: '最初から再生',
      resumeFrom: (time: string) => `${time} から続きを再生`, movie: '映画', episode: 'エピソード',
    },
    sessionInvalid: { title: '再生セッションが無効です', body: '詳細ページに戻り、リソースと回線を選び直してください。', home: 'ホームへ' },
    segments: { source: 'ソース', network: 'ネットワーク', demux: 'デマルチプレクス', decode: 'デコード', render: 'レンダリング', display: '表示', detail: '詳細' },
    facts: {
      container: (format: string) => `${format} コンテナ`,
      tracks: (total, video, audio, subtitle) => `トラック ${total} 本 · ビデオ ${video} · オーディオ ${audio} · 字幕 ${subtitle}`,
      attachments: (count: number) => `${count} 個`,
      playing: (video, audio) => (audio ? `${video} + ${audio} を再生中` : `${video} を再生中`),
      realtime: 'リアルタイム',
      speed: (ratio: string) => `${ratio} 速度`,
      unsupportedHidden: '一部のトラックはウェブでデコードできないコーデックのためメニューから隠しました',
    },
  },
  progress: '進行',
};

const zhTW: PlayerCopy = {
  ...zh,
  back: '返回',
  exit: '結束播放',
  preparing: '準備播放',
  preparingHint: '正在用純 WASM 軟解碼這條流,稍候片刻。',
  preparingDecoder: '首次播放需要下載解碼器(約 2–4 MB),快取後下次秒開。',
  startPlay: '開始播放',
  resumePlay: '繼續播放',
  play: '播放 (空白鍵)',
  pause: '暫停 (空白鍵)',
  back10: '後退 10 秒',
  forward10: '前進 10 秒',
  mute: '靜音 (M)',
  unmute: '取消靜音 (M)',
  volume: '音量',
  fullscreen: '全螢幕 (F)',
  exitFullscreen: '退出全螢幕 (F)',
  pip: '子母畫面',
  pipBlocked: '子母畫面打不開,可能被瀏覽器擋下了',
  screenshot: '截圖',
  more: '更多',
  speed: '倍速',
  fastForward2x: '2× 快轉中',
  subtitleDelay: '字幕延遲',
  subtitleEarlier: '字幕提前 100ms (Ctrl -)',
  subtitleLater: '字幕延後 100ms (Ctrl +)',
  subtitleOff: '關閉字幕',
  fontSize: '字級',
  fontSizeAuto: '依字幕檔自己的字級顯示',
  tracks: { ...zh.tracks, external: '外掛', embedded: '內嵌附件', default: '預設', none: '無', unknownCodec: '未知編碼', unspecified: '未指定', multiLang: '多語種', otherLang: '其他語種', noLang: '無語言內容', mandarin: '國語', cantonese: '粵語', simplified: '簡體中文', traditional: '繁體中文' },
  diag: { ...zh.diag, title: '技術細節', close: '關閉診斷面板', pipeline: '播放鏈路', render: '渲染', renderNative: '瀏覽器原生畫面通道', renderSelf: '播放器自繪畫面', hdr: 'HDR 交由瀏覽器與顯示器處理', hdrBrowser: '瀏覽器原生解碼', hdrNote: '能否真正啟動螢幕亮度仍取決於你的瀏覽器與顯示器;畫面仍偏灰或過暗時,建議改用支援 HDR 的客戶端。', sdr: 'SDR 呈現', colorTag: '色彩標註', colorTagFixed: '已補色彩標註', colorTagValue: 'BT.2020 + PQ(杜比 P8.1 基礎層的定義)', subtitleRender: '字幕渲染', routeReason: '選路原因', rawLog: '原始日誌', notes: ' 處需要注意', notesSuffix: ' 處需要注意', chainOk: '鏈路正常', dolbySource: '杜比視界片源', closeHint: '關閉提示', video: '視訊', audio: '音訊', network: '網路', jitter: '網路抖動', realtime: ' · 即時 ', hardDecode: '硬解', hardware: '硬體解碼', native: '瀏覽器原生解碼', software: '軟體解碼', sourceFps: '源幀率', audioDecodeCost: '音訊解碼開銷', pixelFormat: '像素格式', threads: '多執行緒', threadsOff: '未啟用(跑在主執行緒)', threadsOn: '已啟用', keyframeInterval: '關鍵幀間隔', decode: '解碼', undecodable: '無法解碼', undecodableSuffix: ' · 無法解碼', routeNative: '已交給瀏覽器原生解碼通道', dvUnplayableReason: '杜比視界片源網頁端無法正確還原顏色', dvContainerBlocked: 'libmedia: 該片源的容器標記指向杜比視界 Profile 5/7,網頁端無法正確還原顏色,請用桌面客戶端播放', sdrFallbackBoundary: '這是網頁端這條路徑的邊界,不是片源的問題。' },
  errors: { ...zh.errors, expiredTitle: '播放連結已經過期,請返回片源頁面重新打開。', expiredBody: '檔案可能已被刪除或連結已失效,請返回重新選擇。', sessionTitle: '播放工作階段已失效', sessionBody: '工作階段已過期或權杖無效,請重新登入後再試。', serverTitle: '服務暫不可用', serverBody: '服務端臨時出錯,可以稍後重試,或返回換一個源。', rateLimitTitle: '服務端限速中,稍等片刻再重試。', rateLimitBody: '服務端限速中,稍等片刻再重試。', unsupportedTitle: '網頁播放器無法播放此源', unsupportedBody: '這個片源的編碼規格超出了當前裝置在網頁端的解碼能力,建議換用桌面客戶端。', interruptedTitle: '播放中斷', interruptedBody: '播放器需要重新載入', retry: '重試', backToDetail: '返回', reload: '重新載入', backToPage: '回到頁面播放', docsLink: '文件站 · 設定客戶端', corsTitle: '源站未允許跨域訪問', corsBodyPrefix: '源站沒設 ', corsBodyMid: ' 標頭,', corsBodyTail: '網頁 fetch 拉不到位元組流。桌面客戶端不受同源約束,可以直接打開。', audioUnsupportedTitle: '網頁播放器無法解碼此音軌', audioOnlyPrefix: '這個檔案只有 ', audioOnlyMid: ' 編碼的音軌,', audioOnlyNoDecoder: '網頁端沒有對應的解碼器,播出來會沒有聲音。請用客戶端打開,', audioOnlySee: '設定方法見', audioOnlyEnd: '。', http: { ...zh.errors.http, tech: '技術細節', exit: '結束播放' } },
  toast: { ...zh.toast, switchedSoft: '硬解失敗,切換軟解', hdrNative: '片源是 HDR,已交給瀏覽器原生解碼以保留亮度', noMse: '這個瀏覽器不支援原生解碼通道(MSE)', noWasm: '這個瀏覽器不支援 WebAssembly 解碼,只能走原生通道', trackSwitchFailed: '切換音軌失敗:', audioUndecodable: '這條音軌的編碼網頁端無法解碼,已保持當前音軌', frameStepUnsupported: 'HDR 片源走瀏覽器原生解碼通道以保留亮度,該通道不支援逐幀步進' },
  stages: { openFile: '正在打開源', analyzeFile: '正在分析容器', loadVideoDecoder: '正在載入視訊解碼器', loadAudioDecoder: '正在載入音訊解碼器', slowNetwork: '網速較慢,仍在讀取', ready: '已就緒', failed: '載入失敗' },
  hud: {
    buffering: '緩衝中…',
    reconnecting: 'Reconnecting',
    reconnectingHint: '正在恢復播放',
    lock: '鎖定播放器,防止誤觸',
    unlock: '解鎖',
    unlockLabel: '解鎖播放器',
    showStats: '顯示統計',
    hideStats: '隱藏統計',
    resetDelay: '重設字幕延遲',
    exitPip: '退出子母畫面',
    pipPlaying: '正在子母畫面播放',
    pipBack: '點擊回到這裡播放',
    pipReturn: '回到頁面播放',
    networkTitle: '播放中斷',
    networkBody: '網路連線出現問題,暫停後恢復播放可能導致此錯誤。',
    live: '直播',
    liveNote: '即時串流',
    size: { default: '預設', small: '小', medium: '中', large: '大' },
    preplay: {
      back: '返回', start: '開始播放', resume: '繼續播放', fromStart: '從頭播放',
      resumeFrom: (time: string) => `從 ${time} 繼續`, movie: '電影', episode: '劇集',
    },
    sessionInvalid: { title: '播放工作階段已失效', body: '請回到詳情頁重新選擇資源與線路。', home: '返回首頁' },
    segments: { source: '源', network: '網路', demux: '解封裝', decode: '解碼', render: '渲染', display: '顯示', detail: '明細' },
    facts: {
      container: (format: string) => `${format} 容器`,
      tracks: (total, video, audio, subtitle) => `${total} 條軌道 · 視訊 ${video} · 音訊 ${audio} · 字幕 ${subtitle}`,
      attachments: (count: number) => `${count} 個`,
      playing: (video, audio) => (audio ? `正在播放 ${video} + ${audio}` : `正在播放 ${video}`),
      realtime: '即時',
      speed: (ratio: string) => `${ratio} 速度`,
      unsupportedHidden: '部分軌道的編碼網頁端無法解碼,已從選單隱藏',
    },
  },
  progress: '進度',
};

export const playerCopy: Record<Locale, PlayerCopy> = { zh, en, ko, ja, 'zh-TW': zhTW };
