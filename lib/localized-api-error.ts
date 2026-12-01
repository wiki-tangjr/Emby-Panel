import axios from 'axios';

import type { Locale } from '@/locales/dictionary';

type ErrorPayload = {
  error?: unknown;
  msg?: unknown;
  message?: unknown;
};

type NonChineseLocale = Exclude<Locale, 'zh'>;

/** Generic request failure used when a server error has no safe translation. */
export const GENERIC_REQUEST_FAILED: Record<Locale, string> = {
  zh: '请求失败，请稍后重试',
  'zh-TW': '請求失敗，請稍後再試。',
  en: 'Request failed. Please try again.',
  ko: '요청에 실패했습니다. 다시 시도해 주세요.',
  ja: 'リクエストに失敗しました。もう一度お試しください。',
};

/**
 * Stable Chinese messages are kept on the API boundary because logs and admin
 * tooling depend on them. Localisation must happen at the presentation
 * boundary instead, otherwise a non-Chinese member sees raw server wording.
 */
const KNOWN_MESSAGES: Record<NonChineseLocale, Record<string, string>> = {
  en: {
    '未登录': 'Please sign in first.',
    '请先登录': 'Please sign in first.',
    'Unauthorized': 'Please sign in first.',
    '无效参数': 'Invalid request parameters.',
    '请求体格式错误': 'The request format is invalid.',
    '媒体议题不存在': 'This media request no longer exists.',
    '套餐不存在或已下架': 'This plan is unavailable or has been retired.',
    '请选择有效套餐': 'Please select a valid plan.',
    '用户不存在': 'The account could not be found.',
    '金额不匹配，请刷新后重试': 'The amount changed. Refresh and try again.',
    '发起支付失败，请重试': 'Could not start the payment. Please try again.',
    '加载支付信息失败': 'Could not load payment information.',
    '请选择主链和代币': 'Select a network and token.',
    '数字货币通道暂未开通': 'The cryptocurrency payment channel is not available yet.',
    '所选主链或代币暂不支持': 'The selected network or token is not supported.',
    '生成金额至少为 1': 'The amount must be at least 1.',
    '账户余额不足，无法生成卡密': 'Your account balance is too low to generate a code.',
    '兑换码无效或已被使用': 'The redemption code is invalid or has already been used.',
    '该兑换码已被禁用，请联系客服': 'This redemption code has been disabled. Please contact support.',
    '不支持的兑换码类型': 'This redemption code type is not supported.',
    '请输入兑换码': 'Enter a redemption code.',
    '请填写收款账号': 'Enter the receiving account.',
    '可提现佣金不足': 'Your withdrawable commission is insufficient.',
    '提现功能已关闭，佣金将直接进入账户余额': 'Withdrawals are disabled. Commissions are credited to your account balance.',
    '请输入有效提现金额': 'Enter a valid withdrawal amount.',
    '请输入有效充值金额': 'Enter a valid top-up amount.',
    '支付方式不可用，请在后台检查配置': 'The payment method is unavailable. Please contact support.',
    '充值订单创建失败': 'Could not create the top-up order.',
    '余额不足，无法购买流量包': 'Your balance is insufficient to purchase a traffic package.',
    '余额不足，请先充值后再购买': 'Your balance is insufficient. Top up before making this purchase.',
    '余额不足，请先充值后再切换': 'Your balance is insufficient. Top up before switching plans.',
    '余额不足，请先充值后再结算': 'Your balance is insufficient. Top up before settling the team order.',
    '流量包处理失败': 'Could not process the traffic package.',
    'Passkey 加载失败': 'Could not load Passkeys.',
    'TOTP 绑定失败': 'Could not enable two-factor authentication.',
    '会话不存在': 'This session no longer exists.',
    '设备加载失败': 'Could not load sessions.',
    '请先完成安全验证': 'Complete security verification first.',
    '请输入会话名称': 'Enter a session name.',
  },
  'zh-TW': {
    '未登录': '請先登入。',
    '请先登录': '請先登入。',
    'Unauthorized': '請先登入。',
    '无效参数': '請求參數無效。',
    '请求体格式错误': '請求格式無效。',
    '媒体议题不存在': '此媒體議題已不存在。',
    '套餐不存在或已下架': '此方案不存在或已下架。',
    '请选择有效套餐': '請選擇有效的方案。',
    '用户不存在': '找不到此帳號。',
    '金额不匹配，请刷新后重试': '金額已變更，請重新整理後再試。',
    '发起支付失败，请重试': '無法發起付款，請重試。',
    '加载支付信息失败': '載入付款資訊失敗。',
    '请选择主链和代币': '請選擇主鏈與代幣。',
    '数字货币通道暂未开通': '數位貨幣通道尚未開通。',
    '所选主链或代币暂不支持': '所選主鏈或代幣暫不支援。',
    '生成金额至少为 1': '生成金額至少為 1。',
    '账户余额不足，无法生成卡密': '帳戶餘額不足，無法產生卡密。',
    '兑换码无效或已被使用': '兌換碼無效或已被使用。',
    '该兑换码已被禁用，请联系客服': '此兌換碼已被停用，請聯絡客服。',
    '不支持的兑换码类型': '不支援此兌換碼類型。',
    '请输入兑换码': '請輸入兌換碼。',
    '请填写收款账号': '請填寫收款帳號。',
    '可提现佣金不足': '可提現佣金不足。',
    '提现功能已关闭，佣金将直接进入账户余额': '提現功能已關閉，佣金將直接存入帳戶餘額。',
    '请输入有效提现金额': '請輸入有效的提現金額。',
    '请输入有效充值金额': '請輸入有效的儲值金額。',
    '支付方式不可用，请在后台检查配置': '付款方式不可用，請聯絡客服。',
    '充值订单创建失败': '建立儲值訂單失敗。',
    '余额不足，无法购买流量包': '餘額不足，無法購買流量包。',
    '余额不足，请先充值后再购买': '餘額不足，請先儲值後再購買。',
    '余额不足，请先充值后再切换': '餘額不足，請先儲值後再切換方案。',
    '余额不足，请先充值后再结算': '餘額不足，請先儲值後再結算團隊訂單。',
    '流量包处理失败': '流量包處理失敗。',
    'Passkey 加载失败': '載入 Passkey 失敗。',
    'TOTP 绑定失败': '啟用動態驗證碼失敗。',
    '会话不存在': '此工作階段已不存在。',
    '设备加载失败': '載入工作階段失敗。',
    '请先完成安全验证': '請先完成安全驗證。',
    '请输入会话名称': '請輸入工作階段名稱。',
  },
  ko: {
    '未登录': '먼저 로그인해 주세요.',
    '请先登录': '먼저 로그인해 주세요.',
    'Unauthorized': '먼저 로그인해 주세요.',
    '无效参数': '요청 매개변수가 올바르지 않습니다.',
    '请求体格式错误': '요청 형식이 올바르지 않습니다.',
    '媒体议题不存在': '이 미디어 요청은 더 이상 존재하지 않습니다.',
    '套餐不存在或已下架': '이 요금제는 없거나 판매가 종료되었습니다.',
    '请选择有效套餐': '유효한 요금제를 선택해 주세요.',
    '用户不存在': '계정을 찾을 수 없습니다.',
    '金额不匹配，请刷新后重试': '금액이 변경되었습니다. 새로 고친 후 다시 시도해 주세요.',
    '发起支付失败，请重试': '결제를 시작하지 못했습니다. 다시 시도해 주세요.',
    '加载支付信息失败': '결제 정보를 불러오지 못했습니다.',
    '请选择主链和代币': '네트워크와 토큰을 선택해 주세요.',
    '数字货币通道暂未开通': '암호화폐 결제 채널은 아직 사용할 수 없습니다.',
    '所选主链或代币暂不支持': '선택한 네트워크 또는 토큰은 지원되지 않습니다.',
    '生成金额至少为 1': '금액은 1 이상이어야 합니다.',
    '账户余额不足，无法生成卡密': '잔액이 부족하여 코드를 생성할 수 없습니다.',
    '兑换码无效或已被使用': '교환 코드가 유효하지 않거나 이미 사용되었습니다.',
    '该兑换码已被禁用，请联系客服': '이 교환 코드는 비활성화되었습니다. 고객 지원에 문의해 주세요.',
    '不支持的兑换码类型': '지원하지 않는 교환 코드 유형입니다.',
    '请输入兑换码': '교환 코드를 입력해 주세요.',
    '请填写收款账号': '수취 계정을 입력해 주세요.',
    '可提现佣金不足': '출금 가능한 수수료가 부족합니다.',
    '提现功能已关闭，佣金将直接进入账户余额': '출금 기능이 비활성화되어 수수료가 계정 잔액에 직접 적립됩니다.',
    '请输入有效提现金额': '유효한 출금 금액을 입력해 주세요.',
    '请输入有效充值金额': '유효한 충전 금액을 입력해 주세요.',
    '支付方式不可用，请在后台检查配置': '결제 수단을 사용할 수 없습니다. 고객 지원에 문의해 주세요.',
    '充值订单创建失败': '충전 주문을 생성하지 못했습니다.',
    '余额不足，无法购买流量包': '잔액이 부족하여 트래픽 패키지를 구매할 수 없습니다.',
    '余额不足，请先充值后再购买': '잔액이 부족합니다. 충전한 후 구매해 주세요.',
    '余额不足，请先充值后再切换': '잔액이 부족합니다. 충전한 후 요금제를 변경해 주세요.',
    '余额不足，请先充值后再结算': '잔액이 부족합니다. 충전한 후 팀 주문을 결제해 주세요.',
    '流量包处理失败': '트래픽 패키지를 처리하지 못했습니다.',
    'Passkey 加载失败': 'Passkey를 불러오지 못했습니다.',
    'TOTP 绑定失败': '2단계 인증을 활성화하지 못했습니다.',
    '会话不存在': '이 세션은 더 이상 존재하지 않습니다.',
    '设备加载失败': '세션을 불러오지 못했습니다.',
    '请先完成安全验证': '먼저 보안 인증을 완료해 주세요.',
    '请输入会话名称': '세션 이름을 입력해 주세요.',
  },
  ja: {
    '未登录': '先にログインしてください。',
    '请先登录': '先にログインしてください。',
    'Unauthorized': '先にログインしてください。',
    '无效参数': 'リクエストパラメータが正しくありません。',
    '请求体格式错误': 'リクエスト形式が正しくありません。',
    '媒体议题不存在': 'このメディアリクエストはもう存在しません。',
    '套餐不存在或已下架': 'このプランは存在しないか、販売を終了しました。',
    '请选择有效套餐': '有効なプランを選択してください。',
    '用户不存在': 'アカウントが見つかりません。',
    '金额不匹配，请刷新后重试': '金額が変更されました。再読み込みしてもう一度お試しください。',
    '发起支付失败，请重试': '支払いを開始できませんでした。もう一度お試しください。',
    '加载支付信息失败': '支払い情報を読み込めませんでした。',
    '请选择主链和代币': 'ネットワークとトークンを選択してください。',
    '数字货币通道暂未开通': '暗号資産決済はまだ利用できません。',
    '所选主链或代币暂不支持': '選択したネットワークまたはトークンには対応していません。',
    '生成金额至少为 1': '金額は 1 以上にしてください。',
    '账户余额不足，无法生成卡密': '残高が不足しているためコードを生成できません。',
    '兑换码无效或已被使用': '交換コードが無効か、すでに使用されています。',
    '该兑换码已被禁用，请联系客服': 'この交換コードは無効化されています。サポートへお問い合わせください。',
    '不支持的兑换码类型': 'この交換コードの種類には対応していません。',
    '请输入兑换码': '交換コードを入力してください。',
    '请填写收款账号': '受取口座を入力してください。',
    '可提现佣金不足': '出金可能な報酬が不足しています。',
    '提现功能已关闭，佣金将直接进入账户余额': '出金機能は停止中です。報酬はアカウント残高へ直接反映されます。',
    '请输入有效提现金额': '有効な出金金額を入力してください。',
    '请输入有效充值金额': '有効なチャージ金額を入力してください。',
    '支付方式不可用，请在后台检查配置': '決済方法を利用できません。サポートへお問い合わせください。',
    '充值订单创建失败': 'チャージ注文を作成できませんでした。',
    '余额不足，无法购买流量包': '残高が不足しているため、通信量パッケージを購入できません。',
    '余额不足，请先充值后再购买': '残高が不足しています。チャージしてから購入してください。',
    '余额不足，请先充值后再切换': '残高が不足しています。チャージしてからプランを変更してください。',
    '余额不足，请先充值后再结算': '残高が不足しています。チャージしてからチーム注文を精算してください。',
    '流量包处理失败': '通信量パッケージを処理できませんでした。',
    'Passkey 加载失败': 'Passkey を読み込めませんでした。',
    'TOTP 绑定失败': '二要素認証を有効にできませんでした。',
    '会话不存在': 'このセッションはもう存在しません。',
    '设备加载失败': 'セッションを読み込めませんでした。',
    '请先完成安全验证': '先にセキュリティ確認を完了してください。',
    '请输入会话名称': 'セッション名を入力してください。',
  },
};

