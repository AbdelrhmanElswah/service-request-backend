import { Body, Controller, Patch } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { ApiBearerAuth } from '@nestjs/swagger';
import { Role } from '../../shared/domain/actor';
import type { Actor } from '../../shared/domain/actor';
import { CurrentUser, Roles } from '../../shared/presentation/auth.decorators';
import { UpdateProviderAvailabilityCommand } from '../application/update-provider-availability.handler';
import { AvailabilityDto } from './availability.dto';

@ApiBearerAuth()
@Controller('providers')
export class ProvidersController {
  constructor(private readonly commands: CommandBus) {}

  @Patch('me/availability')
  @Roles(Role.PROVIDER)
  setAvailability(@CurrentUser() user: Actor, @Body() dto: AvailabilityDto) {
    return this.commands.execute(new UpdateProviderAvailabilityCommand(user.id, dto.isAvailable));
  }
}
