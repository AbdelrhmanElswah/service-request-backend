import { Page, PageRequest } from '../../shared/application/pagination';
import { RequestView } from './request.view';

/**
 * Read-side persistence boundary: list queries that return views and never change state.
 * Every list is ordered newest first, by (createdAt DESC, id DESC).
 */
export interface RequestReadRepository {
  listForCustomer(customerId: string, page: PageRequest): Promise<Page<RequestView>>;

  /** The provider's own assignments, plus every open request when includePending is set. */
  listForProvider(
    providerId: string,
    options: { includePending: boolean },
    page: PageRequest,
  ): Promise<Page<RequestView>>;
}
export const REQUEST_READ_REPOSITORY = Symbol('RequestReadRepository');
