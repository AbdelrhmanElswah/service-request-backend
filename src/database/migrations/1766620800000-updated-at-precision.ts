import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Gives updated_at the millisecond precision created_at already has.
 *
 * Both columns default to now(), which has microseconds. created_at (timestamptz(3)) was
 * rounded to the millisecond by PostgreSQL, while updated_at kept its microseconds and had
 * them cut off when read. A new request could therefore report a createdAt one millisecond
 * after its updatedAt. With the same type, both are rounded the same way.
 */
export class UpdatedAtPrecision1766620800000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE service_requests ALTER COLUMN updated_at TYPE timestamptz(3)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE service_requests ALTER COLUMN updated_at TYPE timestamptz`);
  }
}
