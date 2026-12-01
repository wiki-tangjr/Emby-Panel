
import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { assertLocalImagePath, localImageOrEmpty } from '@/lib/local-assets';

export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const payments = await prisma.paymentMethod.findMany({
      orderBy: { sortOrder: 'asc' }
    });
    
    // Parse config JSON string to object
    const formattedPayments = payments.map(p => ({
      ...p,
      icon: localImageOrEmpty(p.icon),
      config: p.config ? JSON.parse(p.config) : {},
      fee_percent: p.feePercent,
      fee_fixed: p.feeFixed,
      notify_domain: p.notifyDomain,
      sort: p.sortOrder
    }));

    return NextResponse.json(formattedPayments);
  } catch (error) {
    console.error('Failed to fetch payments:', error);
    return NextResponse.json({ error: 'Failed to fetch payments' }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const body = await req.json();
    const { 
        name, 
        icon, 
        notify_domain, 
        fee_percent, 
        fee_fixed, 
        gateway, 
        config, 
        status, 
        sort 
    } = body;

    const payment = await prisma.paymentMethod.create({
      data: {
        name,
        icon: assertLocalImagePath(icon, 'icon'),
        notifyDomain: notify_domain,
        feePercent: fee_percent,
        feeFixed: fee_fixed,
        gateway,
        config: JSON.stringify(config),
        status,
        sortOrder: sort || 0
      }
    });

    return NextResponse.json({
      ...payment,
      config: JSON.parse(payment.config),
      fee_percent: payment.feePercent,
      fee_fixed: payment.feeFixed,
      notify_domain: payment.notifyDomain,
      sort: payment.sortOrder
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('local image path')) {
      return NextResponse.json({ error: '支付图标必须使用本地路径，例如 /icons/... 或 /uploads/...' }, { status: 400 });
    }
    console.error('Failed to create payment:', error);
    return NextResponse.json({ error: 'Failed to create payment' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const body = await req.json();
    const { 
        id,
        name, 
        icon, 
        notify_domain, 
        fee_percent, 
        fee_fixed, 
        gateway, 
        config, 
        status, 
        sort 
    } = body;

    if (!id) return NextResponse.json({ error: 'ID required' }, { status: 400 });

    const payment = await prisma.paymentMethod.update({
      where: { id },
      data: {
        name,
        icon: assertLocalImagePath(icon, 'icon'),
        notifyDomain: notify_domain,
        feePercent: fee_percent,
        feeFixed: fee_fixed,
        gateway,
        config: JSON.stringify(config),
        status,
        sortOrder: sort
      }
    });

    return NextResponse.json({
      ...payment,
      config: JSON.parse(payment.config),
      fee_percent: payment.feePercent,
      fee_fixed: payment.feeFixed,
      notify_domain: payment.notifyDomain,
      sort: payment.sortOrder
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('local image path')) {
      return NextResponse.json({ error: '支付图标必须使用本地路径，例如 /icons/... 或 /uploads/...' }, { status: 400 });
    }
    console.error('Failed to update payment:', error);
    return NextResponse.json({ error: 'Failed to update payment' }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) return NextResponse.json({ error: 'ID required' }, { status: 400 });

    await prisma.paymentMethod.delete({
      where: { id: parseInt(id) }
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Failed to delete payment:', error);
    return NextResponse.json({ error: 'Failed to delete payment' }, { status: 500 });
  }
}
