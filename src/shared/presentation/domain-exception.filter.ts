import {
  ArgumentsHost,
  Catch,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import {
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../domain/domain-error';

const HTTP_EXCEPTIONS = [
  [NotFoundError, NotFoundException],
  [ConflictError, ConflictException],
  [UnauthorizedError, UnauthorizedException],
  [ForbiddenError, ForbiddenException],
] as const;

/**
 * The one place where domain errors meet HTTP. Each is re-thrown as the matching Nest
 * exception, so the response body keeps the standard { statusCode, message, error } shape.
 */
@Catch(DomainError)
export class DomainExceptionFilter extends BaseExceptionFilter {
  catch(error: DomainError, host: ArgumentsHost): void {
    const match = HTTP_EXCEPTIONS.find(([domainError]) => error instanceof domainError);
    // An unmapped DomainError is a programming mistake: let the base filter answer 500.
    super.catch(match ? new match[1](error.message) : error, host);
  }
}
