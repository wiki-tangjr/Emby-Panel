import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

import { prisma } from '@/lib/prisma';
import { safeSiteUrl } from '@/lib/safe-link';
import { formatTrafficGB } from '@/lib/notify';
import { encryptCredential } from '@/lib/credential-vault';
import { validateLocalPassword } from '@/lib/password-policy';
import { addDays } from '@/lib/payment/subscription';
import { withWriteRetry } from '@/lib/db-transaction';
import { enqueueSubscriptionDeliveryTask, makeLocalDeliverySnapshot } from '@/lib/upstream-delivery';
import { getTelegramConfig, type TelegramReplyMarkup } from '@/lib/telegram';
import { getCurrencyDisplay } from '@/lib/currency-server';

/**
 * Telegram is a second customer surface. Every capability has a server-side
 * switch, and every account operation is tied to the bound chat id. URLs in Bot
 * replies always point to the white-label site; provider origins never enter a
 * message or an inline keyboard.
 */
export const TG_CMD_KEYS = {
  info: 'tg_cmd_info_enabled',
  invite: 'tg_cmd_invite_enabled',
  website: 'tg_cmd_website_enabled',
  plans: 'tg_cmd_plans_enabled',
  purchase: 'tg_cmd_purchase_enabled',
  playback: 'tg_cmd_playback_enabled',
  request: 'tg_cmd_request_enabled',
  contact: 'tg_cmd_contact_enabled',
  register: 'tg_cmd_register_enabled',
} as const;

export const DEFAULT_INVITE_TEMPLATE =
  '🔥 {site_name} 优质观影服务\n🚀 4K秒开，海量资源\n🎁 注册即送免费时长！\n\n👇 点击下方链接注册：\n{link}';

const CMD_INFO = /^\/(?:info|start_info)(?:@\w+)?$/i;
const CMD_INVITE = /^\/(?:invite|invites)(?:@\w+)?$/i;
const CMD_WEBSITE = /^\/(?:website|site|url)(?:@\w+)?$/i;
const CMD_MENU = /^\/(?:menu|help|菜单|帮助)(?:@\w+)?$/i;
const CMD_PLANS = /^\/(?:plans|plan|套餐)(?:@\w+)?$/i;
const CMD_PURCHASE = /^\/(?:buy|purchase|购买)(?:@\w+)?(?:\s+(\d+))?$/i;
const CMD_PLAYBACK = /^\/(?:play|stream|播放)(?:@\w+)?(?:\s+([\w-]+))?$/i;
const CMD_REQUEST = /^\/(?:request|求片)(?:@\w+)?(?:\s+(.+))?$/i;
const CMD_CONTACT = /^\/(?:contact|客服|联系)(?:@\w+)?$/i;
const CMD_REGISTER = /^\/(?:register|signup|注册)(?:@\w+)?$/i;
const CMD_CANCEL = /^\/(?:cancel|取消)(?:@\w+)?$/i;
const LABEL_INFO = /^(账户信息|账号信息|查询账户)$/;
const LABEL_INVITE = /^(获取邀请|邀请链接|我的邀请)$/;
const LABEL_WEBSITE = /^(访问官网|官网|网站)$/;
const LABEL_PLANS = /^(套餐|套餐列表|购买套餐)$/;
const LABEL_PLAYBACK = /^(播放入口|播放链接)$/;
const LABEL_REQUEST = /^求片$/;
const LABEL_CONTACT = /^(联系客服|客服|联系方式)$/;

export type BotCommandReply = { text: string; replyMarkup?: TelegramReplyMarkup } | null;

async function getSettings(keys: string[]) {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: keys } } });
  return Object.fromEntries(rows.map((row) => [row.key, (row.value ?? '').trim()])) as Record<string, string>;
}

function cmdOn(settings: Record<string, string>, key: string) {
  return settings[key] !== 'false';
}

export type BotMenuState = {
  info: boolean;
  invite: boolean;
  website: boolean;
  plans: boolean;
  purchase: boolean;
  playback: boolean;
  request: boolean;
  contact: boolean;
  register: boolean;
  siteUrl: string;
  siteName: string;
};

