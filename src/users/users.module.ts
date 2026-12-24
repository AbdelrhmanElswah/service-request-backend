import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UpdateProviderAvailabilityHandler } from './application/update-provider-availability.handler';
import {
  PROVIDER_AVAILABILITY_READER,
  USER_CREDENTIALS_READER,
  USER_REPOSITORY,
  USER_ROLE_READER,
} from './application/user.repository';
import { TypeOrmUserRepository } from './infrastructure/typeorm-user.repository';
import { UserOrmEntity } from './infrastructure/user.orm-entity';
import { ProvidersController } from './presentation/providers.controller';

@Module({
  imports: [TypeOrmModule.forFeature([UserOrmEntity])],
  controllers: [ProvidersController],
  providers: [
    { provide: USER_REPOSITORY, useClass: TypeOrmUserRepository },
    { provide: USER_CREDENTIALS_READER, useExisting: USER_REPOSITORY },
    { provide: USER_ROLE_READER, useExisting: USER_REPOSITORY },
    { provide: PROVIDER_AVAILABILITY_READER, useExisting: USER_REPOSITORY },
    UpdateProviderAvailabilityHandler,
  ],
  // Other modules get narrow read-only ports, never the repository itself.
  exports: [USER_CREDENTIALS_READER, USER_ROLE_READER, PROVIDER_AVAILABILITY_READER],
})
export class UsersModule {}
