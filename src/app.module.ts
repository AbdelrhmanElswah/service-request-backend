import { Module, ValidationPipe } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_PIPE } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from './auth/auth.module';
import { Init1766448000000 } from './migrations/1766448000000-init';
import { RequestsModule } from './requests/requests.module';
import { ServiceRequest } from './requests/service-request.entity';
import { User } from './users/user.entity';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres' as const,
        // Jest sets NODE_ENV=test, so the tests can never truncate the dev database.
        url: config.getOrThrow<string>(
          process.env.NODE_ENV === 'test' ? 'TEST_DATABASE_URL' : 'DATABASE_URL',
        ),
        entities: [User, ServiceRequest],
        migrations: [Init1766448000000],
        // shortcut: migrations run on boot, move them to a deploy step once there is more than one instance
        migrationsRun: true,
      }),
    }),
    AuthModule,
    UsersModule,
    RequestsModule,
  ],
  providers: [
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
    },
  ],
})
export class AppModule {}
