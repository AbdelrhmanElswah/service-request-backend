import { DataSource } from 'typeorm';

/**
 * Plays a winning accept that has not committed yet: a second connection updates the request
 * inside an open transaction, so it holds the row lock until the test decides how it ends.
 * This makes the interleaving of two accepts deterministic instead of a matter of timing.
 */
export async function holdInFlightAccept(db: DataSource, requestId: string, providerId: string) {
  const runner = db.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  await runner.query(
    `UPDATE service_requests SET status = 'ACCEPTED', provider_id = $1 WHERE id = $2 AND status = 'PENDING'`,
    [providerId, requestId],
  );
  const finish = (end: () => Promise<void>) => async () => {
    try {
      await end();
    } finally {
      await runner.release();
    }
  };
  return {
    commit: finish(() => runner.commitTransaction()),
    rollback: finish(() => runner.rollbackTransaction()),
  };
}

/** Resolves once some other session is waiting for a lock on service_requests. */
export async function waitUntilBlocked(db: DataSource): Promise<void> {
  for (let attempt = 0; attempt < 250; attempt++) {
    const [{ waiting }] = await db.query(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%service_requests%'`,
    );
    if (waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('No session ever waited for the row lock: the second accept did not block');
}
