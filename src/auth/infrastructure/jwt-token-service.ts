import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { Actor, Role } from '../../shared/domain/actor';
import type { TokenService } from '../application/auth.ports';

interface JwtPayload {
  sub: string;
  role: Role;
  exp?: number;
}

/** Access tokens as signed JWTs. The secret and lifetime are configured in AuthModule. */
@Injectable()
export class JwtTokenService implements TokenService {
  constructor(private readonly jwt: JwtService) {}

  issue(actor: Actor): Promise<string> {
    const payload: JwtPayload = { sub: actor.id, role: actor.role };
    return this.jwt.signAsync(payload);
  }

  async verify(token: string): Promise<Actor | null> {
    try {
      const payload = await this.jwt.verifyAsync<JwtPayload>(token);
      // A valid signature is not enough. A token whose claims do not describe an actor of this
      // API (any other issuer sharing the secret could produce one) is not a login, and neither
      // is one that never expires: the library only checks an expiry that is present.
      const describesAnActor = isUUID(payload.sub) && Object.values(Role).includes(payload.role);
      if (!describesAnActor || typeof payload.exp !== 'number') return null;
      return { id: payload.sub, role: payload.role };
    } catch {
      return null;
    }
  }
}
