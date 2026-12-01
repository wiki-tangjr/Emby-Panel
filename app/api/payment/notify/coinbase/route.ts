import { NextResponse } from 'next/server';

import { recordRejectedNotify, settleOrder } from '@/lib/payment/settlement';
import { prisma } from '@/lib/prisma';
import { Coinbase } from '@/lib/payment/coinbase';
import { validateCoinbaseNotify } from '@/lib/payment/notify-validation';
import { GENERIC_PAYMENT_NOTIFY_ERROR } from '@/lib/safe-error';

export const dynamic = 'force-dynamic';

const GATEWAY = 'coinbase';

type CoinbaseEvent = {
  type?: unknown;
  data?: {
    id?: unknown;
    code?: unknown;
    metadata?: { order_id?: unknown };
    pricing?: { local?: { amount?: unknown; currency?: unknown } };
  };
};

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
  let rawBody = '';
  let orderId: number | null = null;

  try {
    rawBody = await req.text();
    const signature = req.headers.get('X-CC-Webhook-Signature');

    let event: CoinbaseEvent | null = null;
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (!isRecord(parsed)) throw new Error('not an object');
      event = parsed as CoinbaseEvent;
    } catch {
      await recordRejectedNotify({
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: rawBody,
        message: '回调内容不是合法 JSON',
        remoteAddr: ip,
      });
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    if (!signature) {
      const parsedOrderId = Number(event?.data?.metadata?.order_id);
      orderId = Number.isInteger(parsedOrderId) ? parsedOrderId : null;
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: event,
        message: '缺少 webhook 签名头',
        remoteAddr: ip,
      });
      return NextResponse.json({ error: 'No signature' }, { status: 400 });
    }

    // Ack every non-confirmed event, but keep a trace for stuck orders.
    if (event?.type !== 'charge:confirmed') {
      const parsedOrderId = Number(event?.data?.metadata?.order_id);
      orderId = Number.isInteger(parsedOrderId) ? parsedOrderId : null;
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: String(event?.type || 'notify'),
        result: 'ignored',
        payload: event,
        message: '非 charge:confirmed 事件，仅记录不结算',
        remoteAddr: ip,
      });
      return NextResponse.json({ received: true });
    }

    orderId = Number(event?.data?.metadata?.order_id);
    if (!Number.isInteger(orderId) || orderId <= 0) {
      await recordRejectedNotify({
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: event,
        message: '缺少或非法的 metadata.order_id',
        remoteAddr: ip,
      });
      return NextResponse.json({ error: 'Missing order id' }, { status: 400 });
    }

    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: event,
        message: '订单不存在',
        remoteAddr: ip,
      });
      return NextResponse.json({ error: 'Order not found' }, { status: 400 });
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
        payload: event,
        message: '找不到订单关联的支付方式配置',
        remoteAddr: ip,
      });
      return NextResponse.json({ error: 'Payment method not found' }, { status: 400 });
    }

    const coinbase = new Coinbase(JSON.parse(paymentMethod.config));
    if (!coinbase.verify(rawBody, signature)) {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'signature_failed',
        result: 'failed',
        payload: event,
        message: 'HMAC 签名校验失败',
        remoteAddr: ip,
      });
      return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
    }

    const binding = validateCoinbaseNotify(event, order);
    if (!binding.ok) {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: binding.event,
        result: 'failed',
        payload: event,
        message: binding.message,
        remoteAddr: ip,
      });
      return NextResponse.json({ error: 'Callback does not match order' }, { status: 400 });
    }

    const result = await settleOrder({ orderId, gateway: GATEWAY, tradeNo: binding.tradeNo, remoteAddr: ip });

    if (!result.ok) {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: event,
        message: result.state === 'not_recharge' ? '订单类型不是充值' : '订单不存在',
        remoteAddr: ip,
      });
      return NextResponse.json({ error: 'Cannot settle order' }, { status: 400 });
    }

    if (result.state === 'duplicate') {
      await recordRejectedNotify({
        orderId,
        gateway: GATEWAY,
        event: 'notify',
        result: 'duplicate',
        payload: event,
        message: '订单已结算，忽略重复回调',
        remoteAddr: ip,
      });
    }

    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('Coinbase notify error:', error);
    await recordRejectedNotify({
      orderId,
      gateway: GATEWAY,
      event: 'notify',
      result: 'failed',
      payload: rawBody || '{}',
      message: GENERIC_PAYMENT_NOTIFY_ERROR,
      remoteAddr: ip,
    });
    return NextResponse.json({ error: 'Internal Error' }, { status: 500 });
  }
}
