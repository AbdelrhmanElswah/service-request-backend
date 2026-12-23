/**
 * Base class for business-rule failures. The subclasses name what went wrong in
 * domain terms; translating them to a transport (HTTP) happens in the presentation layer.
 */
export abstract class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** The thing does not exist, or the caller is not allowed to know that it does. */
export class NotFoundError extends DomainError {}

/** The operation is valid in general but not in the current state. */
export class ConflictError extends DomainError {}

/** The caller could not be identified. */
export class UnauthorizedError extends DomainError {}

/** The caller is known but may not perform this operation. */
export class ForbiddenError extends DomainError {}
