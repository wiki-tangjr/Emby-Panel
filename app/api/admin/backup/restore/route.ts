
import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { prisma } from '@/lib/prisma';
import { assertValidBackupFilename, BackupError, restoreDatabaseBackup } from '@/lib/database-backup';

export async function POST(req: Request) {
    const auth = await resolveSuperAdminActor();
    if (auth.response) return auth.response;
    const session = auth.actor;

    try {
        const body = await req.json();
        const { filename } = body;

        if (!filename) {
            return NextResponse.json({ error: 'Filename is required' }, { status: 400 });
        }

        // Validate before disconnecting: a bad filename must answer 400 without
        // tearing down (and rebuilding) the shared Prisma connection.
        assertValidBackupFilename(filename);

        // Release this route's SQLite handle before the transactional in-place restore.
        await prisma.$disconnect();
        try {
            const result = await restoreDatabaseBackup(filename, session.id);
            return NextResponse.json({ success: true, message: 'Database restored successfully', ...result });
        } finally {
            await prisma.$connect();
        }
    } catch (error) {
        if (error instanceof BackupError) {
            return NextResponse.json({ error: error.message }, { status: error.status });
        }
        console.error('Restore failed:', error);
        return NextResponse.json({ error: 'Restore failed' }, { status: 500 });
    }
}

