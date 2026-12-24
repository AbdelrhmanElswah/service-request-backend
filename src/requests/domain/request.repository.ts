import { Coordinates } from '../../shared/domain/coordinates';
import { ServiceRequest, StatusTransition } from './service-request';

export interface NewServiceRequest {
  customerId: string;
  pickup: Coordinates;
  destination: Coordinates;
}

/** Identifies the one party allowed to perform a transition. */
export type RequestOwner = { customerId: string } | { providerId: string };

/**
 * Write-side persistence boundary of the Requests module.
 *
 * The two state-changing operations are named after their guarantee: each must be atomic
 * and conditional, so that the check and the write cannot be separated by a concurrent
 * caller. An implementation must never read the row first and then write it.
 */
export interface RequestRepository {
  create(request: NewServiceRequest): Promise<ServiceRequest>;

  findById(id: string): Promise<ServiceRequest | null>;

  /**
   * Assigns the request to the provider if, and only if, the request is still PENDING and
   * the provider is available, in one atomic step. It must be serialized with changes of that
   * provider's availability: the two may never overlap. Resolves whether or not a row changed;
   * the caller reads the request back to learn the outcome.
   *
   * @throws ProviderAlreadyHasActiveRequestError when the provider already holds an ACCEPTED request.
   * @throws CannotAcceptOwnRequestError when the provider is the user who created the request.
   */
  assignIfPending(requestId: string, providerId: string): Promise<void>;

  /**
   * Applies the transition if, and only if, the request belongs to the owner and is in the
   * transition's starting status, in one atomic step.
   *
   * @returns whether the request changed.
   */
  transitionIfOwned(requestId: string, owner: RequestOwner, transition: StatusTransition): Promise<boolean>;
}
export const REQUEST_REPOSITORY = Symbol('RequestRepository');
