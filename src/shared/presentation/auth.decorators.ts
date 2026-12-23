import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import { Actor, Role } from '../domain/actor';

export const IS_PUBLIC = 'isPublic';
/** Opts a route out of the global AuthGuard. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ROLES = 'roles';
export const Roles = (...roles: Role[]) => SetMetadata(ROLES, roles);

/** The Actor that AuthGuard attached to the request after verifying the token. */
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): Actor => ctx.switchToHttp().getRequest().user,
);
