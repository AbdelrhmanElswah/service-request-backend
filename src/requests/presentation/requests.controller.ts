import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { ApiBearerAuth } from '@nestjs/swagger';
import { Role } from '../../shared/domain/actor';
import type { Actor } from '../../shared/domain/actor';
import { Coordinates } from '../../shared/domain/coordinates';
import { CurrentUser, Roles } from '../../shared/presentation/auth.decorators';
import { PaginationQueryDto } from '../../shared/presentation/pagination-query.dto';
import { AcceptRequestCommand } from '../application/commands/accept-request.handler';
import { CancelRequestCommand } from '../application/commands/cancel-request.handler';
import { CompleteRequestCommand } from '../application/commands/complete-request.handler';
import { CreateRequestCommand } from '../application/commands/create-request.handler';
import { GetCustomerRequestsQuery } from '../application/queries/get-customer-requests.handler';
import { GetProviderRequestsQuery } from '../application/queries/get-provider-requests.handler';
import { GetRequestByIdQuery } from '../application/queries/get-request-by-id.handler';
import { CreateRequestDto } from './create-request.dto';

@ApiBearerAuth()
@Controller('requests')
export class RequestsController {
  constructor(
    private readonly commands: CommandBus,
    private readonly queries: QueryBus,
  ) {}

  @Post()
  @Roles(Role.CUSTOMER)
  create(@CurrentUser() user: Actor, @Body() dto: CreateRequestDto) {
    return this.commands.execute(
      new CreateRequestCommand(
        user.id,
        new Coordinates(dto.pickupLat, dto.pickupLng),
        new Coordinates(dto.destinationLat, dto.destinationLng),
      ),
    );
  }

  @Get()
  list(@CurrentUser() user: Actor, @Query() query: PaginationQueryDto) {
    const page = query.toPageRequest();
    return user.role === Role.CUSTOMER
      ? this.queries.execute(new GetCustomerRequestsQuery(user.id, page))
      : this.queries.execute(new GetProviderRequestsQuery(user.id, page));
  }

  @Get(':id')
  getById(@CurrentUser() user: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.queries.execute(new GetRequestByIdQuery(id, user));
  }

  @Post(':id/accept')
  @HttpCode(200)
  @Roles(Role.PROVIDER)
  accept(@CurrentUser() user: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.commands.execute(new AcceptRequestCommand(id, user.id));
  }

  @Post(':id/complete')
  @HttpCode(200)
  @Roles(Role.PROVIDER)
  complete(@CurrentUser() user: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.commands.execute(new CompleteRequestCommand(id, user.id));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Roles(Role.CUSTOMER)
  cancel(@CurrentUser() user: Actor, @Param('id', ParseUUIDPipe) id: string) {
    return this.commands.execute(new CancelRequestCommand(id, user.id));
  }
}
