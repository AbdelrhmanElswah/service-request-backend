import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Role } from '../../shared/domain/actor';
import { IS_PUBLIC, ROLES } from '../../shared/presentation/auth.decorators';
import { TOKEN_SERVICE } from '../application/auth.ports';
import type { TokenService } from '../application/auth.ports';

// Registered globally: every route needs a valid token unless it is marked @Public().
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(TOKEN_SERVICE) private readonly tokens: TokenService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    const actor = scheme === 'Bearer' && token ? await this.tokens.verify(token) : null;
    // A message makes Nest add the "error" field, so these bodies have the same shape as every other error.
    if (!actor) throw new UnauthorizedException('Missing or invalid access token');
    req.user = actor;

    const roles = this.reflector.getAllAndOverride<Role[]>(ROLES, targets);
    if (roles && !roles.includes(actor.role)) {
      throw new ForbiddenException('You do not have permission to perform this action');
    }
    return true;
  }
}
