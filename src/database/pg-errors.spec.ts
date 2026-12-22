import net from 'node:net';
import { Pool } from 'pg';
import { databaseErrorCode, isDatabaseUnavailable } from './pg-errors.js';

const pgError = (code: string) =>
  Object.assign(new Error(`pg error ${code}`), { code });

/** Wraps an error the way Drizzle does: a "Failed query" error with the driver error as `cause`. */
const drizzleWrapped = (cause: unknown) =>
  Object.assign(new Error('Failed query: select 1'), { cause });

/** The error a pool gets from a local TCP server that handles each socket with `onSocket`. */
async function poolError(
  onSocket: (socket: net.Socket) => void,
  options: { connectionTimeoutMillis?: number } = {},
): Promise<unknown> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    onSocket(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  const pool = new Pool({
    host: '127.0.0.1',
    port,
    user: 'u',
    database: 'd',
    ...options,
  });
  try {
    return await pool.query('SELECT 1').then(
      () => new Error('expected the query to fail'),
      (error: unknown) => error,
    );
  } finally {
    await pool.end().catch(() => {});
    sockets.forEach((socket) => socket.destroy());
    await new Promise((resolve) => server.close(resolve));
  }
}

describe('isDatabaseUnavailable', () => {
  it.each([
    ['57014', 'statement timeout'],
    ['57P01', 'admin shutdown'],
    ['57P02', 'crash shutdown'],
    ['57P03', 'cannot connect now'],
    ['53300', 'too many connections'],
    ['25P03', 'idle in transaction timeout'],
    ['08006', 'connection failure'],
    ['08001', 'cannot establish connection'],
  ])('is true for SQLSTATE %s (%s), also when wrapped by Drizzle', (code) => {
    expect(isDatabaseUnavailable(pgError(code))).toBe(true);
    expect(isDatabaseUnavailable(drizzleWrapped(pgError(code)))).toBe(true);
  });

  it.each(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND'])(
    'is true for the socket error %s',
    (code) => {
      expect(isDatabaseUnavailable(pgError(code))).toBe(true);
    },
  );

  it('is true for an AggregateError of refused connections (IPv4 and IPv6 tried)', () => {
    const error = new AggregateError([
      pgError('ECONNREFUSED'),
      pgError('ECONNREFUSED'),
    ]);
    expect(isDatabaseUnavailable(drizzleWrapped(error))).toBe(true);
  });

  it.each([
    ['23505', 'unique violation'],
    ['23514', 'check violation'],
    ['22021', 'invalid text'],
    ['42P01', 'undefined table'],
    ['40001', 'serialization failure'],
  ])('is false for SQLSTATE %s (%s)', (code) => {
    expect(isDatabaseUnavailable(drizzleWrapped(pgError(code)))).toBe(false);
  });

  it.each([
    new Error('boom'),
    new TypeError('x is undefined'),
    null,
    undefined,
    'a string',
    { code: 57014 },
  ])('is false for an unrelated error: %s', (error) => {
    expect(isDatabaseUnavailable(error)).toBe(false);
  });

  it('stops following a cause chain that loops', () => {
    const error = new Error('a') as Error & { cause?: unknown };
    error.cause = error;
    expect(isDatabaseUnavailable(error)).toBe(false);
  });

  describe('errors from the real driver', () => {
    it('recognizes a refused connection', async () => {
      // Grab a free port, then close it, so connecting is refused.
      const server = net.createServer();
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      const { port } = server.address() as net.AddressInfo;
      await new Promise((r) => server.close(r));
      const pool = new Pool({ host: '127.0.0.1', port, user: 'u' });
      const error = await pool.query('SELECT 1').catch((e: unknown) => e);
      await pool.end();
      expect(isDatabaseUnavailable(error)).toBe(true);
      expect(databaseErrorCode(error)).toBe('ECONNREFUSED');
    });

    it('recognizes a connection that does not open in time', async () => {
      // Accepts the socket and never answers, like a paused or overloaded database.
      const error = await poolError(() => {}, { connectionTimeoutMillis: 100 });
      expect((error as Error).message).toBe(
        'Connection terminated due to connection timeout',
      );
      expect(isDatabaseUnavailable(error)).toBe(true);
    });

    it('recognizes a connection dropped by the server', async () => {
      const error = await poolError((socket) => socket.destroy());
      expect(isDatabaseUnavailable(error)).toBe(true);
    });
  });
});

describe('databaseErrorCode', () => {
  it('finds the code under Drizzle and AggregateError wrappers', () => {
    expect(databaseErrorCode(drizzleWrapped(pgError('57014')))).toBe('57014');
    expect(
      databaseErrorCode(new AggregateError([pgError('ECONNREFUSED')])),
    ).toBe('ECONNREFUSED');
  });

  it('is null when there is no code', () => {
    expect(databaseErrorCode(new Error('timeout exceeded'))).toBeNull();
  });
});
