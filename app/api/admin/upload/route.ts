import { NextResponse } from 'next/server';
import { mkdir, writeFile } from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import sharp from 'sharp';
import { requireContentAdminActor } from '@/lib/admin-security';

const ALLOWED_IMAGE_TYPES = new Set(['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']);
const MAX_UPLOAD_SIZE = 5 * 1024 * 1024;
const SQUARE_UPLOADS = new Map([
  ['logo', 512],
  ['app-icon', 256],
]);

export async function POST(request: Request) {
  if (!(await requireContentAdminActor())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const data = await request.formData();
    const file: File | null = data.get('file') as unknown as File;
    const kind = String(data.get('kind') || '').trim();

    if (!file) {
      return NextResponse.json({ success: false, error: 'No file uploaded' }, { status: 400 });
    }

    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      return NextResponse.json({ success: false, error: 'Only image files are allowed' }, { status: 400 });
    }

    if (file.size > MAX_UPLOAD_SIZE) {
      return NextResponse.json({ success: false, error: 'Image must be smaller than 5MB' }, { status: 400 });
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    let output: Uint8Array = buffer;
    let extension = path.extname(file.name).toLowerCase() || '.bin';
    const squareSize = SQUARE_UPLOADS.get(kind);
    if (squareSize) {
      // Brand assets are normalized once at the upload boundary. This keeps
      // every header, login card, metadata icon and mobile menu on the same
      // square asset instead of relying on each consumer to crop differently.
      output = await sharp(buffer, { failOn: 'error' })
        .rotate()
        .resize(squareSize, squareSize, {
          fit: 'cover',
          position: 'attention',
        })
        .png({ compressionLevel: 9 })
        .toBuffer();
      extension = '.png';
    }

    const safeStem = path.basename(file.name, path.extname(file.name)).replace(/[^\w.-]/g, '_').slice(0, 80) || 'image';
    const filename = `${kind || 'image'}-${Date.now()}-${crypto.randomUUID()}-${safeStem}${extension}`;
    const uploadDir = path.join(process.cwd(), 'public/uploads');
    const filePath = path.join(uploadDir, filename);

    await mkdir(uploadDir, { recursive: true });
    await writeFile(filePath, output);

    return NextResponse.json({ 
      success: true, 
      url: `/uploads/${filename}`,
      kind: kind || 'image',
      normalized: Boolean(squareSize),
      width: squareSize || undefined,
      height: squareSize || undefined,
    });
  } catch (error) {
    console.error('Upload error:', error);
    return NextResponse.json({ success: false, error: 'Upload failed' }, { status: 500 });
  }
}
