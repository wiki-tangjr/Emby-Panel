import { NextResponse } from 'next/server';

import { recordRejectedNotify, settleOrder } from '@/lib/payment/settlement';
import { prisma } from '@/lib/prisma';
import { EPay } from '@/lib/payment/epay';
import { validateEPayNotify } from '@/lib/payment/notify-validation';
import { GENERIC_PAYMENT_NOTIFY_ERROR } from '@/lib/safe-error';

export const dynamic = 'force-dynamic';

const GATEWAY = 'epay';

function remoteAddr(req: Request): string | null {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.headers.get('x-real-ip');
}

export async function GET(req: Request) {
  return handleNotify(req);
}

export async function POST(req: Request) {
  return handleNotify(req);
}

async function handleNotify(req: Request) {
  const ip = remoteAddr(req);
  const params: Record<string, string> = Object.fromEntries(new URL(req.url).searchParams.entries());
  let orderId: number | null = null;

  try {
    if (req.method === 'POST') {
      try {
        const formData = await req.formData();
        formData.forEach((value, key) => {
          params[key] = value.toString();
        });
      } catch {
        // Not form-encoded; query params only.
      }
    }

    const outTradeNo = params.out_trade_no;
    const parsedOrderId = Number(outTradeNo);
    orderId = Number.isInteger(parsedOrderId) ? parsedOrderId : null;

    // Non-success notifications are acked without settling, but still logged so
    // a stuck order can be diagnosed from the console.
    if (params.trade_status !== 'TRADE_SUCCESS') {
      await recordRejectedNotify({
        orderId: Number.isInteger(orderId) ? orderId : null,
        gateway: GATEWAY,
        event: 'notify',
        result: 'ignored',
        payload: params,
        message: `trade_status=${params.trade_status || '(empty)'}`,
        remoteAddr: ip,
      });
      return new NextResponse('success');
    }

    if (orderId === null || orderId <= 0) {
      await recordRejectedNotify({
        gateway: GATEWAY,
        event: 'notify',
        result: 'failed',
        payload: params,
        message: '缺少或非法的 out_trade_no',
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
    const epay = new EPay(config);
    if (!epay.verify(params)) {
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

    const binding = validateEPayNotify(params, order, config);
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
    console.error('EPay notify error:', error);
    await recordRejectedNotify({
      orderId,
      gateway: GATEWAY,
      event: 'notify',
      result: 'failed',
      payload: params,
      message: GENERIC_PAYMENT_NOTIFY_ERROR,
      remoteAddr: ip,
    });
    return new NextResponse('fail', { status: 500 });
  }
}
