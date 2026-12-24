import { DataSource } from 'typeorm';

/**
 * Runs one statement on its own connection inside a transaction that stays open, so the locks
 * it took are held until the test decides how the transaction ends. This is what makes an
 * interleaving deterministic instead of a matter of timing.
 */
export async function holdOpenTransaction(db: DataSource, sql: string, params: unknown[]) {
  const runner = db.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  const [{ pid }]: [{ pid: number }] = await runner.query('SELECT pg_backend_pid() AS pid');
  await runner.query(sql, params);
  let open = true;
  const finish = (end: () => Promise<void>) => async () => {
    if (!open) return;
    open = false;
    try {
      await end();
    } finally {
      await runner.release();
    }
  };
  return {
    /** Backend process id of the session holding the locks. */
    pid,
    commit: finish(() => runner.commitTransaction()),
    rollback: finish(() => runner.rollbackTransaction()),
  };
}

/** Plays a winning accept that has not committed yet: it holds the row lock on the request. */
export function holdInFlightAccept(db: DataSource, requestId: string, providerId: string) {
  return holdOpenTransaction(
    db,
    `UPDATE service_requests SET status = 'ACCEPTED', provider_id = $1 WHERE id = $2 AND status = 'PENDING'`,
    [providerId, requestId],
  );
}

/**
 * Resolves once a session whose current statement matches `queryPattern` (ILIKE) is waiting for
 * a lock, and reports which sessions it is waiting for. Polling the lock state is the
 * synchronization point of these tests: nothing proceeds on a guess about elapsed time.
 */
export async function waitUntilWaiting(
  db: DataSource,
  queryPattern: string,
): Promise<{ pid: number; blockedBy: number[] }> {
  for (let attempt = 0; attempt < 250; attempt++) {
    const [waiting] = await db.query(
      `SELECT pid, pg_blocking_pids(pid) AS "blockedBy" FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE $1`,
      [queryPattern],
    );
    if (waiting) return waiting;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`No session running a statement like ${queryPattern} ever waited for a lock`);
}

/** Resolves once some other session is waiting for a lock on service_requests. */
export async function waitUntilBlocked(db: DataSource): Promise<void> {
  await waitUntilWaiting(db, '%service_requests%');
}
