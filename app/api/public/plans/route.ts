import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';

// Team settlements create their own inactive rows; keep any legacy active
// team rows out of the public self-service catalogue as well.
const PUBLIC_PLAN_CYCLES = ['month', 'quarter', 'year'];

export async function GET() {
  try {
    const plans = await prisma.plan.findMany({
      where: { isActive: true, cycle: { in: PUBLIC_PLAN_CYCLES } },
      orderBy: { sortOrder: 'asc' }
    });
    return NextResponse.json(plans);
  } catch (error) {
    return NextResponse.json({ error: 'Failed to fetch plans' }, { status: 500 });
  }
}