function menuState(settings: Record<string, string>, config: Awaited<ReturnType<typeof getTelegramConfig>>): BotMenuState {
  return {
    info: cmdOn(settings, TG_CMD_KEYS.info),
    invite: cmdOn(settings, TG_CMD_KEYS.invite),
    website: cmdOn(settings, TG_CMD_KEYS.website),
    // New capabilities default off so an existing deployment does not suddenly
    // expose a purchase/registration flow before an operator reviews it.
    plans: settings[TG_CMD_KEYS.plans] === 'true',
    purchase: settings[TG_CMD_KEYS.purchase] === 'true',
    playback: settings[TG_CMD_KEYS.playback] === 'true',
    request: settings[TG_CMD_KEYS.request] === 'true',
    contact: settings[TG_CMD_KEYS.contact] === 'true',
    register: settings[TG_CMD_KEYS.register] === 'true',
    siteUrl: safeSiteUrl(settings.site_url || config.siteUrl || ''),
    siteName: settings.site_name || settings.site_title || config.siteName || '本站',
  };
}

export async function getBotMenuState(): Promise<BotMenuState> {
  const [settings, config] = await Promise.all([getSettings(Object.values(TG_CMD_KEYS)), getTelegramConfig()]);
  return menuState(settings, config);
}

export function buildBotMenu(state: BotMenuState): TelegramReplyMarkup | null {
  const rows: Array<Array<{ text: string }>> = [];
  const account = [...(state.info ? [{ text: '账户信息' }] : []), ...(state.invite ? [{ text: '获取邀请' }] : [])];
  if (account.length) rows.push(account);
  if (state.website) rows.push([{ text: '访问官网' }]);
  const shop = [...(state.plans ? [{ text: '套餐列表' }] : []), ...(state.contact ? [{ text: '联系客服' }] : [])];
  if (shop.length) rows.push(shop);
  const service = [...(state.playback ? [{ text: '播放入口' }] : []), ...(state.request ? [{ text: '求片' }] : [])];
  if (service.length) rows.push(service);
  return rows.length ? { keyboard: rows, resize_keyboard: true } : null;
}

export function renderInviteTemplate(template: string, vars: Record<string, string>) {
  const normalized = template.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n');
  return normalized.replace(/\{(\w+)\}/g, (match, name: string) => vars[name] === undefined ? match : vars[name]);
}

function formatDate(date: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

async function accountInfoText(userId: number, siteName: string, walletSymbol: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { username: true, expireDate: true, trafficUsed: true, trafficLimit: true, balance: true, plan: { select: { name: true } } },
  });
  if (!user) return null;
  const expire = user.expireDate ? formatDate(user.expireDate) + (user.expireDate.getTime() < Date.now() ? '（已到期）' : '') : '无到期时间';
  const traffic = user.trafficLimit && user.trafficLimit > 0 ? `${formatTrafficGB(user.trafficUsed || 0)} / ${user.trafficLimit} GB` : '不限流量';
  return [`👤 账户信息 · ${siteName}`, `账号：${user.username}`, `套餐：${user.plan?.name || '未订阅套餐'}`, `到期：${expire}`, `流量：${traffic}`, `余额：${walletSymbol}${user.balance.toFixed(2)}`].join('\n');
}

async function inviteLink(userId: number, siteUrl: string) {
  const code = await prisma.inviteCode.findFirst({ where: { ownerId: userId }, orderBy: { id: 'asc' }, select: { code: true } });
  return code && siteUrl ? `${siteUrl}/signup?invite=${code.code}` : null;
}

const NOT_BOUND_TEXT = '请先在网站的「账户安全 → Telegram → 添加」中生成绑定链接并完成绑定，之后就能在这里查询账户信息。';

async function boundUser(chatId: string) {
  return prisma.user.findFirst({ where: { telegramId: chatId }, select: { id: true, username: true } });
}

