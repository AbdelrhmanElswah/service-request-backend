import { Actor } from '../../shared/domain/actor';

/** One-way password hashing. The algorithm and its cost live in the infrastructure adapter. */
export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  verify(plain: string, hash: string): Promise<boolean>;
}
export const PASSWORD_HASHER = Symbol('PasswordHasher');

/** Issues and checks access tokens. The token format lives in the infrastructure adapter. */
export interface TokenService {
  issue(actor: Actor): Promise<string>;
  /**
   * The actor the token was issued for, or null if it is malformed, forged or expired. This is
   * what the token claims; the guard confirms it against the stored account before trusting it.
   */
  verify(token: string): Promise<Actor | null>;
}
export const TOKEN_SERVICE = Symbol('TokenService');