const PATTERN_MESSAGES: Record<NonChineseLocale, Array<[RegExp, (match: RegExpMatchArray) => string]>> = {
  en: [
    [/^暂不支持该提现方式，可选：(.+)$/, (m) => `This withdrawal method is not supported. Available: ${m[1]}`],
    [/^提现金额不能低于 (.+)$/, (m) => `The withdrawal amount cannot be below ${m[1]}.`],
    [/^可提现佣金不足，当前 (.+)$/, (m) => `Your withdrawable commission is insufficient (current ${m[1]}).`],
    [/^单笔充值金额不能低于 (.+)$/, (m) => `The minimum top-up amount is ${m[1]}.`],
  ],
  'zh-TW': [
    [/^暂不支持该提现方式，可选：(.+)$/, (m) => `不支援此提現方式。可選：${m[1]}`],
    [/^提现金额不能低于 (.+)$/, (m) => `提現金額不能低於 ${m[1]}。`],
    [/^可提现佣金不足，当前 (.+)$/, (m) => `可提現佣金不足，目前為 ${m[1]}。`],
    [/^单笔充值金额不能低于 (.+)$/, (m) => `單筆儲值金額不能低於 ${m[1]}。`],
  ],
  ko: [
    [/^暂不支持该提现方式，可选：(.+)$/, (m) => `지원하지 않는 출금 방식입니다. 사용 가능: ${m[1]}`],
    [/^提现金额不能低于 (.+)$/, (m) => `출금 금액은 ${m[1]} 이상이어야 합니다.`],
    [/^可提现佣金不足，当前 (.+)$/, (m) => `출금 가능한 수수료가 부족합니다(현재 ${m[1]}).`],
    [/^单笔充值金额不能低于 (.+)$/, (m) => `최소 충전 금액은 ${m[1]}입니다.`],
  ],
  ja: [
    [/^暂不支持该提现方式，可选：(.+)$/, (m) => `この出金方法には対応していません。利用可能: ${m[1]}`],
    [/^提现金额不能低于 (.+)$/, (m) => `出金金額は ${m[1]} 以上にしてください。`],
    [/^可提现佣金不足，当前 (.+)$/, (m) => `出金可能な報酬が不足しています（現在 ${m[1]}）。`],
    [/^单笔充值金额不能低于 (.+)$/, (m) => `1 回の最低チャージ金額は ${m[1]} です。`],
  ],
};

