
import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { existingLocalImageOrEmpty } from '@/lib/local-assets.server';

export async function GET() {
  try {
    const configSetting = await prisma.systemSetting.findUnique({
      where: { key: 'payment_types_config' }
    });

    let paymentConfig = { enableRmb: true, enableCrypto: true };
    if (configSetting) {
      try {
        paymentConfig = JSON.parse(configSetting.value);
      } catch (e) {}
    }

    const methods = await prisma.paymentMethod.findMany({
      where: {
        status: 'active'
      },
      orderBy: {
        sortOrder: 'asc'
      },
      select: {
        id: true,
        name: true,
        icon: true,
        gateway: true,
        feePercent: true,
        feeFixed: true,
        // Do NOT select 'config' to avoid exposing secrets
      }
    });

    // Filter based on config
    const filteredMethods = methods.filter(m => {
      if (m.gateway === 'epay') return paymentConfig.enableRmb;
      if (m.gateway === 'coinbase' || m.gateway === 'mgate') return paymentConfig.enableCrypto;
      return true;
    });

    return NextResponse.json(filteredMethods.map((method) => ({
      ...method,
      icon: existingLocalImageOrEmpty(method.icon),
    })));
  } catch (error) {
    console.error('Failed to fetch payment methods:', error);
    return NextResponse.json({ error: 'Failed to fetch payment methods' }, { status: 500 });
  }
}
