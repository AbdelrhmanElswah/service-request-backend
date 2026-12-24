import { Actor, Role } from '../../shared/domain/actor';
import { UnauthorizedError } from '../../shared/domain/domain-error';
import { LoginCommand, LoginHandler } from './login.handler';

// The handler runs against in-memory stand-ins for its three ports: no database, no bcrypt, no JWT.
describe('LoginHandler', () => {
  const provider = { id: 'provider-1', role: Role.PROVIDER, passwordHash: 'hashed:secret' };
  const issuedFor: Actor[] = [];
  const compared: string[] = [];

  const handler = new LoginHandler(
    { findCredentialsByEmail: async (email) => (email === 'known@example.com' ? provider : null) },
    {
      hash: async (plain) => `hashed:${plain}`,
      verify: async (plain, hash) => {
        compared.push(hash);
        return hash === `hashed:${plain}`;
      },
    },
    {
      issue: async (actor) => {
        issuedFor.push(actor);
        return `token-for-${actor.id}`;
      },
      verify: async () => null,
    },
  );

  beforeEach(() => {
    issuedFor.length = 0;
    compared.length = 0;
  });

  it('issues a token for the id and role of the user who logged in', async () => {
    const result = await handler.execute(new LoginCommand('known@example.com', 'secret'));

    expect(result).toEqual({ accessToken: 'token-for-provider-1' });
    expect(issuedFor).toEqual([{ id: 'provider-1', role: Role.PROVIDER }]);
  });

  it('rejects a wrong password without issuing a token', async () => {
    await expect(handler.execute(new LoginCommand('known@example.com', 'wrong'))).rejects.toThrow(UnauthorizedError);
    expect(issuedFor).toEqual([]);
  });

  it('answers an unknown email exactly like a wrong password', async () => {
    const wrongPassword = await handler.execute(new LoginCommand('known@example.com', 'wrong')).catch((e) => e);
    const unknownEmail = await handler.execute(new LoginCommand('nobody@example.com', 'secret')).catch((e) => e);

    expect(unknownEmail).toBeInstanceOf(UnauthorizedError);
    expect(unknownEmail.message).toBe(wrongPassword.message);
  });

  // Skipping the comparison for an unknown email would answer faster and reveal that it is unknown.
  it('compares a password hash for an unknown email too, against a hash that no password matches', async () => {
    await handler.execute(new LoginCommand('known@example.com', 'wrong')).catch(() => undefined);
    await handler.execute(new LoginCommand('nobody@example.com', 'secret')).catch(() => undefined);
    await handler.execute(new LoginCommand('nobody@example.com', '')).catch(() => undefined);

    expect(compared).toHaveLength(3);
    expect(compared[0]).toBe(provider.passwordHash);
    expect(compared[1]).not.toBe(provider.passwordHash);
    expect(compared[2]).toBe(compared[1]);
    expect(issuedFor).toEqual([]);
  });
});
