// Public API of the Requests module. Other modules import from here and nowhere else.
// They read a request by dispatching GetRequestByIdQuery, which applies the visibility rules.
export { RequestsModule } from './requests.module';
export { GetRequestByIdQuery } from './application/queries/get-request-by-id.handler';
export type { RequestView } from './application/request.view';
export { RequestStatus } from './domain/service-request';
