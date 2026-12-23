import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersModule } from '../users';
import { AcceptRequestHandler } from './application/commands/accept-request.handler';
import { CancelRequestHandler } from './application/commands/cancel-request.handler';
import { CompleteRequestHandler } from './application/commands/complete-request.handler';
import { CreateRequestHandler } from './application/commands/create-request.handler';
import { GetCustomerRequestsHandler } from './application/queries/get-customer-requests.handler';
import { GetProviderRequestsHandler } from './application/queries/get-provider-requests.handler';
import { GetRequestByIdHandler } from './application/queries/get-request-by-id.handler';
import { REQUEST_READ_REPOSITORY } from './application/request-read.repository';
import { REQUEST_REPOSITORY } from './domain/request.repository';
import { ServiceRequestOrmEntity } from './infrastructure/service-request.orm-entity';
import { TypeOrmRequestReadRepository } from './infrastructure/typeorm-request-read.repository';
import { TypeOrmRequestRepository } from './infrastructure/typeorm-request.repository';
import { RequestsController } from './presentation/requests.controller';

@Module({
  // UsersModule provides ProviderAvailabilityReader, which the read side uses for visibility.
  imports: [UsersModule, TypeOrmModule.forFeature([ServiceRequestOrmEntity])],
  controllers: [RequestsController],
  providers: [
    { provide: REQUEST_REPOSITORY, useClass: TypeOrmRequestRepository },
    { provide: REQUEST_READ_REPOSITORY, useClass: TypeOrmRequestReadRepository },
    CreateRequestHandler,
    AcceptRequestHandler,
    CompleteRequestHandler,
    CancelRequestHandler,
    GetRequestByIdHandler,
    GetCustomerRequestsHandler,
    GetProviderRequestsHandler,
  ],
})
export class RequestsModule {}
