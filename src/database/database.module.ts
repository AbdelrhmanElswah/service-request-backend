import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Init1766448000000 } from './migrations/1766448000000-init';
import { PaginationIndexes1766534400000 } from './migrations/1766534400000-pagination-indexes';
import { UpdatedAtPrecision1766620800000 } from './migrations/1766620800000-updated-at-precision';
import { ProviderIsNotCustomer1766707200000 } from './migrations/1766707200000-provider-is-not-customer';

/** The PostgreSQL connection. Feature modules register their own persistence models. */
@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres' as const,
        // Jest sets NODE_ENV=test, so the tests can never truncate the dev database.
        url: config.getOrThrow<string>(
          process.env.NODE_ENV === 'test' ? 'TEST_DATABASE_URL' : 'DATABASE_URL',
        ),
        // Each module registers its own persistence models through TypeOrmModule.forFeature.
        autoLoadEntities: true,
        migrations: [
          Init1766448000000,
          PaginationIndexes1766534400000,
          UpdatedAtPrecision1766620800000,
          ProviderIsNotCustomer1766707200000,
        ],
        // PostgreSQL waits for a row lock for ever by default. Every connection of the pool gets
        // a limit instead; a statement that exceeds it fails with SQLSTATE 55P03, which the
        // exception filter answers as 503 "please retry".
        extra: { lock_timeout: config.get<string>('DB_LOCK_TIMEOUT_MS', '5000') },
        // shortcut: migrations run on boot, move them to a deploy step once there is more than one instance
        migrationsRun: true,
      }),
    }),
  ],
})
export class DatabaseModule {}
