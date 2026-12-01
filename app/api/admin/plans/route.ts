import { NextResponse } from 'next/server';
import { ADMIN_FORBIDDEN, ADMIN_UNAUTHORIZED, requireAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';

/** Plan field bounds, kept in one place so create and update can never disagree. */
const LIMITS = {
  nameLength: 40,
  summaryLength: 200,
  featuresLength: 4000,
  price: 1_000_000,
  duration: 3650,
  traffic: 1_024_000,
  memberQuota: 100,
  activeVideoDeliveryLimit: 1000,
  loginDeviceLimit: 100,
  sortOrder: 1_000_000,
} as const;

const CYCLES = ['month', 'year'] as const;

/** Columns an admin may write; used to tell a real update from an empty body. */
const WRITABLE = [
  'name', 'price', 'yearlyPrice', 'duration', 'traffic', 'features', 'summary', 'cycle',
  'memberQuota', 'activeVideoDeliveryLimit', 'loginDeviceLimit', 'sortOrder',
  'isPopular', 'isActive', 'cnOptimized', 'isFamily',
] as const;

function fail(msg: string, status = 400) {
  return NextResponse.json({ error: msg }, { status });
}

/** Keep the route-handler boundary identical to the proxy's super-admin rule. */
async function superAdminDenied() {
  if (!(await getSession())) return ADMIN_UNAUTHORIZED;
  return (await requireAdminActor()) ? null : ADMIN_FORBIDDEN;
}

function toInt(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : fallback;
}

/**
 * Strict field validation: out-of-range input is rejected instead of silently
 * clamped, matching how the upstream member API treats `trafficLimit`.
 * Every writable Plan column is accepted so the console can build family and
 * China-optimized tiers, not just plain monthly ones.
 */
function parsePlanPayload(body: Record<string, unknown>, opts: { partial?: boolean } = {}) {
  const partial = Boolean(opts.partial);
  const has = (key: string) => body[key] !== undefined && body[key] !== null;
  const data: Record<string, unknown> = {};

  if (!partial || has('name')) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return { error: '请填写订阅名称' };
    if (name.length > LIMITS.nameLength) return { error: `订阅名称不能超过 ${LIMITS.nameLength} 个字符` };
    data.name = name;
  }

  if (!partial || has('price')) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price < 0) return { error: '月付价格必须是不小于 0 的数字' };
    if (price > LIMITS.price) return { error: `月付价格不能超过 ${LIMITS.price}` };
    data.price = price;
  }

  if (!partial || has('yearlyPrice')) {
    const raw = body.yearlyPrice;
    if (raw === null || raw === undefined || raw === '') {
      data.yearlyPrice = null;
    } else {
      const yearly = Number(raw);
      if (!Number.isFinite(yearly) || yearly < 0) return { error: '年付价格必须是不小于 0 的数字' };
      if (yearly > LIMITS.price) return { error: `年付价格不能超过 ${LIMITS.price}` };
      data.yearlyPrice = yearly;
    }
  }

  if (!partial || has('duration')) {
    const duration = toInt(body.duration, 30);
    if (!Number.isInteger(duration) || duration < 1) return { error: '有效期天数必须是大于 0 的整数' };
    if (duration > LIMITS.duration) return { error: `有效期天数不能超过 ${LIMITS.duration}` };
    data.duration = duration;
  }

  if (!partial || has('traffic')) {
    const traffic = toInt(body.traffic, 0);
    if (!Number.isInteger(traffic) || traffic < 0) return { error: '流量限制必须是不小于 0 的整数（GB）' };
    if (traffic > LIMITS.traffic) return { error: `流量限制不能超过 ${LIMITS.traffic} GB` };
    data.traffic = traffic;
  }

  if (!partial || has('features')) {
    const features = typeof body.features === 'string' ? body.features : '';
    if (features.length > LIMITS.featuresLength) return { error: `订阅特性不能超过 ${LIMITS.featuresLength} 个字符` };
    data.features = features;
  }

  if (!partial || has('summary')) {
    const summary = body.summary === null || body.summary === undefined ? '' : String(body.summary).trim();
    if (summary.length > LIMITS.summaryLength) return { error: `套餐简介不能超过 ${LIMITS.summaryLength} 个字符` };
    data.summary = summary || null;
  }

  if (!partial || has('cycle')) {
    const cycle = String(body.cycle ?? 'month').trim() || 'month';
    if (!(CYCLES as readonly string[]).includes(cycle)) return { error: '订阅周期只能是 month 或 year' };
    data.cycle = cycle;
  }

  if (!partial || has('memberQuota')) {
    const memberQuota = toInt(body.memberQuota, 0);
    if (!Number.isInteger(memberQuota) || memberQuota < 0) return { error: '下级账号数量必须是不小于 0 的整数' };
    if (memberQuota > LIMITS.memberQuota) return { error: `下级账号数量不能超过 ${LIMITS.memberQuota}` };
    data.memberQuota = memberQuota;
  }

  if (!partial || has('activeVideoDeliveryLimit')) {
    const limit = toInt(body.activeVideoDeliveryLimit, 0);
    if (!Number.isInteger(limit) || limit < 0) return { error: '并发播放数必须是不小于 0 的整数' };
    if (limit > LIMITS.activeVideoDeliveryLimit) return { error: `并发播放数不能超过 ${LIMITS.activeVideoDeliveryLimit}` };
    data.activeVideoDeliveryLimit = limit;
  }

  if (!partial || has('loginDeviceLimit')) {
    const limit = toInt(body.loginDeviceLimit, 10);
    if (!Number.isInteger(limit) || limit < 1) return { error: '登录设备数必须是大于 0 的整数' };
    if (limit > LIMITS.loginDeviceLimit) return { error: `登录设备数不能超过 ${LIMITS.loginDeviceLimit}` };
    data.loginDeviceLimit = limit;
  }

  if (!partial || has('sortOrder')) {
    const sortOrder = toInt(body.sortOrder, 0);
    if (!Number.isInteger(sortOrder)) return { error: '排序权重必须是整数' };
    if (Math.abs(sortOrder) > LIMITS.sortOrder) return { error: `排序权重绝对值不能超过 ${LIMITS.sortOrder}` };
    data.sortOrder = sortOrder;
  }

  for (const key of ['isPopular', 'isActive', 'cnOptimized', 'isFamily'] as const) {
    if (!partial || has(key)) data[key] = Boolean(body[key]);
  }

  // A family tier without seats cannot promise shared sub-accounts on the card.
  if (data.isFamily === true) {
    const quota = has('memberQuota') ? toInt(body.memberQuota, 0) : Number(data.memberQuota ?? 0);
    if (!quota || quota < 1) return { error: '代理商套餐必须设置至少 1 个下级账号数量' };
  }

  // The yearly price only takes effect at a 12-month purchase; a yearly price
  // above 12x monthly would silently charge users more than the sticker.
  if (data.yearlyPrice != null && data.price != null) {
    const monthly = Number(data.price);
    const yearly = Number(data.yearlyPrice);
    if (monthly > 0 && yearly > monthly * 12) return { error: '年付价格不能高于月付价格的 12 倍' };
  }

  return { data };
}

