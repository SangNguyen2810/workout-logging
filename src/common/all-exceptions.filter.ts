import {
  Catch,
  HttpException,
  HttpStatus,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { ERROR_CODES, MESSAGES, type ErrorCode } from './api-messages.js';
import {
  CHARACTER_NOT_IN_REPERTOIRE,
  databaseErrorCode,
  isDatabaseUnavailable,
  pgErrorCode,
  UNTRANSLATABLE_CHARACTER,
} from '../database/pg-errors.js';
import { AppError, type ErrorDetail } from './errors.js';

type ErrorBody = {
  statusCode: number;
  error: ErrorCode;
  message: string;
  details: ErrorDetail[];
  requestId: string | null;
};

type Rendered = Omit<ErrorBody, 'requestId'>;

const fixedError = (
  statusCode: HttpStatus,
  error: ErrorCode,
  message: string,
): Rendered => ({ statusCode, error, message, details: [] });

/**
 * Fixed responses for framework errors by status. The framework's own message is never returned: it
 * can name internals (a zlib error, a library's wording) and would bypass `MESSAGES`.
 */
const BY_STATUS: Partial<Record<number, Rendered>> = {
  [HttpStatus.BAD_REQUEST]: fixedError(
    HttpStatus.BAD_REQUEST,
    ERROR_CODES.VALIDATION_ERROR,
    MESSAGES.common.BAD_REQUEST,
  ),
  [HttpStatus.NOT_FOUND]: fixedError(
    HttpStatus.NOT_FOUND,
    ERROR_CODES.NOT_FOUND,
    MESSAGES.common.ROUTE_NOT_FOUND,
  ),
  [HttpStatus.CONFLICT]: fixedError(
    HttpStatus.CONFLICT,
    ERROR_CODES.CONFLICT,
    MESSAGES.common.CONFLICT,
  ),
  [HttpStatus.PAYLOAD_TOO_LARGE]: fixedError(
    HttpStatus.PAYLOAD_TOO_LARGE,
    ERROR_CODES.PAYLOAD_TOO_LARGE,
    MESSAGES.common.BODY_TOO_LARGE,
  ),
  [HttpStatus.UNSUPPORTED_MEDIA_TYPE]: fixedError(
    HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
    MESSAGES.common.UNSUPPORTED_MEDIA_TYPE,
  ),
};

/** Body parser error types (`err.type`) and how each is answered. */
const BODY_PARSER_TYPES: Partial<Record<string, Rendered>> = {
  'entity.parse.failed': fixedError(
    HttpStatus.BAD_REQUEST,
    ERROR_CODES.VALIDATION_ERROR,
    MESSAGES.common.MALFORMED_JSON,
  ),
  'entity.too.large': BY_STATUS[HttpStatus.PAYLOAD_TOO_LARGE],
  'request.size.invalid': fixedError(
    HttpStatus.BAD_REQUEST,
    ERROR_CODES.VALIDATION_ERROR,
    MESSAGES.common.BODY_LENGTH_MISMATCH,
  ),
  'request.aborted': fixedError(
    HttpStatus.BAD_REQUEST,
    ERROR_CODES.VALIDATION_ERROR,
    MESSAGES.common.REQUEST_ABORTED,
  ),
  'charset.unsupported': fixedError(
    HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
    MESSAGES.common.UNSUPPORTED_CHARSET,
  ),
  'encoding.unsupported': fixedError(
    HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    ERROR_CODES.UNSUPPORTED_MEDIA_TYPE,
    MESSAGES.common.UNSUPPORTED_ENCODING,
  ),
};

const INTERNAL = fixedError(
  HttpStatus.INTERNAL_SERVER_ERROR,
  ERROR_CODES.INTERNAL_ERROR,
  MESSAGES.common.INTERNAL_ERROR,
);

/** A database timeout or outage: temporary, so clients are told to retry rather than shown a 500. */
const DATABASE_UNAVAILABLE = fixedError(
  HttpStatus.SERVICE_UNAVAILABLE,
  ERROR_CODES.SERVICE_UNAVAILABLE,
  MESSAGES.common.DATABASE_UNAVAILABLE,
);

/** Seconds a client should wait before retrying a `503`, sent as `Retry-After`. */
const RETRY_AFTER_SECONDS = 5;

/** Text Postgres cannot store or convert. Validation rejects it first; this is the backstop. */
const INVALID_TEXT_SQLSTATES = new Set([
  CHARACTER_NOT_IN_REPERTOIRE,
  UNTRANSLATABLE_CHARACTER,
]);

type ParserError = { type?: unknown; status?: unknown };

/**
 * An error raised by Express's body parser before a route runs: it has a string `type`, or is an
 * `http-errors` error (numeric `status`, boolean `expose`) such as a body that failed to decompress.
 * Nest wraps it in an HttpException with the parser error as `cause`, so both forms are recognized.
 */
function parserErrorOf(exception: unknown): ParserError | null {
  const candidates = [
    exception,
    exception instanceof Error ? exception.cause : undefined,
  ];
  for (const candidate of candidates) {
    const e = candidate as
      { type?: unknown; status?: unknown; expose?: unknown } | null | undefined;
    if (
      typeof e?.type === 'string' ||
      (typeof e?.status === 'number' && typeof e.expose === 'boolean')
    )
      return e;
  }
  return null;
}

function bodyParserError(exception: unknown): Rendered | null {
  const error = parserErrorOf(exception);
  if (!error) return null;
  const known =
    typeof error.type === 'string' ? BODY_PARSER_TYPES[error.type] : undefined;
  if (known) return known;
  // A body that could not be decompressed or decoded has no type of its own.
  if (typeof error.status !== 'number') return null;
  if (error.status === HttpStatus.BAD_REQUEST)
    return fixedError(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      MESSAGES.common.UNREADABLE_BODY,
    );
  return BY_STATUS[error.status] ?? null;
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
    const known = BY_STATUS[exception.getStatus()];
    if (known) return known;
  }
  const sqlState = pgErrorCode(exception);
  if (sqlState && INVALID_TEXT_SQLSTATES.has(sqlState))
    return fixedError(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      MESSAGES.common.INVALID_TEXT,
    );
  if (isDatabaseUnavailable(exception)) return DATABASE_UNAVAILABLE;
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

    if (rendered.error === ERROR_CODES.VALIDATION_ERROR) {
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
    } else if (rendered.error === ERROR_CODES.SERVICE_UNAVAILABLE) {
      this.logger.error(
        {
          event: 'database_unavailable',
          requestId: req.id ?? null,
          code: databaseErrorCode(exception),
          err: exception,
        },
        'Database unavailable',
      );
      res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
    } else if (rendered.statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      this.logger.error(
        { err: exception, requestId: req.id ?? null },
        'Unhandled error',
      );
    }

    const body: ErrorBody = { ...rendered, requestId: req.id ?? null };
    res.status(rendered.statusCode).json(body);
  }
}
