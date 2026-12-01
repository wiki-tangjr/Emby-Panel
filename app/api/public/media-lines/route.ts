import { NextResponse } from 'next/server';
import { listConfiguredMediaLines, toPublicMediaLine, type PublicMediaLine } from '@/lib/media/line-config';

// Lines and their customer-facing labels are editable site settings; do not
// serve a previously cached list after an operator changes the configuration.
export const dynamic = 'force-dynamic';

const fallbackLines: PublicMediaLine[] = [
  {
    id: 'local-primary',
    name: '主线路',
    description: '管理员可在后台站点设置中配置播放入口',
    enabled: false,
  },
];

export async function GET() {
  try {
    const lines = await listConfiguredMediaLines();
    return NextResponse.json(lines.length > 0 ? lines.map(toPublicMediaLine) : fallbackLines);
  } catch (error) {
    console.error('Fetch media lines failed:', error);
    return NextResponse.json(fallbackLines);
  }
}