/** Extract the server's own wording from Axios, Error, or a plain envelope. */
export function extractApiMessage(error: unknown): string {
  if (typeof error === 'string') return error.trim();
  if (axios.isAxiosError<ErrorPayload>(error)) {
    const data = error.response?.data;
    const message = data?.error ?? data?.msg ?? data?.message;
    if (typeof message === 'string' && message.trim()) return message.trim();
    if (error.message && !error.message.startsWith('Request failed with status code')) {
      return error.message.trim();
    }
    return '';
  }
  if (error instanceof Error && error.message) return error.message.trim();
  if (typeof error === 'object' && error !== null) {
    const payload = error as ErrorPayload;
    const message = payload.error ?? payload.msg ?? payload.message;
    return typeof message === 'string' ? message.trim() : '';
  }
  return '';
}

/**
 * Simplified Chinese keeps the exact API wording. Other locales receive a
 * known translation, an interpolated safe translation, or the caller's
 * localised generic fallback - never an untranslated server message.
 */
export function localizeApiMessage(message: string, locale: Locale, fallback: string): string {
  const value = message.trim();
  if (!value) return fallback;
  if (locale === 'zh') return value;

  const exact = KNOWN_MESSAGES[locale][value];
  if (exact) return exact;
  for (const [pattern, format] of PATTERN_MESSAGES[locale]) {
    const match = value.match(pattern);
    if (match) return format(match);
  }
  return fallback;
}

/** Extract and localise an API/request error in one step. */
export function localizedApiError(error: unknown, locale: Locale, fallback: string): string {
  return localizeApiMessage(extractApiMessage(error), locale, fallback);
}
