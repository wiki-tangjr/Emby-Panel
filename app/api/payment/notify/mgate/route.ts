import { NextResponse } from 'next/server';

import { recordRejectedNotify, settleOrder } from '@/lib/payment/settlement';
import { prisma } from '@/lib/prisma';
import { MGate } from '@/lib/payment/mgate';
import { validateMGateNotify } from '@/lib/payment/notify-validation';
import { GENERIC_PAYMENT_NOTIFY_ERROR } from '@/lib/safe-error';

export const dynamic = 'force-dynamic';

const GATEWAY = 'mgate';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function remoteAddr(req: Request): string | null {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.headers.get('x-real-ip');
}

export async function POST(req: Request) {
  const ip = remoteAddr(req);
  let params: Record<string, unknown> = {};
  let orderId: number | null = null;

  try {
    try {
      const body: unknown = await req.json();
      if (!isRecord(body)) throw new Error('not an object');
      params = body;
    } catch {
      await recordRejectedNotify({
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: {},
        message: '回调内容不是合法 JSON',
        remoteAddr: ip,
      });
      return new NextResponse('fail', { status: 400 });
    }

    if (params?.status !== 'PAID') {
      orderId = Number.isInteger(Number(params?.order_id)) ? Number(params.order_id) : null;
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'notify',
        result: 'ignored',
        payload: params,
        message: `status=${params?.status || '(empty)'}`,
        remoteAddr: ip,
      });
      return new NextResponse('success');
    }

    orderId = Number(params?.order_id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      await recordRejectedNotify({
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: params,
        message: '缺少或非法的 order_id',
        remoteAddr: ip,
      });
      return new NextResponse('fail', { status: 400 });
    }

    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: params,
        message: '订单不存在',
        remoteAddr: ip,
      });
      return new NextResponse('fail', { status: 400 });
    }

    const details = order.details ? JSON.parse(order.details) : {};
    const paymentMethod = await prisma.paymentMethod.findUnique({
      where: { id: details.payment_method_id ?? details.paymentMethodId },
    });

    if (!paymentMethod) {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: params,
        message: '找不到订单关联的支付方式配置',
        remoteAddr: ip,
      });
      return new NextResponse('fail', { status: 400 });
    }

    const config = JSON.parse(paymentMethod.config);
    const mgate = new MGate(config);
    if (!mgate.verify(params)) {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'signature_failed',
        result: 'failed',
        payload: params,
        message: '签名校验失败',
        remoteAddr: ip,
      });
      return new NextResponse('fail', { status: 400 });
    }

    const binding = validateMGateNotify(params, order, config);
    if (!binding.ok) {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: binding.event,
        result: 'failed',
        payload: params,
        message: binding.message,
        remoteAddr: ip,
      });
      return new NextResponse('fail', { status: 400 });
    }

    const result = await settleOrder({
      orderId,
      gateway: GATEWAY,
      tradeNo: binding.tradeNo,
      remoteAddr: ip,
    });

    if (!result.ok) {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: params,
        message: result.state === 'not_recharge' ? '订单类型不是充值' : '订单不存在',
        remoteAddr: ip,
      });
      return new NextResponse('fail', { status: 400 });
    }

    if (result.state === 'duplicate') {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'notify',
        result: 'duplicate',
        payload: params,
        message: '订单已结算，忽略重复回调',
        remoteAddr: ip,
      });
    }

    return new NextResponse('success');
  } catch (error) {
    console.error('MGate notify error:', error);
    await recordRejectedNotify({
      orderId,
      gateway: GATEWAY,
      event: 'notify',
      result: 'failed',
      payload: params || {},
      message: GENERIC_PAYMENT_NOTIFY_ERROR,
      remoteAddr: ip,
    });
    return new NextResponse('fail', { status: 500 });
  }
}
