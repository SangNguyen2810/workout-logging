import {
  BadRequestException,
  HttpException,
  HttpStatus,
  NotFoundException,
  type ArgumentsHost,
} from '@nestjs/common';
import type { PinoLogger } from 'nestjs-pino';
import { AllExceptionsFilter } from './all-exceptions.filter.js';
import { ConflictError, NotFoundError, ValidationError } from './errors.js';

function run(exception: unknown, reqOverrides: Record<string, unknown> = {}) {
  const logger = { warn: vi.fn(), error: vi.fn() };
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
    setHeader: vi.fn(),
  };
  const req = {
    id: 'req-1',
    method: 'POST',
    path: '/users/u1/workouts',
    route: { path: '/users/:userId/workouts' },
    params: { userId: 'u1' },
    body: { entries: [{ exerciseName: 'secret-body-value' }] },
    ...reqOverrides,
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new AllExceptionsFilter(logger as unknown as PinoLogger).catch(
    exception,
    host,
  );
  return {
    status: res.status.mock.calls[0][0] as number,
    body: res.json.mock.calls[0][0] as Record<string, unknown>,
    headers: Object.fromEntries(res.setHeader.mock.calls) as Record<
      string,
      string
    >,
    logger,
  };
}

describe('AllExceptionsFilter', () => {
  const details = [
    { path: 'entries[0].sets', code: 'too_small', message: 'Too small' },
  ];

  it('renders a validation error in the standard shape', () => {
    const { status, body } = run(new ValidationError(details));
    expect(status).toBe(400);
    expect(body).toEqual({
      statusCode: 400,
      error: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      details,
      requestId: 'req-1',
    });
  });

  it('logs one warn line per rejected request, without the body', () => {
    const { logger } = run(new ValidationError(details));
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      {
        event: 'validation_failed',
        requestId: 'req-1',
        userId: 'u1',
        method: 'POST',
        route: '/users/:userId/workouts',
        issues: [{ path: 'entries[0].sets', code: 'too_small' }],
      },
      expect.any(String),
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
      'secret-body-value',
    );
  });

  it('logs a null userId on routes without one', () => {
    const { logger } = run(new ValidationError(details), {
      params: {},
      route: { path: '/users' },
      path: '/users',
    });
    expect(logger.warn.mock.calls[0][0]).toMatchObject({
      userId: null,
      route: '/users',
    });
  });

  it('renders not found and conflict errors', () => {
    expect(run(new NotFoundError('User not found')).body).toMatchObject({
      statusCode: 404,
      error: 'NOT_FOUND',
      message: 'User not found',
      details: [],
    });
    expect(run(new ConflictError('User already exists')).body).toMatchObject({
      statusCode: 409,
      error: 'CONFLICT',
    });
  });

  it('renders an unknown route as NOT_FOUND', () => {
    const { status, body } = run(new NotFoundException('Cannot GET /nope'), {
      route: undefined,
      path: '/nope',
    });
    expect(status).toBe(404);
    expect(body).toMatchObject({ error: 'NOT_FOUND', requestId: 'req-1' });
  });

  // Nest's Express adapter wraps body parser errors in an HttpException with the parser error as cause.
  const parseError = Object.assign(
    new SyntaxError('Unexpected end of JSON input'),
    {
      type: 'entity.parse.failed',
      status: 400,
    },
  );
  const tooLarge = Object.assign(new Error('request entity too large'), {
    type: 'entity.too.large',
    status: 413,
  });

  it('renders a malformed JSON body as a validation error, raw or wrapped by Nest', () => {
    const expected = {
      statusCode: 400,
      error: 'VALIDATION_ERROR',
      message: 'Malformed JSON body',
    };
    expect(run(parseError).body).toMatchObject(expected);
    expect(
      run(new BadRequestException(parseError.message, { cause: parseError }))
        .body,
    ).toMatchObject(expected);
  });

  it('logs a malformed JSON body as a rejected request', () => {
    const { logger } = run(
      new BadRequestException(parseError.message, { cause: parseError }),
    );
    expect(logger.warn.mock.calls[0][0]).toMatchObject({
      event: 'validation_failed',
      issues: [],
    });
  });

  it('renders an oversized body as PAYLOAD_TOO_LARGE, raw or wrapped by Nest', () => {
    const expected = {
      statusCode: HttpStatus.PAYLOAD_TOO_LARGE,
      error: 'PAYLOAD_TOO_LARGE',
    };
    expect(run(tooLarge).body).toMatchObject(expected);
    expect(
      run(new HttpException(tooLarge.message, 413, { cause: tooLarge })).body,
    ).toMatchObject(expected);
  });

  // body-parser raises http-errors: a numeric status, a boolean expose and usually a type.
  const parserError = (message: string, status: number, type?: string) =>
    Object.assign(new Error(message), { status, expose: true, type });

  it.each([
    [
      'an unsupported charset',
      parserError('unsupported charset "LATIN1"', 415, 'charset.unsupported'),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Request body must be UTF-8 encoded',
    ],
    [
      'an unsupported Content-Encoding',
      parserError(
        'unsupported content encoding "foo"',
        415,
        'encoding.unsupported',
      ),
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Content-Encoding must be one of: gzip, deflate, br, identity',
    ],
    [
      'an aborted request',
      parserError('request aborted', 400, 'request.aborted'),
      400,
      'VALIDATION_ERROR',
      'Request was aborted before the body was received',
    ],
    [
      'a body shorter than Content-Length',
      parserError(
        'request size did not match content length',
        400,
        'request.size.invalid',
      ),
      400,
      'VALIDATION_ERROR',
      'Request body length does not match Content-Length',
    ],
    [
      'a body that fails to decompress',
      parserError('incorrect header check', 400),
      400,
      'VALIDATION_ERROR',
      'Request body could not be read',
    ],
  ])(
    'renders %s, raw or wrapped by Nest, without the parser message',
    (_n, error, status, code, message) => {
      const expected = {
        statusCode: status,
        error: code,
        message,
        details: [],
      };
      expect(run(error)).toMatchObject({ status, body: expected });
      expect(
        run(new HttpException(error.message, status, { cause: error })).body,
      ).toMatchObject(expected);
    },
  );

  it('never returns the message of a framework HttpException', () => {
    expect(run(new BadRequestException('internal detail')).body).toMatchObject({
      statusCode: 400,
      error: 'VALIDATION_ERROR',
      message: 'Bad request',
    });
    expect(
      run(new HttpException('internal detail', HttpStatus.CONFLICT)).body,
    ).toMatchObject({
      statusCode: 409,
      error: 'CONFLICT',
      message: 'Conflict',
    });
  });

  it('renders text Postgres cannot store as a validation error, not a 500', () => {
    for (const code of ['22021', '22P05']) {
      const dbError = new Error('Failed query', {
        cause: Object.assign(new Error('invalid byte sequence'), { code }),
      });
      const { status, body, logger } = run(dbError);
      expect(status).toBe(400);
      expect(body).toMatchObject({
        error: 'VALIDATION_ERROR',
        message: 'Request contains characters that are not allowed',
      });
      expect(logger.error).not.toHaveBeenCalled();
    }
  });

  it('hides unexpected errors and logs them in full', () => {
    const boom = new Error('boom: connection string postgres://secret');
    const { status, body, logger } = run(boom);
    expect(status).toBe(500);
    expect(body).toEqual({
      statusCode: 500,
      error: 'INTERNAL_ERROR',
      message: 'Internal server error',
      details: [],
      requestId: 'req-1',
    });
    expect(JSON.stringify(body)).not.toContain('secret');
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: boom, requestId: 'req-1' }),
      expect.any(String),
    );
  });

  describe('database unavailable', () => {
    const timeout = new Error('Failed query: select 1', {
      cause: Object.assign(
        new Error('canceling statement due to statement timeout'),
        { code: '57014' },
      ),
    });

    it('answers 503 with Retry-After and no driver text', () => {
      const { status, body, headers } = run(timeout);
      expect(status).toBe(503);
      expect(headers).toEqual({ 'Retry-After': '5' });
      expect(body).toEqual({
        statusCode: 503,
        error: 'SERVICE_UNAVAILABLE',
        message: 'The service is temporarily unavailable. Retry shortly',
        details: [],
        requestId: 'req-1',
      });
      expect(JSON.stringify(body)).not.toMatch(/statement|select/);
    });

    it('logs one database_unavailable error line with the code', () => {
      const { logger } = run(timeout);
      expect(logger.error).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(
        {
          event: 'database_unavailable',
          requestId: 'req-1',
          code: '57014',
          err: timeout,
        },
        'Database unavailable',
      );
      expect(logger.warn).not.toHaveBeenCalled();
    });

    it('answers 503 when the pool has no free connection in time', () => {
      const { status, body } = run(
        new Error('timeout exceeded when trying to connect'),
      );
      expect(status).toBe(503);
      expect(body.error).toBe('SERVICE_UNAVAILABLE');
    });

    it('keeps other database errors at 500 without Retry-After', () => {
      const unique = new Error('Failed query', {
        cause: Object.assign(new Error('duplicate key'), { code: '23505' }),
      });
      const { status, headers } = run(unique);
      expect(status).toBe(500);
      expect(headers).toEqual({});
    });
  });
});
