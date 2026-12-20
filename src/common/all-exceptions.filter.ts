import {
  Catch,
  HttpException,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { AppError, type ErrorDetail } from './errors.js';

type ErrorBody = {
  statusCode: number;
  error: string;
  message: string;
  details: ErrorDetail[];
  requestId: string | null;
};

type Rendered = Omit<ErrorBody, 'requestId'>;

const HTTP_CODES: Partial<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: 'VALIDATION_ERROR',
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
  [HttpStatus.CONFLICT]: 'CONFLICT',
  [HttpStatus.PAYLOAD_TOO_LARGE]: 'PAYLOAD_TOO_LARGE',
};

const INTERNAL: Rendered = {
  statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
  error: 'INTERNAL_ERROR',
  message: 'Internal server error',
  details: [],
};

/**
 * Errors raised by Express's body parser before a route runs. Nest wraps them in an HttpException
 * with the parser error as `cause`, so both forms are recognized.
 */
function bodyParserError(exception: unknown): Rendered | null {
  const typeOf = (e: unknown) => (e as { type?: unknown } | null)?.type;
  const type =
    typeOf(exception) ??
    (exception instanceof Error ? typeOf(exception.cause) : undefined);
  if (type === 'entity.parse.failed') {
    return {
      statusCode: 400,
      error: 'VALIDATION_ERROR',
      message: 'Malformed JSON body',
      details: [],
    };
  }
  if (type === 'entity.too.large') {
    return {
      statusCode: 413,
      error: 'PAYLOAD_TOO_LARGE',
      message: 'Request body is too large',
      details: [],
    };
  }
  return null;
}

function render(exception: unknown): Rendered {
  if (exception instanceof AppError) {
    return {
      statusCode: exception.statusCode,
      error: exception.code,
      message: exception.message,
      details: exception.details,
    };
  }
  const fromBodyParser = bodyParserError(exception);
  if (fromBodyParser) return fromBodyParser;
  if (exception instanceof HttpException) {
    const statusCode = exception.getStatus();
    if (statusCode === HttpStatus.NOT_FOUND) {
      return {
        statusCode,
        error: 'NOT_FOUND',
        message: 'Route not found',
        details: [],
      };
    }
    const code = HTTP_CODES[statusCode];
    if (code)
      return {
        statusCode,
        error: code,
        message: exception.message,
        details: [],
      };
  }
  return INTERNAL;
}

/** Maps every error to one response shape and logs it: rejected requests at warn, failures at error. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly logger: PinoLogger) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { id?: string }>();
    const res = http.getResponse<Response>();
    const rendered = render(exception);

    if (rendered.error === 'VALIDATION_ERROR') {
      // The body is never logged: it is client data, and the issue paths say what was wrong.
      this.logger.warn(
        {
          event: 'validation_failed',
          requestId: req.id ?? null,
          userId: req.params?.userId ?? null,
          method: req.method,
          route: (req.route as { path?: string } | undefined)?.path ?? req.path,
          issues: rendered.details.map(({ path, code }) => ({ path, code })),
        },
        'Request validation failed',
      );
    } else if (rendered.statusCode >= 500) {
      this.logger.error(
        { err: exception, requestId: req.id ?? null },
        'Unhandled error',
      );
    }

    const body: ErrorBody = { ...rendered, requestId: req.id ?? null };
    res.status(rendered.statusCode).json(body);
  }
}
