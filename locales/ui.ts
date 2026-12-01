/**
 * Shared user-centre UI copy for primitives and small surfaces that are reused
 * across otherwise independent pages (pagination, popup notices, tutorial
 * detail, QR labels, dialog/sheet defaults). Keeping it in its own table makes
 * the five-locale parity gate cover these shared components without widening
 * the global `t()` type for every caller.
 */
const zh = {
  ui_pagination_summary: '共 {total} 条 · 第 {start} 至 {end} 条',
  ui_pagination_per_page: '每页',
  ui_pagination_page_size_aria: '每页条数',
  ui_pagination_option: '{count} 条',
  ui_pagination_first: '第一页',
  ui_pagination_previous: '上一页',
  ui_pagination_next: '下一页',
  ui_pagination_last: '最后一页',

  ui_notice_eyebrow: '平台公告',
  ui_notice_dismiss: '我知道了',

  ui_tutorial_loading: '加载中...',
  ui_tutorial_not_found: '教程未找到',
  ui_tutorial_not_found_desc: '该内容可能已下线或暂未公开。',
  ui_tutorial_default_category: '教程',
  ui_tutorial_recent: '最近更新',
  ui_tutorial_back: '返回教程列表',

  ui_qr_payment_aria: '支付二维码',
  ui_qr_authenticator_aria: '认证器二维码',
  ui_dialog_close: '关闭弹窗',
  ui_steps_progress_aria: '操作进度',
  ui_channel_email: '邮箱',
  ui_sheet_topic_title: '议题详情',
  ui_sheet_close_aria: '关闭面板',
};

const en = {
  ui_pagination_summary: '{total} results · showing {start}-{end}',
  ui_pagination_per_page: 'Per page',
  ui_pagination_page_size_aria: 'Rows per page',
  ui_pagination_option: '{count} items',
  ui_pagination_first: 'First page',
  ui_pagination_previous: 'Previous page',
  ui_pagination_next: 'Next page',
  ui_pagination_last: 'Last page',

  ui_notice_eyebrow: 'Site notice',
  ui_notice_dismiss: 'Got it',

  ui_tutorial_loading: 'Loading...',
  ui_tutorial_not_found: 'Tutorial not found',
  ui_tutorial_not_found_desc: 'This content may have been removed or is not yet public.',
  ui_tutorial_default_category: 'Tutorial',
  ui_tutorial_recent: 'Recently updated',
  ui_tutorial_back: 'Back to tutorials',

  ui_qr_payment_aria: 'Payment QR code',
  ui_qr_authenticator_aria: 'Authenticator QR code',
  ui_dialog_close: 'Close dialog',
  ui_steps_progress_aria: 'Progress',
  ui_channel_email: 'Email',
  ui_sheet_topic_title: 'Topic details',
  ui_sheet_close_aria: 'Close panel',
};

const zhTW = {
  ui_pagination_summary: '共 {total} 筆 · 第 {start} 至 {end} 筆',
  ui_pagination_per_page: '每頁',
  ui_pagination_page_size_aria: '每頁筆數',
  ui_pagination_option: '{count} 筆',
  ui_pagination_first: '第一頁',
  ui_pagination_previous: '上一頁',
  ui_pagination_next: '下一頁',
  ui_pagination_last: '最後一頁',

  ui_notice_eyebrow: '平台公告',
  ui_notice_dismiss: '我知道了',

  ui_tutorial_loading: '載入中...',
  ui_tutorial_not_found: '找不到教學',
  ui_tutorial_not_found_desc: '此內容可能已下架或尚未公開。',
  ui_tutorial_default_category: '教學',
  ui_tutorial_recent: '最近更新',
  ui_tutorial_back: '返回教學列表',

  ui_qr_payment_aria: '付款 QR 碼',
  ui_qr_authenticator_aria: '驗證器 QR 碼',
  ui_dialog_close: '關閉對話框',
  ui_steps_progress_aria: '操作進度',
  ui_channel_email: '電子郵件',
  ui_sheet_topic_title: '議題詳情',
  ui_sheet_close_aria: '關閉面板',
};

const ko = {
  ui_pagination_summary: '총 {total}개 · {start}-{end} 표시',
  ui_pagination_per_page: '페이지당',
  ui_pagination_page_size_aria: '페이지당 항목 수',
  ui_pagination_option: '{count}개',
  ui_pagination_first: '첫 페이지',
  ui_pagination_previous: '이전 페이지',
  ui_pagination_next: '다음 페이지',
  ui_pagination_last: '마지막 페이지',

  ui_notice_eyebrow: '공지 사항',
  ui_notice_dismiss: '확인',

  ui_tutorial_loading: '불러오는 중...',
  ui_tutorial_not_found: '튜토리얼을 찾을 수 없습니다',
  ui_tutorial_not_found_desc: '이 콘텐츠는 삭제되었거나 아직 공개되지 않았을 수 있습니다.',
  ui_tutorial_default_category: '튜토리얼',
  ui_tutorial_recent: '최근 업데이트',
  ui_tutorial_back: '튜토리얼 목록으로 돌아가기',

  ui_qr_payment_aria: '결제 QR 코드',
  ui_qr_authenticator_aria: '인증기 QR 코드',
  ui_dialog_close: '대화 상자 닫기',
  ui_steps_progress_aria: '진행 상황',
  ui_channel_email: '이메일',
  ui_sheet_topic_title: '주제 상세',
  ui_sheet_close_aria: '패널 닫기',
};

const ja = {
  ui_pagination_summary: '全 {total} 件 · {start}～{end} 件を表示',
  ui_pagination_per_page: '1ページ',
  ui_pagination_page_size_aria: '1ページの件数',
  ui_pagination_option: '{count} 件',
  ui_pagination_first: '最初のページ',
  ui_pagination_previous: '前のページ',
  ui_pagination_next: '次のページ',
  ui_pagination_last: '最後のページ',

  ui_notice_eyebrow: 'お知らせ',
  ui_notice_dismiss: 'わかりました',

  ui_tutorial_loading: '読み込み中...',
  ui_tutorial_not_found: 'チュートリアルが見つかりません',
  ui_tutorial_not_found_desc: 'このコンテンツは削除されたか、まだ公開されていない可能性があります。',
  ui_tutorial_default_category: 'チュートリアル',
  ui_tutorial_recent: '最近の更新',
  ui_tutorial_back: 'チュートリアル一覧に戻る',

  ui_qr_payment_aria: '支払い QR コード',
  ui_qr_authenticator_aria: '認証アプリ QR コード',
  ui_dialog_close: 'ダイアログを閉じる',
  ui_steps_progress_aria: '操作の進行状況',
  ui_channel_email: 'メール',
  ui_sheet_topic_title: 'トピックの詳細',
  ui_sheet_close_aria: 'パネルを閉じる',
};

export const uiDictionary = { zh, en, 'zh-TW': zhTW, ko, ja };
