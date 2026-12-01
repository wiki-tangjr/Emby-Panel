import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';

const RETRYABLE_SQLITE_ERROR =
  /database is locked|SQLITE_BUSY|SQLITE_LOCKED|write conflict|deadlock/i;

type WriteQueueGlobal = typeof globalThis & {
  __embyWriteTransactionQueue?: Promise<void>;
};

const writeQueueGlobal = globalThis as WriteQueueGlobal;

function isRetryableTransactionError(error: unknown, callbackStarted: boolean) {
  // A P1008 raised before the callback starts means the transaction could not
  // acquire/start at all, so replaying the callback is safe. Once the callback
  // has run, retrying a timeout could repeat a committed write whose response
  // was lost, so it is deliberately allowed to fail instead.
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P1008') {
    return !callbackStarted;
  }
  if (
    error instanceof Prisma.PrismaClientKnownRequestError
    && error.code === 'P2034'
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return RETRYABLE_SQLITE_ERROR.test(message);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * SQLite has one writer per database file. Serializing interactive write
 * transactions in-process prevents a burst of requests from spending their
 * entire maxWait budget fighting over that lock. Cross-process writers still
 * rely on the bounded retry below.
 */
function enqueueWriteTransaction<T>(operation: () => Promise<T>): Promise<T> {
  const previous = writeQueueGlobal.__embyWriteTransactionQueue ?? Promise.resolve();
  const result = previous.then(operation, operation);

  // Keep the tail settled so one failed transaction cannot poison the queue.
  writeQueueGlobal.__embyWriteTransactionQueue = result.then(
    () => undefined,
    () => undefined,
  );

  return result;
}

async function runWriteTransaction<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  attempts: number,
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let callbackStarted = false;
    try {
      return await prisma.$transaction(async (tx) => {
        callbackStarted = true;
        return fn(tx);
      }, {
        maxWait: 10_000,
        timeout: 15_000,
      });
    } catch (error) {
      lastError = error;
      if (!isRetryableTransactionError(error, callbackStarted) || attempt === attempts) throw error;

      // Exponential backoff with a small stagger keeps a burst of callers from
      // repeatedly colliding on the same SQLite write lock.
      const backoff = 50 * 2 ** (attempt - 1);
      await sleep(backoff + Math.floor(Math.random() * 25));
    }
  }

  throw lastError;
}

/**
 * Run an interactive write transaction and retry only lock/conflict failures.
 *
 * SQLite has a single writer. Prisma can surface a concurrent writer as P2034
 * or `database is locked` even though the transaction itself is sound. Retrying
 * those errors preserves a deterministic 200/400 response without ever treating
 * a business failure as retryable.
 */
export async function withWriteRetry<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  { attempts = 5 }: { attempts?: number } = {},
): Promise<T> {
  return enqueueWriteTransaction(() => runWriteTransaction(fn, attempts));
}
