import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../users/user.entity';
import { RequestsController } from './requests.controller';
import { RequestsService } from './requests.service';
import { ServiceRequest } from './service-request.entity';

@Module({
  imports: [TypeOrmModule.forFeature([ServiceRequest, User])],
  controllers: [RequestsController],
  providers: [RequestsService],
})
export class RequestsModule {}
