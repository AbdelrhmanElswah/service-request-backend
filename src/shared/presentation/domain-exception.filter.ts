import { STATUS_CODES } from 'node:http';
import {
  ArgumentsHost,
  Catch,
  ConflictException,
  ForbiddenException,
  HttpException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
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
 * PostgreSQL error codes that mean another transaction was in the way: the wait for a lock
 * exceeded lock_timeout (55P03), or the server broke a deadlock (40P01). The statement changed
 * nothing and a retry can succeed. Matched by code, so this layer imports no database driver.
 */
const RETRYABLE_SQLSTATES = ['55P03', '40P01'];

const logger = new Logger('UnexpectedError');

/**
 * The one place where errors meet HTTP. Whatever is thrown leaves as a Nest exception with
 * the standard body, so every error response has the same { statusCode, message, error }
 * shape and nothing internal reaches the client.
 */
@Catch()
export class DomainExceptionFilter extends BaseExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    super.catch(toHttpException(error), host);
  }
}

function toHttpException(error: unknown): HttpException {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    if (typeof body !== 'string') return error;
    // Thrown with a bare message, as the body parser's refusals arrive (too large, unsupported
    // encoding): same status and message, in the standard body.
    const status = error.getStatus();
    return new HttpException({ statusCode: status, message: body, error: STATUS_CODES[status] }, status);
  }

  const match = HTTP_EXCEPTIONS.find(([domainError]) => error instanceof domainError);
  if (match) return new match[1]((error as DomainError).message);

  const { driverError } = (error ?? {}) as { driverError?: { code?: string } };
  if (RETRYABLE_SQLSTATES.includes(driverError?.code ?? '')) {
    return new ServiceUnavailableException('The operation could not be completed right now, please retry');
  }

  // Anything else is a bug or an outage. It is logged here; the client learns nothing about it.
  logger.error(error instanceof Error ? error.stack : error);
  return new InternalServerErrorException('Internal server error');
}