export async function GET() {
  const denied = await superAdminDenied();
  if (denied) return denied;

  const plans = await prisma.plan.findMany({ orderBy: { sortOrder: 'desc' } });
  return NextResponse.json(plans);
}

export async function POST(req: Request) {
  const denied = await superAdminDenied();
  if (denied) return denied;

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail('请求体不是合法的 JSON');

  const parsed = parsePlanPayload(body);
  if ('error' in parsed) return fail(String(parsed.error));

  try {
    const plan = await prisma.plan.create({ data: parsed.data as never });
    return NextResponse.json(plan);
  } catch (error) {
    console.error('Plan create failed:', error);
    return fail('创建订阅失败', 500);
  }
}

export async function PUT(req: Request) {
  const denied = await superAdminDenied();
  if (denied) return denied;

  const { searchParams } = new URL(req.url);
  const id = Number(searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0) return fail('缺少有效的订阅 ID');

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail('请求体不是合法的 JSON');

  const existing = await prisma.plan.findUnique({ where: { id } });
  if (!existing) return fail('订阅不存在', 404);

  const touched = WRITABLE.some((key) => body[key] !== undefined);
  if (!touched) return fail('请至少提交一个需要修改的字段');

  // Partial updates are validated against the merged row, so flipping a single
  // flag can never smuggle an invalid combination past the cross-field rules.
  const merged: Record<string, unknown> = {
    ...existing,
    yearlyPrice: existing.yearlyPrice ?? null,
    summary: existing.summary ?? null,
    features: existing.features ?? '',
  };
  for (const key of WRITABLE) if (body[key] !== undefined) merged[key] = body[key];

  const parsed = parsePlanPayload(merged);
  if ('error' in parsed) return fail(String(parsed.error));

  try {
    const plan = await prisma.plan.update({ where: { id }, data: parsed.data as never });
    return NextResponse.json(plan);
  } catch (error) {
    console.error('Plan update failed:', error);
    return fail('更新订阅失败', 500);
  }
}

export async function DELETE(req: Request) {
  const denied = await superAdminDenied();
  if (denied) return denied;

  const { searchParams } = new URL(req.url);
  const id = Number(searchParams.get('id'));
  if (!Number.isInteger(id) || id <= 0) return fail('缺少有效的订阅 ID');

  const existing = await prisma.plan.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return fail('订阅不存在', 404);

  // Users keep their purchased plan, so deleting it would orphan their record.
  const inUse = await prisma.user.count({ where: { planId: id } });
  if (inUse > 0) {
    return fail(`已有 ${inUse} 位用户订阅此套餐，请先下架而不是删除`, 409);
  }

  try {
    await prisma.plan.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch (error) {
    // A concurrent delete still lands here; report it as "gone", never as 500.
    if ((error as { code?: string })?.code === 'P2025') return fail('订阅不存在', 404);
    console.error('Plan delete failed:', error);
    return fail('删除订阅失败', 500);
  }
}
