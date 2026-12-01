import type { Locale } from '@/locales/dictionary';
import type { SortKey } from '@/lib/media/types';

export const mediaCopy: Record<Locale, {
  nav: { home: string; discover: string; hot: string; movies: string; series: string; favorites: string; speed: string; mobile: string };
  accountCenter: string;
  mediaService: string;
  account: { trigger: string; backend: string; logout: string };
  access: { eyebrow: string; title: string; description: string; plans: string; back: string };
  library: {
    home: { eyebrow: string; title: string; description: string };
    movies: { eyebrow: string; title: string; description: string };
    series: { eyebrow: string; title: string; description: string };
    favorites: { eyebrow: string; title: string; description: string };
    featured: string; featuredDescription: string; playNow: string; addFavorite: string; removeFavorite: string;
    search: string; play: (title: string) => string; emptyFavoritesTitle: string; emptyFavoritesDescription: string;
    emptySearchTitle: string; emptySearchDescription: string; discover: string; close: string; closeSearch: string; clear: string; chooseRoute: string;
    noRoutes: string; tutorial: string;
    kindMovie: string; kindSeries: string; unknownYear: string; backToTop: string;
    sortMethod: string; sort: Record<SortKey, string>; sortOrderAsc: string; sortOrderDesc: string;
    loadMore: string; loading: string; emptyCollection: string; noCollections: string;
    itemsCount: (count: number) => string; hotBadge: string; hotTitle: string; hotEmpty: string; hotCount: (count: number) => string;
    fav: { loading: string; series: string; movies: string; people: string; emptyMovies: string; emptySeries: string;
      emptyPeople: string; personFav: string; personKind: string; summary: (works: number, persons: number) => string };
    rowFeatured: string; rowContinue: string; rowNextEpisode: string; seeAll: string; heroPrev: string; heroNext: string;
    rowPrev: string; rowNext: string;
    watchedPrefix: string; removeResumeMovie: string; removeResumeSeries: (title: string) => string;
    searchGuess: string; searching: string; searchResults: (count: number) => string; searchEmpty: (query: string) => string;
    searchFailed: string; searchRetry: string;
    detail: {
      eyebrowMovie: string; eyebrowSeries: string; back: string; seasonsCount: (count: number) => string;
      expand: string; collapse: string; chooseSource: string; playNow: string; resumePrefix: string;
      playNext: string; addFavorite: string; removeFavorite: string; favorited: string;
      watched: string; watching: string; removeAll: string; removeAllSeason: string; watchHistory: string;
      resumePill: (season: number, episode: number, title: string) => string;
      credits: string; creditsCount: (count: number) => string; director: string; castIn: (character: string) => string;
      actor: string; notFound: string; backHome: string; posterAlt: (title: string) => string;
    };
    episodes: {
      title: string; seasonsCount: (count: number) => string; loading: string; seasonLabel: (n: number) => string;
      noEpisodes: string; episodeFallback: (n: number) => string; watchedLabel: string; watchedPct: (pct: number) => string;
      markWatched: string; removeRecord: string; versions: (count: number) => string; asc: string; desc: string;
      scrollLeft: string; scrollRight: string; stillAlt: (title: string) => string;
    };
    person: {
      eyebrow: string; worksCount: (count: number) => string; worksLead: string; worksTrail: string;
      works: string; worksUnit: (count: number) => string;
      notFound: string; noWorks: string; loadFailed: string; back: string; avatarAlt: (name: string) => string;
    };
    collection: { eyebrow: string; fallbackName: string; notFound: string; empty: string };
  };
  /**
   * Upstream's /speed page: a line picker, a size picker, a live area chart and
   * a proxy-rule card. Every string below is user-visible, including the error
   * toasts, so a failure reads the same in all five languages.
   */
  speed: {
    lineLabel: string; selectLine: string; loadingLines: string; fileSize: string; start: string; cancel: string;
    chartEmpty: string; peak: string; realtime: string; downloadRate: string; downloaded: string;
    networkInfo: string; ipLabel: string; regionLabel: string; ispLabel: string; fetching: string;
    showFull: string; hideInfo: string; proxyRulesTitle: string; hintMainland: string; hintInternational: string;
    proxyRules: string; directRules: string; clickToCopyRules: string; rulesCopied: string; copyFailed: string;
    loginTitle: string; loginDescription: string; subscriptionInvalid: string;
    errLineList: string; errLineInfo: string; errLineResolve: string; errNetworkInfo: string; errAuth: string;
    errLineOrTraffic: string; errSession: string; errDownload: string; errReport: string; errReportExpired: string;
    errFailed: string; errNoLine: string; errLoginFirst: string; errSubscription: string; errNetwork: string;
    loginFailed: string; resolving: string;
  };
}> = {
  zh: {
    nav: { home: '首页', discover: '发现', hot: '热门', movies: '电影', series: '剧集', favorites: '收藏', speed: '线路测速', mobile: '栏目导航' }, accountCenter: '会员中心', mediaService: '媒体服务',
    account: { trigger: '会员中心', backend: '用户后台', logout: '退出登录' },
    access: { eyebrow: '需要订阅', title: '订阅后即可进入媒体服务', description: '当前账号没有生效中的观影套餐。完成订阅后，媒体入口与线路工具会自动开放。', plans: '查看订阅方案', back: '返回会员中心' },
    library: { home: { eyebrow: '发现内容', title: '发现', description: '继续观看与本周精选' }, movies: { eyebrow: '媒体库', title: '电影', description: '长片、纪录片与院线佳作' }, series: { eyebrow: '媒体库', title: '剧集', description: '正在热播与完整季度' }, favorites: { eyebrow: '我的收藏', title: '收藏', description: '保存在此设备上的个人片单' }, featured: '本周精选', featuredDescription: '穿越寂静星域，在光抵达之前找到失落的信号。', playNow: '立即播放', addFavorite: '收藏', removeFavorite: '已收藏', search: '搜索电影、剧集、人物…', play: (title) => `播放 ${title}`, emptyFavoritesTitle: '收藏夹还是空的', emptyFavoritesDescription: '在电影或剧集页面点按心形按钮即可收藏。', emptySearchTitle: '没有找到相关内容', emptySearchDescription: '换一个关键词再试。', discover: '去发现内容', close: '关闭', closeSearch: '关闭搜索', clear: '清空', chooseRoute: '选择线路', noRoutes: '暂无可用观影线路', tutorial: '查看使用教程',
      kindMovie: '电影', kindSeries: '剧集', unknownYear: '未知年份', backToTop: '回到顶部',
      sortMethod: '排序方式', sort: { release_date: '上映日期', title: '名称', rating: '评分', asset_updated_at: '资源更新', hot: '热度' },
      sortOrderAsc: '当前正序，点击切倒序', sortOrderDesc: '当前倒序，点击切正序',
      loadMore: '加载更多', loading: '加载中', emptyCollection: '这个分类还没有内容', noCollections: '暂无分类',
      itemsCount: (count) => `${count} 部`, hotBadge: '热门', hotTitle: '热播', hotEmpty: '暂无热播内容', hotCount: (count) => `${count} 部影片，展示前 100 部`,
      fav: { loading: '载入中…', series: '剧集', movies: '电影', people: '演职人员', emptyMovies: '还没有收藏的电影', emptySeries: '还没有收藏的剧集', emptyPeople: '还没有收藏的演职人员', personFav: '收藏', personKind: '人物', summary: (works, persons) => `共 ${works} 部影视作品 · ${persons} 位演职人员` },
      rowFeatured: '首页推荐', rowContinue: '继续观看', rowNextEpisode: '下一集', seeAll: '查看全部', heroPrev: '上一个推荐', heroNext: '下一个推荐',
      rowPrev: '上一组', rowNext: '下一组',
      watchedPrefix: '已看', removeResumeMovie: '移除观看记录', removeResumeSeries: (title) => `移除整部《${title}》观看记录`,
      searchGuess: '猜你想看', searching: '搜索中', searchResults: (count) => `找到 ${count} 个结果`, searchEmpty: (query) => `没有找到匹配「${query}」的内容`, searchFailed: '搜索结果加载失败', searchRetry: '重试',
      detail: {
        eyebrowMovie: '电影', eyebrowSeries: '剧集', back: '返回', seasonsCount: (count) => `${count} 季`,
        expand: '展开', collapse: '收起', chooseSource: '选择播放线路', playNow: '立即播放', resumePrefix: '续看',
        playNext: '播放下一集', addFavorite: '加入收藏', removeFavorite: '取消收藏', favorited: '已收藏',
        watched: '已观看', watching: '正在观看', removeAll: '移除整部', removeAllSeason: '移除整季', watchHistory: '观看记录',
        resumePill: (season, episode, title) => `上次看到第 ${season} 季第 ${episode} 集${title ? ` · ${title}` : ''}`,
        credits: '演职人员', creditsCount: (count) => `${count} 位主创`, director: '导演', castIn: (character) => `饰 ${character}`,
        actor: '演员', notFound: '未找到该资源', backHome: '返回首页', posterAlt: (title) => `${title} 海报`,
      },
      episodes: {
        title: '剧集列表', seasonsCount: (count) => `${count} 季`, loading: '加载中', seasonLabel: (n) => `第 ${n} 季`,
        noEpisodes: '当前季度暂无分集', episodeFallback: (n) => `第 ${n} 集`, watchedLabel: '已观看', watchedPct: (pct) => `已看 ${pct}%`,
        markWatched: '标记已观看', removeRecord: '移除观看记录', versions: (count) => `${count} 版本`, asc: '正序', desc: '倒序',
        scrollLeft: '向左', scrollRight: '向右', stillAlt: (title) => `${title} 剧照`,
      },
      person: {
        eyebrow: '演职人员', worksCount: (count) => `共参与 ${count} 部作品`, worksLead: '共参与 ', worksTrail: ' 部作品', works: '参与作品', worksUnit: (count) => `${count} 部`,
        notFound: '未找到这个人物', noWorks: '暂无参与作品', loadFailed: '作品加载失败', back: '返回', avatarAlt: (name) => `${name} 头像`,
      },
      collection: { eyebrow: '媒体库', fallbackName: '合辑', notFound: '找不到该合辑', empty: '这个合辑还没有内容' },
    },
    speed: { lineLabel: '测试线路', selectLine: '选择线路', loadingLines: '正在加载线路', fileSize: '文件大小', start: '开始测速', cancel: '取消', chartEmpty: '开始测速后生成速度曲线', peak: '峰值', realtime: '实时', downloadRate: '下载速率', downloaded: '已下载', networkInfo: '网络信息', ipLabel: 'IP地址', regionLabel: '所在地区', ispLabel: '运营商', fetching: '获取中...', showFull: '点击显示完整信息', hideInfo: '点击隐藏', proxyRulesTitle: '代理规则提示', hintMainland: '当前选择的是大陆相关线路:上方 IP 应显示大陆网络.如果显示国外 IP,通常就是代理规则没有命中.', hintInternational: '当前选择的是国际相关线路:请按下方代理/直连规则分流,测速结果才更接近实际观看体验.', proxyRules: '代理规则（Surge / Clash.Meta）', directRules: '直连规则（Surge / Clash.Meta）', clickToCopyRules: '点击显示并复制规则', rulesCopied: '规则已复制', copyFailed: '复制失败，请手动复制', loginTitle: '登录后开始测速', loginDescription: '请输入你的账户信息。登录后会停留在当前测速页面。', subscriptionInvalid: '订阅不可用，请联系你的服务提供者确认订阅状态。', errLineList: '线路列表加载失败', errLineInfo: '线路信息获取失败', errLineResolve: '线路解析失败', errNetworkInfo: '线路网络信息获取失败', errAuth: '登录已过期，请重新登录', errLineOrTraffic: '当前线路或流量不可用', errSession: '测速会话创建失败', errDownload: '测速下载失败', errReport: '测速上报失败', errReportExpired: '测速上报已失效', errFailed: '测速失败', errNoLine: '请选择一条可用线路', errLoginFirst: '请先登录后再测速', errSubscription: '订阅不可用，暂时无法测速', errNetwork: '网络错误，请稍后重试', loginFailed: '登录失败', resolving: '线路解析中，请稍候' },
  },
  'zh-TW': {
    nav: { home: '首頁', discover: '探索', hot: '熱門', movies: '電影', series: '劇集', favorites: '收藏', speed: '線路測速', mobile: '欄目導覽' }, accountCenter: '會員中心', mediaService: '媒體服務',
    account: { trigger: '會員中心', backend: '使用者後台', logout: '登出' },
    access: { eyebrow: '需要訂閱', title: '訂閱後即可進入媒體服務', description: '目前帳戶沒有生效中的觀影方案。完成訂閱後，媒體入口與線路工具會自動開放。', plans: '查看訂閱方案', back: '返回會員中心' },
    library: { home: { eyebrow: '探索內容', title: '探索', description: '繼續觀看與本週精選' }, movies: { eyebrow: '媒體庫', title: '電影', description: '長片、紀錄片與院線佳作' }, series: { eyebrow: '媒體庫', title: '劇集', description: '熱播內容與完整季度' }, favorites: { eyebrow: '我的收藏', title: '收藏', description: '儲存在此裝置上的個人片單' }, featured: '本週精選', featuredDescription: '穿越寂靜星域，在光抵達之前找到遺失的訊號。', playNow: '立即播放', addFavorite: '收藏', removeFavorite: '已收藏', search: '搜尋電影、劇集、人物…', play: (title) => `播放 ${title}`, emptyFavoritesTitle: '收藏夾還是空的', emptyFavoritesDescription: '在電影或劇集頁面點按愛心按鈕即可收藏。', emptySearchTitle: '沒有找到相關內容', emptySearchDescription: '換一個關鍵字再試。', discover: '去探索內容', close: '關閉', closeSearch: '關閉搜尋', clear: '清空', chooseRoute: '選擇線路', noRoutes: '暫無可用觀影線路', tutorial: '查看使用教學',
      kindMovie: '電影', kindSeries: '劇集', unknownYear: '未知年份', backToTop: '回到頂部',
      sortMethod: '排序方式', sort: { release_date: '上映日期', title: '名稱', rating: '評分', asset_updated_at: '資源更新', hot: '熱度' },
      sortOrderAsc: '目前正序，點擊切倒序', sortOrderDesc: '目前倒序，點擊切正序',
      loadMore: '載入更多', loading: '載入中', emptyCollection: '這個分類還沒有內容', noCollections: '暫無分類',
      itemsCount: (count) => `${count} 部`, hotBadge: '熱門', hotTitle: '熱播', hotEmpty: '暫無熱播內容', hotCount: (count) => `${count} 部影片，展示前 100 部`,
      fav: { loading: '載入中…', series: '劇集', movies: '電影', people: '演職員', emptyMovies: '還沒有收藏的電影', emptySeries: '還沒有收藏的劇集', emptyPeople: '還沒有收藏的演職員', personFav: '收藏', personKind: '人物', summary: (works, persons) => `共 ${works} 部影視作品 · ${persons} 位演職員` },
      rowFeatured: '首頁推薦', rowContinue: '繼續觀看', rowNextEpisode: '下一集', seeAll: '查看全部', heroPrev: '上一個推薦', heroNext: '下一個推薦',
      rowPrev: '上一組', rowNext: '下一組',
      watchedPrefix: '已看', removeResumeMovie: '移除觀看記錄', removeResumeSeries: (title) => `移除整部《${title}》觀看記錄`,
      searchGuess: '猜你想看', searching: '搜尋中', searchResults: (count) => `找到 ${count} 個結果`, searchEmpty: (query) => `沒有找到符合「${query}」的內容`, searchFailed: '搜尋結果載入失敗', searchRetry: '重試',
      detail: {
        eyebrowMovie: '電影', eyebrowSeries: '劇集', back: '返回', seasonsCount: (count) => `${count} 季`,
        expand: '展開', collapse: '收合', chooseSource: '選擇播放線路', playNow: '立即播放', resumePrefix: '續看',
        playNext: '播放下一集', addFavorite: '加入收藏', removeFavorite: '取消收藏', favorited: '已收藏',
        watched: '已觀看', watching: '正在觀看', removeAll: '移除整部', removeAllSeason: '移除整季', watchHistory: '觀看記錄',
        resumePill: (season, episode, title) => `上次看到第 ${season} 季第 ${episode} 集${title ? ` · ${title}` : ''}`,
        credits: '演職人員', creditsCount: (count) => `${count} 位主創`, director: '導演', castIn: (character) => `飾 ${character}`,
        actor: '演員', notFound: '未找到該資源', backHome: '返回首頁', posterAlt: (title) => `${title} 海報`,
      },
      episodes: {
        title: '劇集列表', seasonsCount: (count) => `${count} 季`, loading: '載入中', seasonLabel: (n) => `第 ${n} 季`,
        noEpisodes: '目前季度暫無分集', episodeFallback: (n) => `第 ${n} 集`, watchedLabel: '已觀看', watchedPct: (pct) => `已看 ${pct}%`,
        markWatched: '標記已觀看', removeRecord: '移除觀看記錄', versions: (count) => `${count} 版本`, asc: '正序', desc: '倒序',
        scrollLeft: '向左', scrollRight: '向右', stillAlt: (title) => `${title} 劇照`,
      },
      person: {
        eyebrow: '演職人員', worksCount: (count) => `共參與 ${count} 部作品`, worksLead: '共參與 ', worksTrail: ' 部作品', works: '參與作品', worksUnit: (count) => `${count} 部`,
        notFound: '未找到這個人物', noWorks: '暫無參與作品', loadFailed: '作品載入失敗', back: '返回', avatarAlt: (name) => `${name} 頭像`,
      },
      collection: { eyebrow: '媒體庫', fallbackName: '合輯', notFound: '找不到該合輯', empty: '這個合輯還沒有內容' },
    },
    speed: { lineLabel: '測試線路', selectLine: '選擇線路', loadingLines: '正在載入線路', fileSize: '檔案大小', start: '開始測速', cancel: '取消', chartEmpty: '開始測速後產生速度曲線', peak: '峰值', realtime: '即時', downloadRate: '下載速率', downloaded: '已下載', networkInfo: '網路資訊', ipLabel: 'IP位址', regionLabel: '所在地區', ispLabel: '電信業者', fetching: '取得中...', showFull: '點擊顯示完整資訊', hideInfo: '點擊隱藏', proxyRulesTitle: '代理規則提示', hintMainland: '目前選擇的是大陸相關線路:上方 IP 應顯示大陸網路.如果顯示國外 IP,通常就是代理規則沒有命中.', hintInternational: '目前選擇的是國際相關線路:請依下方代理/直連規則分流,測速結果才更接近實際觀看體驗.', proxyRules: '代理規則（Surge / Clash.Meta）', directRules: '直連規則（Surge / Clash.Meta）', clickToCopyRules: '點擊顯示並複製規則', rulesCopied: '規則已複製', copyFailed: '複製失敗，請手動複製', loginTitle: '登入後開始測速', loginDescription: '請輸入你的帳戶資訊。登入後會停留在目前測速頁面。', subscriptionInvalid: '訂閱不可用，請聯絡你的服務提供者確認訂閱狀態。', errLineList: '線路清單載入失敗', errLineInfo: '線路資訊取得失敗', errLineResolve: '線路解析失敗', errNetworkInfo: '線路網路資訊取得失敗', errAuth: '登入已過期，請重新登入', errLineOrTraffic: '目前線路或流量不可用', errSession: '測速工作階段建立失敗', errDownload: '測速下載失敗', errReport: '測速回報失敗', errReportExpired: '測速回報已失效', errFailed: '測速失敗', errNoLine: '請選擇一條可用線路', errLoginFirst: '請先登入再測速', errSubscription: '訂閱不可用，暫時無法測速', errNetwork: '網路錯誤，請稍後重試', loginFailed: '登入失敗', resolving: '線路解析中，請稍候' },
  },
  en: {
    nav: { home: 'Home', discover: 'Discover', hot: 'Trending', movies: 'Movies', series: 'Series', favorites: 'Favorites', speed: 'Speed test', mobile: 'Section navigation' }, accountCenter: 'Account center', mediaService: 'Media service',
    account: { trigger: 'Account center', backend: 'User dashboard', logout: 'Log out' },
    access: { eyebrow: 'Subscription required', title: 'Subscribe to access the media service', description: 'This account has no active viewing plan. Media access and route tools unlock automatically after subscribing.', plans: 'View plans', back: 'Back to account center' },
    library: { home: { eyebrow: 'Discover', title: 'Discover', description: 'Continue watching and this week\'s picks' }, movies: { eyebrow: 'Library', title: 'Movies', description: 'Features, documentaries and cinema picks' }, series: { eyebrow: 'Library', title: 'Series', description: 'Trending shows and complete seasons' }, favorites: { eyebrow: 'My library', title: 'Favorites', description: 'Your saved list on this device' }, featured: 'Featured this week', featuredDescription: 'Cross the silent stars and find the lost signal before the light arrives.', playNow: 'Play now', addFavorite: 'Save', removeFavorite: 'Saved', search: 'Search movies, series, people…', play: (title) => `Play ${title}`, emptyFavoritesTitle: 'Your favorites are empty', emptyFavoritesDescription: 'Use the heart on a movie or series to save it here.', emptySearchTitle: 'No matching titles', emptySearchDescription: 'Try a different keyword.', discover: 'Discover titles', close: 'Close', closeSearch: 'Close search', clear: 'Clear', chooseRoute: 'Choose a route', noRoutes: 'No viewing routes are available', tutorial: 'View the guide',
      kindMovie: 'Film', kindSeries: 'Series', unknownYear: 'Unknown year', backToTop: 'Back to top',
      sortMethod: 'Sort by', sort: { release_date: 'Release date', title: 'Title', rating: 'Rating', asset_updated_at: 'Asset updated', hot: 'Popularity' },
      sortOrderAsc: 'Ascending, click for descending', sortOrderDesc: 'Descending, click for ascending',
      loadMore: 'Load more', loading: 'Loading', emptyCollection: 'Nothing in this collection yet', noCollections: 'No collections',
      itemsCount: (count) => `${count} titles`, hotBadge: 'Trending', hotTitle: 'Trending', hotEmpty: 'No trending titles', hotCount: (count) => `${count} titles, showing the top 100`,
      fav: { loading: 'Loading…', series: 'Series', movies: 'Films', people: 'People', emptyMovies: 'No saved films yet', emptySeries: 'No saved series yet', emptyPeople: 'No saved people yet', personFav: 'Saved', personKind: 'Person', summary: (works, persons) => `${works} titles · ${persons} people` },
      rowFeatured: 'Featured', rowContinue: 'Continue watching', rowNextEpisode: 'Next episode', seeAll: 'See all', heroPrev: 'Previous pick', heroNext: 'Next pick',
      rowPrev: 'Previous group', rowNext: 'Next group',
      watchedPrefix: 'Watched', removeResumeMovie: 'Remove watch history', removeResumeSeries: (title) => `Remove watch history for the entire \u201c${title}\u201d`,
      searchGuess: 'Suggested for you', searching: 'Searching', searchResults: (count) => `${count} results found`, searchEmpty: (query) => `Nothing matches \u201c${query}\u201d`, searchFailed: 'Search results could not be loaded', searchRetry: 'Retry',
      detail: {
        eyebrowMovie: 'Movie', eyebrowSeries: 'Series', back: 'Back', seasonsCount: (count) => `${count} seasons`,
        expand: 'More', collapse: 'Less', chooseSource: 'Choose a playback source', playNow: 'Play now', resumePrefix: 'Resume',
        playNext: 'Play next episode', addFavorite: 'Add to favourites', removeFavorite: 'Remove from favourites', favorited: 'Favourited',
        watched: 'Watched', watching: 'Watching', removeAll: 'Remove title', removeAllSeason: 'Remove season', watchHistory: 'Watch history',
        resumePill: (season, episode, title) => `Last watched S${season} E${episode}${title ? ` · ${title}` : ''}`,
        credits: 'Cast & crew', creditsCount: (count) => `${count} people`, director: 'Director', castIn: (character) => `as ${character}`,
        actor: 'Actor', notFound: 'This title was not found', backHome: 'Back to home', posterAlt: (title) => `${title} poster`,
      },
      episodes: {
        title: 'Episodes', seasonsCount: (count) => `${count} seasons`, loading: 'Loading', seasonLabel: (n) => `Season ${n}`,
        noEpisodes: 'No episodes in this season yet', episodeFallback: (n) => `Episode ${n}`, watchedLabel: 'Watched', watchedPct: (pct) => `${pct}% watched`,
        markWatched: 'Mark as watched', removeRecord: 'Remove watch record', versions: (count) => `${count} versions`, asc: 'Asc', desc: 'Desc',
        scrollLeft: 'Scroll left', scrollRight: 'Scroll right', stillAlt: (title) => `${title} still`,
      },
      person: {
        eyebrow: 'Cast & crew', worksCount: (count) => `${count} credited titles`, worksLead: 'Credited in ', worksTrail: ' titles', works: 'Filmography', worksUnit: (count) => `${count} titles`,
        notFound: 'This person was not found', noWorks: 'No credited titles yet', loadFailed: 'Could not load titles', back: 'Back', avatarAlt: (name) => `${name} headshot`,
      },
      collection: { eyebrow: 'Library', fallbackName: 'Collection', notFound: 'This collection was not found', empty: 'This collection has no titles yet' },
    },
    speed: { lineLabel: 'Test route', selectLine: 'Select a route', loadingLines: 'Loading routes', fileSize: 'File size', start: 'Start test', cancel: 'Cancel', chartEmpty: 'The speed curve appears once the test starts', peak: 'Peak', realtime: 'Live', downloadRate: 'Download rate', downloaded: 'Downloaded', networkInfo: 'Network info', ipLabel: 'IP address', regionLabel: 'Region', ispLabel: 'ISP', fetching: 'Fetching...', showFull: 'Click to show the full value', hideInfo: 'Click to hide', proxyRulesTitle: 'Proxy rule hints', hintMainland: 'This is a mainland China route: the IP above should resolve to a mainland network. A foreign IP usually means the proxy rule did not match.', hintInternational: 'This is an international route: split traffic with the proxy/direct rules below so the result reflects real playback.', proxyRules: 'Proxy rules (Surge / Clash.Meta)', directRules: 'Direct rules (Surge / Clash.Meta)', clickToCopyRules: 'Click to reveal and copy', rulesCopied: 'Rules copied', copyFailed: 'Copy failed, please copy manually', loginTitle: 'Sign in to start testing', loginDescription: 'Enter your account details. You stay on this page after signing in.', subscriptionInvalid: 'Subscription unavailable. Ask your provider to confirm your subscription status.', errLineList: 'Failed to load the route list', errLineInfo: 'Failed to read route details', errLineResolve: 'Route resolution failed', errNetworkInfo: 'Failed to read route network info', errAuth: 'Your session expired, please sign in again', errLineOrTraffic: 'This route or traffic allowance is unavailable', errSession: 'Failed to create the test session', errDownload: 'Test download failed', errReport: 'Failed to submit the test report', errReportExpired: 'This test report is no longer valid', errFailed: 'Speed test failed', errNoLine: 'Please pick an available route', errLoginFirst: 'Please sign in before testing', errSubscription: 'Subscription unavailable, testing is disabled', errNetwork: 'Network error, please try again later', loginFailed: 'Sign-in failed', resolving: 'Resolving the route, one moment' },
  },
  ko: {
    nav: { home: '홈', discover: '둘러보기', hot: '인기', movies: '영화', series: '시리즈', favorites: '즐겨찾기', speed: '회선 측정', mobile: '섹션 탐색' }, accountCenter: '계정 센터', mediaService: '미디어 서비스',
    account: { trigger: '계정 센터', backend: '사용자 대시보드', logout: '로그아웃' },
    access: { eyebrow: '구독 필요', title: '구독 후 미디어 서비스를 이용할 수 있습니다', description: '현재 계정에는 활성 시청 요금제가 없습니다. 구독을 완료하면 미디어와 회선 도구가 자동으로 열립니다.', plans: '요금제 보기', back: '계정 센터로 돌아가기' },
    library: { home: { eyebrow: '둘러보기', title: '둘러보기', description: '이어서 보기와 이번 주 추천' }, movies: { eyebrow: '미디어 라이브러리', title: '영화', description: '장편, 다큐멘터리, 극장 추천작' }, series: { eyebrow: '미디어 라이브러리', title: '시리즈', description: '인기 시리즈와 완결 시즌' }, favorites: { eyebrow: '내 라이브러리', title: '즐겨찾기', description: '이 기기에 저장된 개인 목록' }, featured: '이번 주 추천', featuredDescription: '고요한 별의 바다를 지나 빛이 닿기 전 잃어버린 신호를 찾으세요.', playNow: '지금 재생', addFavorite: '저장', removeFavorite: '저장됨', search: '영화, 시리즈, 인물 검색…', play: (title) => `${title} 재생`, emptyFavoritesTitle: '즐겨찾기가 비어 있습니다', emptyFavoritesDescription: '영화나 시리즈의 하트를 눌러 저장하세요.', emptySearchTitle: '일치하는 콘텐츠가 없습니다', emptySearchDescription: '다른 검색어를 입력해 보세요.', discover: '콘텐츠 둘러보기', close: '닫기', closeSearch: '검색 닫기', clear: '지우기', chooseRoute: '회선 선택', noRoutes: '사용 가능한 시청 회선이 없습니다', tutorial: '사용 가이드 보기',
      kindMovie: '영화', kindSeries: '시리즈', unknownYear: '연도 미상', backToTop: '맨 위로',
      sortMethod: '정렬 기준', sort: { release_date: '공개일', title: '제목', rating: '평점', asset_updated_at: '리소스 업데이트', hot: '인기도' },
      sortOrderAsc: '오름차순, 클릭하면 내림차순', sortOrderDesc: '내림차순, 클릭하면 오름차순',
      loadMore: '더 보기', loading: '불러오는 중', emptyCollection: '이 분류에는 아직 콘텐츠가 없습니다', noCollections: '분류가 없습니다',
      itemsCount: (count) => `${count}편`, hotBadge: '인기', hotTitle: '인기 상영', hotEmpty: '인기 콘텐츠가 없습니다', hotCount: (count) => `${count}편, 상위 100편 표시`,
      fav: { loading: '불러오는 중…', series: '시리즈', movies: '영화', people: '인물', emptyMovies: '저장한 영화가 없습니다', emptySeries: '저장한 시리즈가 없습니다', emptyPeople: '저장한 인물이 없습니다', personFav: '저장', personKind: '인물', summary: (works, persons) => `영상 작품 ${works}편 · 인물 ${persons}명` },
      rowFeatured: '오늘의 추천', rowContinue: '이어서 보기', rowNextEpisode: '다음 화', seeAll: '전체 보기', heroPrev: '이전 추천', heroNext: '다음 추천',
      rowPrev: '이전 그룹', rowNext: '다음 그룹',
      watchedPrefix: '시청', removeResumeMovie: '시청 기록 삭제', removeResumeSeries: (title) => `\u201c${title}\u201d 전체 시청 기록 삭제`,
      searchGuess: '추천 작품', searching: '검색 중', searchResults: (count) => `${count}개 결과`, searchEmpty: (query) => `\u201c${query}\u201d와 일치하는 콘텐츠가 없습니다`, searchFailed: '검색 결과를 불러오지 못했습니다', searchRetry: '다시 시도',
      detail: {
        eyebrowMovie: '영화', eyebrowSeries: '시리즈', back: '뒤로', seasonsCount: (count) => `${count}개 시즌`,
        expand: '더보기', collapse: '접기', chooseSource: '재생 라인 선택', playNow: '바로 재생', resumePrefix: '이어서 보기',
        playNext: '다음 화 재생', addFavorite: '즐겨찾기 추가', removeFavorite: '즐겨찾기 해제', favorited: '즐겨찾기됨',
        watched: '시청 완료', watching: '시청 중', removeAll: '전체 삭제', removeAllSeason: '시즌 삭제', watchHistory: '시청 기록',
        resumePill: (season, episode, title) => `마지막 시청 S${season} E${episode}${title ? ` · ${title}` : ''}`,
        credits: '출연 · 제작', creditsCount: (count) => `${count}명`, director: '감독', castIn: (character) => `${character} 역`,
        actor: '배우', notFound: '해당 작품을 찾을 수 없습니다', backHome: '홈으로', posterAlt: (title) => `${title} 포스터`,
      },
      episodes: {
        title: '에피소드 목록', seasonsCount: (count) => `${count}개 시즌`, loading: '불러오는 중', seasonLabel: (n) => `시즌 ${n}`,
        noEpisodes: '이 시즌에는 아직 에피소드가 없습니다', episodeFallback: (n) => `${n}화`, watchedLabel: '시청 완료', watchedPct: (pct) => `${pct}% 시청`,
        markWatched: '시청 완료로 표시', removeRecord: '시청 기록 삭제', versions: (count) => `${count}개 버전`, asc: '오름차순', desc: '내림차순',
        scrollLeft: '왼쪽으로', scrollRight: '오른쪽으로', stillAlt: (title) => `${title} 스틸`,
      },
      person: {
        eyebrow: '출연 · 제작', worksCount: (count) => `참여 작품 ${count}편`, worksLead: '참여 작품 ', worksTrail: '편', works: '참여 작품', worksUnit: (count) => `${count}편`,
        notFound: '해당 인물을 찾을 수 없습니다', noWorks: '참여 작품이 없습니다', loadFailed: '작품을 불러오지 못했습니다', back: '뒤로', avatarAlt: (name) => `${name} 프로필`,
      },
      collection: { eyebrow: '미디어 라이브러리', fallbackName: '컬렉션', notFound: '해당 컬렉션을 찾을 수 없습니다', empty: '이 컬렉션에는 아직 콘텐츠가 없습니다' },
    },
    speed: { lineLabel: '측정 회선', selectLine: '회선 선택', loadingLines: '회선을 불러오는 중', fileSize: '파일 크기', start: '측정 시작', cancel: '취소', chartEmpty: '측정을 시작하면 속도 곡선이 표시됩니다', peak: '최고', realtime: '실시간', downloadRate: '다운로드 속도', downloaded: '다운로드됨', networkInfo: '네트워크 정보', ipLabel: 'IP 주소', regionLabel: '지역', ispLabel: '통신사', fetching: '가져오는 중...', showFull: '클릭하면 전체 정보를 표시합니다', hideInfo: '클릭하면 숨깁니다', proxyRulesTitle: '프록시 규칙 안내', hintMainland: '현재 중국 본토 회선입니다: 위 IP는 본토 네트워크로 표시되어야 합니다. 해외 IP가 표시되면 대개 프록시 규칙이 적용되지 않은 것입니다.', hintInternational: '현재 국제 회선입니다: 아래 프록시/직접 규칙으로 분산해야 실제 시청 환경에 가까운 결과가 나옵니다.', proxyRules: '프록시 규칙 (Surge / Clash.Meta)', directRules: '직접 연결 규칙 (Surge / Clash.Meta)', clickToCopyRules: '클릭하면 표시하고 복사합니다', rulesCopied: '규칙을 복사했습니다', copyFailed: '복사 실패, 직접 복사해 주세요', loginTitle: '로그인 후 측정을 시작하세요', loginDescription: '계정 정보를 입력하세요. 로그인 후에도 현재 측정 페이지에 머무릅니다.', subscriptionInvalid: '구독을 사용할 수 없습니다. 서비스 제공자에게 구독 상태를 확인해 주세요.', errLineList: '회선 목록을 불러오지 못했습니다', errLineInfo: '회선 정보를 가져오지 못했습니다', errLineResolve: '회선 확인에 실패했습니다', errNetworkInfo: '회선 네트워크 정보를 가져오지 못했습니다', errAuth: '로그인이 만료되었습니다. 다시 로그인해 주세요', errLineOrTraffic: '현재 회선 또는 트래픽을 사용할 수 없습니다', errSession: '측정 세션을 만들지 못했습니다', errDownload: '측정 다운로드에 실패했습니다', errReport: '측정 결과 전송에 실패했습니다', errReportExpired: '측정 결과 전송이 만료되었습니다', errFailed: '측정에 실패했습니다', errNoLine: '사용 가능한 회선을 선택해 주세요', errLoginFirst: '로그인 후 측정해 주세요', errSubscription: '구독을 사용할 수 없어 측정할 수 없습니다', errNetwork: '네트워크 오류, 잠시 후 다시 시도해 주세요', loginFailed: '로그인 실패', resolving: '회선을 확인하는 중입니다. 잠시만 기다려 주세요' },
  },
  ja: {
    nav: { home: 'ホーム', discover: '見つける', hot: '人気', movies: '映画', series: 'シリーズ', favorites: 'お気に入り', speed: '回線測定', mobile: 'セクション移動' }, accountCenter: 'アカウントセンター', mediaService: 'メディアサービス',
    account: { trigger: 'アカウントセンター', backend: 'ユーザー管理画面', logout: 'ログアウト' },
    access: { eyebrow: '購読が必要です', title: '購読するとメディアサービスを利用できます', description: 'このアカウントには有効な視聴プランがありません。購読後、メディアと回線ツールが自動的に開放されます。', plans: 'プランを見る', back: 'アカウントセンターへ戻る' },
    library: { home: { eyebrow: '見つける', title: '見つける', description: '視聴を続ける、今週のおすすめ' }, movies: { eyebrow: 'メディアライブラリ', title: '映画', description: '長編、ドキュメンタリー、話題作' }, series: { eyebrow: 'メディアライブラリ', title: 'シリーズ', description: '話題のシリーズと全シーズン' }, favorites: { eyebrow: 'マイライブラリ', title: 'お気に入り', description: 'この端末に保存したリスト' }, featured: '今週のおすすめ', featuredDescription: '静かな星域を越え、光が届く前に失われた信号を探します。', playNow: '今すぐ再生', addFavorite: '保存', removeFavorite: '保存済み', search: '映画・シリーズ・人物を検索…', play: (title) => `${title} を再生`, emptyFavoritesTitle: 'お気に入りは空です', emptyFavoritesDescription: '映画またはシリーズのハートを押して保存できます。', emptySearchTitle: '一致する作品はありません', emptySearchDescription: '別のキーワードをお試しください。', discover: '作品を見つける', close: '閉じる', closeSearch: '検索を閉じる', clear: 'クリア', chooseRoute: '回線を選択', noRoutes: '利用可能な視聴回線はありません', tutorial: 'ガイドを見る',
      kindMovie: '映画', kindSeries: 'シリーズ', unknownYear: '年不明', backToTop: 'トップへ戻る',
      sortMethod: '並び替え', sort: { release_date: '公開日', title: 'タイトル', rating: '評価', asset_updated_at: 'リソース更新', hot: '人気度' },
      sortOrderAsc: '昇順、クリックで降順', sortOrderDesc: '降順、クリックで昇順',
      loadMore: 'もっと見る', loading: '読み込み中', emptyCollection: 'このカテゴリにはまだ作品がありません', noCollections: 'カテゴリがありません',
      itemsCount: (count) => `${count} 作品`, hotBadge: '人気', hotTitle: '人気放映', hotEmpty: '人気の作品はありません', hotCount: (count) => `${count} 作品、上位 100 件を表示`,
      fav: { loading: '読み込み中…', series: 'シリーズ', movies: '映画', people: '人物', emptyMovies: '保存した映画はありません', emptySeries: '保存したシリーズはありません', emptyPeople: '保存した人物はありません', personFav: '保存', personKind: '人物', summary: (works, persons) => `作品 ${works} 点 · 人物 ${persons} 人` },
      rowFeatured: 'ホームのおすすめ', rowContinue: '視聴を続ける', rowNextEpisode: '次のエピソード', seeAll: 'すべて見る', heroPrev: '前のおすすめ', heroNext: '次のおすすめ',
      rowPrev: '前のグループ', rowNext: '次のグループ',
      watchedPrefix: '視聴', removeResumeMovie: '視聴記録を削除', removeResumeSeries: (title) => `「${title}」全体の視聴記録を削除`,
      searchGuess: 'おすすめ', searching: '検索中', searchResults: (count) => `${count} 件見つかりました`, searchEmpty: (query) => `「${query}」に一致する作品はありません`, searchFailed: '検索結果を読み込めませんでした', searchRetry: '再試行',
      detail: {
        eyebrowMovie: '映画', eyebrowSeries: 'ドラマ', back: '戻る', seasonsCount: (count) => `${count} シーズン`,
        expand: 'もっと見る', collapse: '閉じる', chooseSource: '再生ラインを選択', playNow: '今すぐ再生', resumePrefix: '続きを見る',
        playNext: '次のエピソードを再生', addFavorite: 'お気に入りに追加', removeFavorite: 'お気に入りを解除', favorited: 'お気に入り済み',
        watched: '視聴済み', watching: '視聴中', removeAll: '作品を削除', removeAllSeason: 'シーズンごと削除', watchHistory: '視聴履歴',
        resumePill: (season, episode, title) => `前回はシーズン ${season} の第 ${episode} 話${title ? ` · ${title}` : ''}`,
        credits: 'キャスト・スタッフ', creditsCount: (count) => `${count} 名`, director: '監督', castIn: (character) => `${character} 役`,
        actor: '出演', notFound: 'この作品は見つかりませんでした', backHome: 'ホームへ戻る', posterAlt: (title) => `${title} のポスター`,
      },
      episodes: {
        title: 'エピソード', seasonsCount: (count) => `${count} シーズン`, loading: '読み込み中', seasonLabel: (n) => `シーズン ${n}`,
        noEpisodes: 'このシーズンにはエピソードがありません', episodeFallback: (n) => `第 ${n} 話`, watchedLabel: '視聴済み', watchedPct: (pct) => `${pct}% 視聴`,
        markWatched: '視聴済みにする', removeRecord: '視聴履歴を削除', versions: (count) => `${count} バージョン`, asc: '昇順', desc: '降順',
        scrollLeft: '左へ', scrollRight: '右へ', stillAlt: (title) => `${title} の場面写真`,
      },
      person: {
        eyebrow: 'キャスト・スタッフ', worksCount: (count) => `参加作品 ${count} 本`, worksLead: '参加作品 ', worksTrail: ' 本', works: '参加作品', worksUnit: (count) => `${count} 本`,
        notFound: 'この人物は見つかりませんでした', noWorks: '参加作品がありません', loadFailed: '作品を読み込めませんでした', back: '戻る', avatarAlt: (name) => `${name} の写真`,
      },
      collection: { eyebrow: 'メディアライブラリ', fallbackName: 'コレクション', notFound: 'このコレクションは見つかりません', empty: 'このコレクションにはまだコンテンツがありません' },
    },
    speed: { lineLabel: '測定回線', selectLine: '回線を選択', loadingLines: '回線を読み込み中', fileSize: 'ファイルサイズ', start: '測定開始', cancel: '取消', chartEmpty: '測定を開始すると速度グラフが表示されます', peak: 'ピーク', realtime: 'リアルタイム', downloadRate: 'ダウンロード速度', downloaded: 'ダウンロード済み', networkInfo: 'ネットワーク情報', ipLabel: 'IPアドレス', regionLabel: '所在地域', ispLabel: '回線事業者', fetching: '取得中...', showFull: 'クリックすると全文を表示します', hideInfo: 'クリックすると非表示にします', proxyRulesTitle: 'プロキシルールの案内', hintMainland: '現在は中国本土向けの回線です:上の IP は本土のネットワークであるはずです.海外の IP が表示される場合は,プロキシルールが適用されていないことが多いです.', hintInternational: '現在は海外向けの回線です:下のプロキシ/直接ルールで振り分けると,実際の視聴体験に近い結果になります.', proxyRules: 'プロキシルール（Surge / Clash.Meta）', directRules: '直接接続ルール（Surge / Clash.Meta）', clickToCopyRules: 'クリックすると表示してコピーします', rulesCopied: 'ルールをコピーしました', copyFailed: 'コピーに失敗しました.手動でコピーしてください', loginTitle: 'ログインして測定を開始', loginDescription: 'アカウント情報を入力してください.ログイン後もこの測定ページに留まります.', subscriptionInvalid: 'サブスクリプションを利用できません.サービス提供者に状態を確認してください.', errLineList: '回線一覧の読み込みに失敗しました', errLineInfo: '回線情報の取得に失敗しました', errLineResolve: '回線の解決に失敗しました', errNetworkInfo: '回線のネットワーク情報の取得に失敗しました', errAuth: 'ログインの有効期限が切れました.再度ログインしてください', errLineOrTraffic: 'この回線または通信量は利用できません', errSession: '測定セッションの作成に失敗しました', errDownload: '測定のダウンロードに失敗しました', errReport: '測定結果の送信に失敗しました', errReportExpired: '測定結果の送信は無効になりました', errFailed: '測定に失敗しました', errNoLine: '利用可能な回線を選択してください', errLoginFirst: 'ログインしてから測定してください', errSubscription: 'サブスクリプションを利用できず測定できません', errNetwork: 'ネットワークエラー.しばらくしてからお試しください', loginFailed: 'ログインに失敗しました', resolving: '回線を解決しています.しばらくお待ちください' },
  },
};