async function purchaseWithBalance(userId: number, planId: number, walletSymbol: string) {
  const plan = await prisma.plan.findFirst({ where: { id: planId, isActive: true } });
  if (!plan) throw new Error('套餐不存在或已下架，请发送 /plans 查看当前套餐。');
  return withWriteRetry(async (tx) => {
    const current = await tx.user.findUnique({ where: { id: userId } });
    if (!current) throw new Error('用户不存在');
    if (current.planId && current.expireDate && current.expireDate > new Date() && current.planId !== plan.id) throw new Error('当前已有其他生效套餐，请在官网完成切换。');
    if (current.balance < plan.price) throw new Error(`余额不足，还差 ${walletSymbol}${(plan.price - current.balance).toFixed(2)}，请先在官网充值。`);
    const expire = addDays(current.expireDate && current.expireDate > new Date() ? current.expireDate : new Date(), plan.duration);
    const updated = await tx.user.update({ where: { id: userId }, data: { balance: { decrement: plan.price }, planId: plan.id, expireDate: expire, trafficLimit: plan.traffic, cancelledAt: null } });
    const order = await tx.order.create({ data: { userId, amount: plan.price, type: 'plan_purchase', status: 'success', details: JSON.stringify({ source: 'telegram', planId: plan.id, planName: plan.name, days: plan.duration }) } });
    await enqueueSubscriptionDeliveryTask({ db: tx, orderId: order.id, userId, payload: { action: 'renew', planId: plan.id, planName: plan.name, trafficLimit: plan.traffic, days: plan.duration, expireDate: expire.toISOString(), upstreamMemberId: current.uhdMemberId, localSnapshot: makeLocalDeliverySnapshot({ orderType: 'plan_purchase', userBefore: current, userAfter: updated }) } });
    return { plan, updated, expire };
  });
}

async function requestTitle(userId: number, username: string, title: string) {
  const clean = title.trim().slice(0, 200);
  if (!clean) throw new Error('请提供片名。');
  const tmdbId = `telegram-${crypto.createHash('sha256').update(clean.toLowerCase()).digest('hex').slice(0, 24)}`;
  const topic = await prisma.mediaRequestTopic.upsert({ where: { mediaType_tmdbId: { mediaType: 'movie', tmdbId } }, update: {}, create: { id: crypto.randomUUID(), mediaType: 'movie', tmdbId, title: clean } });
  await prisma.mediaRequestItem.create({ data: { id: crypto.randomUUID(), topicId: topic.id, userId, userName: username, requestType: 'missing', content: `Telegram 求片：${clean}`, status: 'pending', autoComplete: true } });
  return clean;
}

/** Complete short-lived conversational flows such as registration and求片. */
export async function handleBotConversation(chatId: string, rawText: string): Promise<BotCommandReply> {
  const text = rawText.trim();
  if (CMD_CANCEL.test(text)) {
    await prisma.telegramBotSession.deleteMany({ where: { chatId } });
    return { text: '已取消当前操作。' };
  }
  const session = await prisma.telegramBotSession.findUnique({ where: { chatId } });
  if (!session || session.expiresAt.getTime() < Date.now()) {
    if (session) await prisma.telegramBotSession.delete({ where: { chatId } }).catch(() => undefined);
    return null;
  }
  let payload: Record<string, string> = {};
  try { payload = JSON.parse(session.payload || '{}'); } catch { payload = {}; }
  if (session.state === 'register_username') {
    if (!/^[A-Za-z0-9_.-]{3,64}$/.test(text)) return { text: '用户名格式不正确，请重新输入，或发送 /cancel 取消。' };
    if (await prisma.user.findUnique({ where: { username: text }, select: { id: true } })) return { text: '这个用户名已存在，请换一个。' };
    await prisma.telegramBotSession.update({ where: { chatId }, data: { state: 'register_password', payload: JSON.stringify({ username: text }) } });
    return { text: '请输入登录密码（至少 8 位），或发送 /cancel 取消。' };
  }
  if (session.state === 'register_password') {
    const error = validateLocalPassword(text, { label: 'new' });
    if (error) return { text: `${error}，请重新输入，或发送 /cancel 取消。` };
    if (!payload.username) return { text: '注册状态已失效，请重新发送 /register。' };
    const existing = await prisma.user.findFirst({ where: { telegramId: chatId }, select: { username: true } });
    if (existing) { await prisma.telegramBotSession.delete({ where: { chatId } }); return { text: `此 Telegram 已绑定账号 ${existing.username}。` }; }
    const hash = await bcrypt.hash(text, 10);
    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { username: payload.username!, password: hash, plainPassword: encryptCredential(text), telegramId: chatId, role: 'user', balance: 0, commissionBalance: 0, createdAt: new Date(), updatedAt: new Date() }, select: { id: true, username: true } });
      await tx.inviteCode.create({ data: { code: `tg-${crypto.randomBytes(8).toString('hex')}`, ownerId: user.id } });
      await tx.telegramBotSession.delete({ where: { chatId } });
      return user;
    });
    return { text: `注册成功，账号 ${created.username} 已绑定此 Telegram。请在官网充值或选择套餐后开始使用。` };
  }
  if (session.state === 'request_title') {
    const user = await boundUser(chatId);
    await prisma.telegramBotSession.delete({ where: { chatId } });
    if (!user) return { text: NOT_BOUND_TEXT };
    const title = await requestTitle(user.id, user.username, text);
    return { text: `已提交求片：${title}\n客服处理后会在网站和 Telegram 通知你。` };
  }
  return null;
}

