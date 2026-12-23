import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Actor, Role } from '../../shared/domain/actor';
import type { TokenService } from '../application/auth.ports';

interface JwtPayload {
  sub: string;
  role: Role;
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
      return { id: payload.sub, role: payload.role };
    } catch {
      return null;
    }
  }
}
