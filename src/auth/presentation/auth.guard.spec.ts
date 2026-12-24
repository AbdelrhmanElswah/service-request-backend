import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Actor, Role } from '../../shared/domain/actor';
import { Public, Roles } from '../../shared/presentation/auth.decorators';
import { AuthGuard } from './auth.guard';

// The guard with in-memory ports: which role a token claims, and which role is stored.
describe('AuthGuard', () => {
  const [customer, provider, deleted, retired] = ['customer-id', 'provider-id', 'deleted-id', 'retired-id'];
  const stored: Record<string, string> = { [customer]: Role.CUSTOMER, [provider]: Role.PROVIDER, [retired]: 'ADMIN' };
  const lookups: string[] = [];

  const guard = new AuthGuard(
    {
      issue: async () => '',
      // A token here is "<user id>:<claimed role>", and anything else is unusable.
      verify: async (token) => {
        const [id, role] = token.split(':');
        return role ? { id, role: role as Role } : null;
      },
    },
    {
      findRoleById: async (id) => {
        lookups.push(id);
        return (stored[id] as Role | undefined) ?? null;
      },
    },
    new Reflector(),
  );

  class Routes {
    @Public()
    open() {}
    anyRole() {}
    @Roles(Role.PROVIDER)
    providersOnly() {}
  }
  const call = async (route: keyof Routes, authorization?: string) => {
    const req: { headers: { authorization?: string }; user?: Actor } = { headers: { authorization } };
    const ctx = {
      getHandler: () => Routes.prototype[route],
      getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    return { allowed: await guard.canActivate(ctx), user: req.user };
  };

  beforeEach(() => (lookups.length = 0));

  it.each([
    ['a customer', customer, Role.CUSTOMER],
    ['a provider', provider, Role.PROVIDER],
  ])('lets %s in when the token claims the role that is stored', async (_who, id, role) => {
    expect(await call('anyRole', `Bearer ${id}:${role}`)).toEqual({ allowed: true, user: { id, role } });
  });

  it.each([
    ['a customer claims to be a provider', `${customer}:${Role.PROVIDER}`],
    ['a provider claims to be a customer', `${provider}:${Role.CUSTOMER}`],
    ['the user no longer exists', `${deleted}:${Role.CUSTOMER}`],
    // A token can only claim a known role (the token service rejects any other), so a stored
    // role outside the two can never equal the claim.
    ['the stored role is not one this API knows', `${retired}:${Role.CUSTOMER}`],
    ['the stored role is not one this API knows, claimed as provider', `${retired}:${Role.PROVIDER}`],
  ])('answers 401 when %s', async (_case, token) => {
    // Also on the route the claimed role would be allowed on: the claim alone opens nothing.
    for (const route of ['anyRole', 'providersOnly'] as const) {
      await expect(call(route, `Bearer ${token}`)).rejects.toBeInstanceOf(UnauthorizedException);
    }
  });

  it('answers 403 when the stored role, confirmed, is not allowed on the route', async () => {
    await expect(call('providersOnly', `Bearer ${customer}:${Role.CUSTOMER}`)).rejects.toBeInstanceOf(ForbiddenException);
    expect((await call('providersOnly', `Bearer ${provider}:${Role.PROVIDER}`)).allowed).toBe(true);
  });

  it('reads the stored role once per authenticated request, and not at all without a usable token', async () => {
    await call('anyRole', `Bearer ${customer}:${Role.CUSTOMER}`);
    expect(lookups).toEqual([customer]);

    lookups.length = 0;
    await call('open');
    await expect(call('anyRole')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(call('anyRole', 'Bearer unusable')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(call('anyRole', `Basic ${customer}:${Role.CUSTOMER}`)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(lookups).toEqual([]);
  });
});
