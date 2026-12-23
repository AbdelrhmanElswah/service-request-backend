import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { Public } from '../../shared/presentation/auth.decorators';
import { LoginCommand } from '../application/login.handler';
import { LoginDto } from './login.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly commands: CommandBus) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: LoginDto) {
    return this.commands.execute(new LoginCommand(dto.email, dto.password));
  }
}
