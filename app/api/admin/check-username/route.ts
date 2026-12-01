import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';

export async function GET(req: Request) {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  const { searchParams } = new URL(req.url);
  const username = searchParams.get('username');

  if (!username) {
      return NextResponse.json({ error: 'Username is required' }, { status: 400 });
  }

  if (username.length < 3 || username.length > 16) {
      return NextResponse.json({ available: false, message: '用户名长度必须在 3-16 个字符之间' });
  }

  try {
      // 1. Check local DB
      const existingUser = await prisma.user.findFirst({
          where: { username }
      });

      if (existingUser) {
          return NextResponse.json({ available: false, message: '用户名已存在 (本地)' });
      }

      return NextResponse.json({ available: true });
  } catch (error) {
      console.error('Check username failed:', error);
      return NextResponse.json({ error: 'Failed to check username' }, { status: 500 });
  }
}
