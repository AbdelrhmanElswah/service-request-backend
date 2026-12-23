import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Supports keyset pagination ordered by (created_at DESC, id DESC).
 * The assignment constraints (one_active_request_per_provider, provider_matches_status)
 * are not touched.
 */
export class PaginationIndexes1766534400000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    // A cursor carries created_at as a JavaScript timestamp, which has millisecond precision.
    // Storing microseconds would let two rows differ only in digits the cursor cannot express,
    // and the row comparison would then skip or repeat rows.
    await q.query(`ALTER TABLE service_requests ALTER COLUMN created_at TYPE timestamptz(3)`);

    // Each list filters by one column and reads in (created_at DESC, id DESC) order, so each
    // index leads with that filter and continues with the sort key. They replace the three
    // single-purpose indexes of the first migration.
    await q.query(`DROP INDEX service_requests_customer_idx`);
    await q.query(`DROP INDEX service_requests_provider_idx`);
    await q.query(`DROP INDEX service_requests_pending_idx`);
    await q.query(`
      CREATE INDEX service_requests_customer_page_idx
        ON service_requests (customer_id, created_at DESC, id DESC)`);
    await q.query(`
      CREATE INDEX service_requests_provider_page_idx
        ON service_requests (provider_id, created_at DESC, id DESC) WHERE provider_id IS NOT NULL`);
    await q.query(`
      CREATE INDEX service_requests_pending_page_idx
        ON service_requests (created_at DESC, id DESC) WHERE status = 'PENDING'`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX service_requests_pending_page_idx`);
    await q.query(`DROP INDEX service_requests_provider_page_idx`);
    await q.query(`DROP INDEX service_requests_customer_page_idx`);
    await q.query(`CREATE INDEX service_requests_customer_idx ON service_requests (customer_id)`);
    await q.query(`CREATE INDEX service_requests_provider_idx ON service_requests (provider_id)`);
    await q.query(`
      CREATE INDEX service_requests_pending_idx
        ON service_requests (created_at) WHERE status = 'PENDING'`);
    await q.query(`ALTER TABLE service_requests ALTER COLUMN created_at TYPE timestamptz`);
  }
}
