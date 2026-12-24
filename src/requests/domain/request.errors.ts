import { ConflictError, ForbiddenError, NotFoundError } from '../../shared/domain/domain-error';
import type { RequestStatus } from './service-request';

/** Also used when the request exists but belongs to someone else, so ids cannot be probed. */
export class RequestNotFoundError extends NotFoundError {
  constructor() {
    super('Request not found');
  }
}

export class RequestNoLongerAvailableError extends ConflictError {
  constructor() {
    super('Request is no longer available');
  }
}

export class ProviderUnavailableError extends ForbiddenError {
  constructor() {
    super('Set yourself as available before accepting requests');
  }
}

/** Only reachable with data the API cannot create: an account has one role. */
export class CannotAcceptOwnRequestError extends ForbiddenError {
  constructor() {
    super('You cannot accept your own request');
  }
}

export class ProviderAlreadyHasActiveRequestError extends ConflictError {
  constructor() {
    super('You already have an active request');
  }
}

export class InvalidStatusTransitionError extends ConflictError {
  constructor(from: RequestStatus, to: RequestStatus) {
    super(`Cannot move a request from ${from} to ${to}`);
  }
}
