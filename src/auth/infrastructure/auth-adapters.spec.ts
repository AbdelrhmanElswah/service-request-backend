import { JwtService } from '@nestjs/jwt';
import { Role } from '../../shared/domain/actor';
import { BcryptPasswordHasher } from './bcrypt-password-hasher';
import { JwtTokenService } from './jwt-token-service';

// The adapters are exercised against the real libraries they wrap.
describe('BcryptPasswordHasher', () => {
  const hasher = new BcryptPasswordHasher();

  it('verifies the password it hashed and nothing else', async () => {
    const hash = await hasher.hash('password123');

    expect(hash).not.toContain('password123');
    expect(await hasher.verify('password123', hash)).toBe(true);
    expect(await hasher.verify('password124', hash)).toBe(false);
  });

  it('salts, so the same password hashes differently each time', async () => {
    expect(await hasher.hash('password123')).not.toBe(await hasher.hash('password123'));
  });
});

describe('JwtTokenService', () => {
  const actor = { id: '3f0c6b1e-0000-4000-8000-000000000001', role: Role.CUSTOMER };
  const service = (secret: string, expiresIn: number) =>
    new JwtTokenService(new JwtService({ secret, signOptions: { expiresIn } }));
  const tokens = service('test-secret', 3600);

  it('returns the actor a token was issued for', async () => {
    expect(await tokens.verify(await tokens.issue(actor))).toEqual(actor);
  });

  it('rejects a malformed token', async () => {
    expect(await tokens.verify('not-a-token')).toBeNull();
  });

  it('rejects a token signed with another secret', async () => {
    expect(await tokens.verify(await service('other-secret', 3600).issue(actor))).toBeNull();
  });

  it('rejects an expired token', async () => {
    expect(await tokens.verify(await service('test-secret', -10).issue(actor))).toBeNull();
  });

  it.each([
    ['an unknown role', { sub: actor.id, role: 'ADMIN' }],
    ['a role in another letter case', { sub: actor.id, role: 'customer' }],
    ['no role', { sub: actor.id }],
    ['several roles', { sub: actor.id, role: [Role.CUSTOMER, Role.PROVIDER] }],
    ['a subject that is not a UUID', { sub: 'abc', role: Role.CUSTOMER }],
    ['SQL text as the subject', { sub: "' OR '1'='1", role: Role.CUSTOMER }],
    ['no subject', { role: Role.CUSTOMER }],
  ])('rejects a correctly signed token with %s', async (_case, claims) => {
    const signed = await new JwtService({ secret: 'test-secret' }).signAsync(claims, { expiresIn: 60 });

    expect(await tokens.verify(signed)).toBeNull();
  });

  it('rejects a correctly signed token that never expires', async () => {
    const claims = { sub: actor.id, role: actor.role };
    const signer = new JwtService({ secret: 'test-secret' });

    expect(await tokens.verify(await signer.signAsync(claims, { expiresIn: 60 }))).toEqual(actor);
    expect(await tokens.verify(await signer.signAsync(claims))).toBeNull();
  });

  it('rejects a token whose payload was tampered with', async () => {
    const [header, , signature] = (await tokens.issue(actor)).split('.');
    const forged = Buffer.from(JSON.stringify({ sub: actor.id, role: Role.PROVIDER })).toString('base64url');

    expect(await tokens.verify(`${header}.${forged}.${signature}`)).toBeNull();
  });
});
