
import { NextResponse } from 'next/server';
import { resolveSuperAdminActor } from '@/lib/admin-security';
import { BackupError, createDatabaseBackup, deleteDatabaseBackup, listDatabaseBackups } from '@/lib/database-backup';

/**
 * Backup failures split into "the admin asked for something impossible" (400/404)
 * and "the machine failed" (500). Only the latter deserves a stack trace in the log.
 */
function backupErrorResponse(error: unknown, fallbackMessage: string) {
  if (error instanceof BackupError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error(fallbackMessage, error);
  return NextResponse.json({ error: fallbackMessage.replace(/:$/, '') }, { status: 500 });
}

export async function GET() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    return NextResponse.json({ backups: listDatabaseBackups() });
  } catch (error) {
    return backupErrorResponse(error, 'Failed to list backups');
  }
}

export async function POST() {
  const auth = await resolveSuperAdminActor();
  if (auth.response) return auth.response;

  try {
    const backup = await createDatabaseBackup('manual', auth.actor.id);

    return NextResponse.json({ 
        success: true, 
        backup,
    });
  } catch (error) {
    return backupErrorResponse(error, 'Backup failed');
  }
}

export async function DELETE(req: Request) {
    const auth = await resolveSuperAdminActor();
    if (auth.response) return auth.response;

    try {
        const { searchParams } = new URL(req.url);
        const filename = searchParams.get('filename');

        if (!filename) {
            return NextResponse.json({ error: 'Filename is required' }, { status: 400 });
        }

        deleteDatabaseBackup(filename, auth.actor.id);
        return NextResponse.json({ success: true });

    } catch (error) {
        return backupErrorResponse(error, 'Delete backup failed');
    }
}