export async function handleBotCommand(chatId: string, rawText: string): Promise<BotCommandReply> {
  const text = rawText.trim();
  const isInfo = CMD_INFO.test(text) || LABEL_INFO.test(text);
  const isInvite = CMD_INVITE.test(text) || LABEL_INVITE.test(text);
  const isWebsite = CMD_WEBSITE.test(text) || LABEL_WEBSITE.test(text);
  const isMenu = CMD_MENU.test(text);
  const isPlans = CMD_PLANS.test(text) || LABEL_PLANS.test(text);
  const purchaseMatch = text.match(CMD_PURCHASE);
  const isPurchase = Boolean(purchaseMatch);
  const playbackMatch = text.match(CMD_PLAYBACK);
  const isPlayback = Boolean(playbackMatch) || LABEL_PLAYBACK.test(text);
  const requestMatch = text.match(CMD_REQUEST);
  const isRequest = Boolean(requestMatch) || LABEL_REQUEST.test(text);
  const isContact = CMD_CONTACT.test(text) || LABEL_CONTACT.test(text);
  const isRegister = CMD_REGISTER.test(text);
  if (!isInfo && !isInvite && !isWebsite && !isMenu && !isPlans && !isPurchase && !isPlayback && !isRequest && !isContact && !isRegister) return null;

  const [settings, config] = await Promise.all([
    getSettings([...Object.values(TG_CMD_KEYS), 'tg_invite_template', 'site_name', 'site_title', 'site_url', 'contact_wechat', 'contact_email', 'contact_other', 'tg_support_url', 'tg_group_url', 'tg_channel_url']),
    getTelegramConfig(),
  ]);
  const state = menuState(settings, config);
  const { symbol: walletSymbol } = await getCurrencyDisplay();
  const menu = buildBotMenu(state);
  const markup = menu ? { replyMarkup: menu } : {};
  if (isMenu) return { text: `👋 欢迎使用 ${state.siteName} 助手！点击下方菜单管理你的账户。`, ...markup };
  if (isInfo && !state.info) return { text: '账户信息查询功能已由管理员关闭。', ...markup };
  if (isInvite && !state.invite) return { text: '邀请链接功能已由管理员关闭。', ...markup };
  if (isWebsite && !state.website) return { text: '官网入口已由管理员关闭。', ...markup };
  if (isPlans && !state.plans) return { text: '套餐查询功能已由管理员关闭。', ...markup };
  if (isPurchase && !state.purchase) return { text: 'Bot 购买功能已由管理员关闭。', ...markup };
  if (isPlayback && !state.playback) return { text: '播放入口功能已由管理员关闭。', ...markup };
  if (isRequest && !state.request) return { text: '求片功能已由管理员关闭。', ...markup };
  if (isContact && !state.contact) return { text: '客服信息功能已由管理员关闭。', ...markup };
  if (isRegister && !state.register) return { text: 'Telegram 注册功能已由管理员关闭。', ...markup };

  if (isRegister) {
    const existing = await boundUser(chatId);
    if (existing) return { text: `此 Telegram 已绑定账号 ${existing.username}，无需重复注册。`, ...markup };
    await prisma.telegramBotSession.upsert({ where: { chatId }, update: { state: 'register_username', payload: '{}', expiresAt: new Date(Date.now() + 15 * 60 * 1000) }, create: { chatId, state: 'register_username', payload: '{}', expiresAt: new Date(Date.now() + 15 * 60 * 1000) } });
    return { text: '请输入要注册的用户名（3-64 位字母、数字、下划线、点或短横线）。', ...markup };
  }

  const bound = await boundUser(chatId);
  if (isInfo) return { text: bound ? (await accountInfoText(bound.id, state.siteName, walletSymbol) || NOT_BOUND_TEXT) : NOT_BOUND_TEXT, ...markup };
  if (isInvite) {
    if (!bound) return { text: NOT_BOUND_TEXT, ...markup };
    const link = await inviteLink(bound.id, state.siteUrl);
    if (!link) return { text: '还没有可用的邀请链接，请到网站的「邀请返利」页面查看。', ...markup };
    return { text: renderInviteTemplate(settings.tg_invite_template || DEFAULT_INVITE_TEMPLATE, { link, site_name: state.siteName }), ...markup };
  }
  if (isContact) {
    const links = [settings.tg_support_url ? `Telegram 客服：${settings.tg_support_url}` : '', settings.contact_wechat ? `微信客服：${settings.contact_wechat}` : '', settings.contact_email ? `邮箱：${settings.contact_email}` : '', settings.tg_group_url ? `用户群：${settings.tg_group_url}` : '', settings.tg_channel_url ? `频道：${settings.tg_channel_url}` : '', settings.contact_other ? `其他：${settings.contact_other}` : ''].filter(Boolean);
    return { text: [`📮 联系方式 · ${state.siteName}`, ...(links.length ? links : ['管理员尚未配置客服联系方式'])].join('\n'), ...markup };
  }
  if (isWebsite) {
    if (!state.siteUrl) return { text: '管理员还没有配置站点地址，暂时无法给出官网入口。', ...markup };
    return { text: `🌐 ${state.siteName} 官网：${state.siteUrl}`, replyMarkup: { inline_keyboard: [[{ text: `访问 ${state.siteName}`, url: state.siteUrl }]] } };
  }
  if (isPlans) {
    const plans = await prisma.plan.findMany({ where: { isActive: true }, orderBy: { sortOrder: 'desc' }, take: 12, select: { id: true, name: true, price: true, duration: true, traffic: true } });
    const lines = plans.map((plan) => `${plan.id}. ${plan.name} · ${walletSymbol}${plan.price.toFixed(2)} / ${plan.duration}天 · ${plan.traffic > 0 ? `${plan.traffic}GB` : '不限流量'}`);
    const keyboard = plans.length && state.siteUrl ? { inline_keyboard: plans.map((plan) => [{ text: `购买 ${plan.name}`, url: `${state.siteUrl}/pricing?plan=${plan.id}` }]) } : undefined;
    return { text: [`🛒 套餐列表 · ${state.siteName}`, ...(lines.length ? lines : ['暂无可售套餐']), '发送 /buy 套餐ID 可使用余额购买。'].join('\n'), ...(keyboard ? { replyMarkup: keyboard } : markup) };
  }
  if (isPurchase) {
    if (!bound) return { text: NOT_BOUND_TEXT, ...markup };
    const planId = Number(purchaseMatch?.[1] || 0);
    if (!planId) return { text: '请使用 /buy 套餐ID，或发送 /plans 查看套餐。', ...markup };
    try {
      const result = await purchaseWithBalance(bound.id, planId, walletSymbol);
      return { text: `购买成功：${result.plan.name}\n到期：${result.expire.toISOString().slice(0, 10)}\n余额：${walletSymbol}${result.updated.balance.toFixed(2)}`, ...markup };
    } catch (error) {
      return { text: error instanceof Error ? error.message : '购买失败', ...markup };
    }
  }
  if (isPlayback) {
    if (!bound) return { text: NOT_BOUND_TEXT, ...markup };
    const mediaId = playbackMatch?.[1];
    if (!mediaId) return { text: `请输入播放内容 ID，例如 /play m-0001${state.siteUrl ? `\n或打开 ${state.siteUrl}/stream` : ''}`, ...markup };
    const item = await prisma.mediaItem.findUnique({ where: { id: mediaId }, select: { id: true, title: true } });
    if (!item) return { text: '找不到这个片源 ID，请到官网片库查看。', ...markup };
    const url = state.siteUrl ? `${state.siteUrl}/stream/play?media=${encodeURIComponent(item.id)}` : `/stream/play?media=${encodeURIComponent(item.id)}`;
    return { text: `▶️ ${item.title}\n${url}`, ...markup };
  }
  if (isRequest) {
    if (!bound) return { text: NOT_BOUND_TEXT, ...markup };
    if (!requestMatch?.[1]?.trim()) {
      await prisma.telegramBotSession.upsert({ where: { chatId }, update: { state: 'request_title', payload: '{}', expiresAt: new Date(Date.now() + 15 * 60 * 1000) }, create: { chatId, state: 'request_title', payload: '{}', expiresAt: new Date(Date.now() + 15 * 60 * 1000) } });
      return { text: '请输入想看的片名，或发送 /cancel 取消。', ...markup };
    }
    const title = await requestTitle(bound.id, bound.username, requestMatch[1]);
    return { text: `已提交求片：${title}\n客服处理后会在网站和 Telegram 通知你。`, ...markup };
  }
  return null;
}
