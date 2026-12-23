import { MigrationInterface, QueryRunner } from 'typeorm';

export class Init1766448000000 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TYPE user_role AS ENUM ('CUSTOMER', 'PROVIDER')`);
    await q.query(
      `CREATE TYPE request_status AS ENUM ('PENDING', 'ACCEPTED', 'COMPLETED', 'CANCELLED')`,
    );
    await q.query(`
      CREATE TABLE users (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email         text NOT NULL UNIQUE,
        password_hash text NOT NULL,
        role          user_role NOT NULL,
        is_available  boolean NOT NULL DEFAULT false,
        created_at    timestamptz NOT NULL DEFAULT now()
      )`);
    await q.query(`
      CREATE TABLE service_requests (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_id     uuid NOT NULL REFERENCES users (id),
        provider_id     uuid REFERENCES users (id),
        pickup_lat      double precision NOT NULL,
        pickup_lng      double precision NOT NULL,
        destination_lat double precision NOT NULL,
        destination_lng double precision NOT NULL,
        status          request_status NOT NULL DEFAULT 'PENDING',
        created_at      timestamptz NOT NULL DEFAULT now(),
        updated_at      timestamptz NOT NULL DEFAULT now(),
        -- A request has a provider exactly when it has been accepted.
        CONSTRAINT provider_matches_status
          CHECK ((provider_id IS NOT NULL) = (status IN ('ACCEPTED', 'COMPLETED')))
      )`);
    // The database itself refuses a second active request for the same provider.
    await q.query(`
      CREATE UNIQUE INDEX one_active_request_per_provider
        ON service_requests (provider_id) WHERE status = 'ACCEPTED'`);
    await q.query(`CREATE INDEX service_requests_customer_idx ON service_requests (customer_id)`);
    await q.query(`CREATE INDEX service_requests_provider_idx ON service_requests (provider_id)`);
    await q.query(`
      CREATE INDEX service_requests_pending_idx
        ON service_requests (created_at) WHERE status = 'PENDING'`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE service_requests`);
    await q.query(`DROP TABLE users`);
    await q.query(`DROP TYPE request_status`);
    await q.query(`DROP TYPE user_role`);
  }
}
