import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A request can never be assigned to the user who created it.
 *
 * The API cannot produce such a row: an account has one role, customers create and providers
 * accept. Nothing in the schema said so, though, and a row written before a role was changed,
 * or by any other path, could be accepted by its own creator. The constraint makes the rule
 * hold whatever wrote the data. An unassigned request passes, since NULL compares as unknown.
 */
export class ProviderIsNotCustomer1766707200000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    // Fails, changing nothing, if a violating row already exists: that row needs a decision,
    // not a silent fix.
    await q.query(`
      ALTER TABLE service_requests
        ADD CONSTRAINT provider_is_not_customer CHECK (provider_id <> customer_id)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE service_requests DROP CONSTRAINT provider_is_not_customer`);
  }
}
