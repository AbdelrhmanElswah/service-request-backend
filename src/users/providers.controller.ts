import { Body, Controller, Patch } from '@nestjs/common';
import { ApiBearerAuth } from '@nestjs/swagger';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { CurrentUser, Roles } from '../auth/decorators';
import type { AuthUser } from '../auth/decorators';
import { AvailabilityDto } from './availability.dto';
import { Role, User } from './user.entity';

@ApiBearerAuth()
@Controller('providers')
export class ProvidersController {
  constructor(@InjectRepository(User) private readonly users: Repository<User>) {}

  @Patch('me/availability')
  @Roles(Role.PROVIDER)
  async setAvailability(@CurrentUser() user: AuthUser, @Body() dto: AvailabilityDto) {
    await this.users.update(user.sub, { isAvailable: dto.isAvailable });
    return { id: user.sub, isAvailable: dto.isAvailable };
  }
}
