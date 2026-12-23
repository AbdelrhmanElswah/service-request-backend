import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { CurrentUser, Roles } from '../auth/decorators';
import type { AuthUser } from '../auth/decorators';
import { Role } from '../users/user.entity';
import { CreateRequestDto } from './create-request.dto';
import { RequestsService } from './requests.service';

@ApiBearerAuth()
@Controller('requests')
export class RequestsController {
  constructor(private readonly requests: RequestsService) {}

  @Post()
  @Roles(Role.CUSTOMER)
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateRequestDto) {
    return this.requests.create(user.sub, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.requests.list(user);
  }

  @Post(':id/accept')
  @HttpCode(200)
  @Roles(Role.PROVIDER)
  accept(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.accept(id, user.sub);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @Roles(Role.PROVIDER)
  complete(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.complete(id, user.sub);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Roles(Role.CUSTOMER)
  cancel(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.requests.cancel(id, user.sub);
  }
}
