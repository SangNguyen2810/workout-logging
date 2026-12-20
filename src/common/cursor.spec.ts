import { cursorFilterKey, decodeCursor, encodeCursor } from './cursor.js';
import { ValidationError } from './errors.js';

const encodeB64 = (s: string) => Buffer.from(s).toString('base64url');

function cursorError(s: string, key: string): ValidationError {
  try {
    decodeCursor(s, key);
  } catch (error) {
    if (error instanceof ValidationError) return error;
    throw error;
  }
  throw new Error('Expected a ValidationError');
}

describe('cursor', () => {
  const at = new Date('2026-12-16T23:00:00.000Z');
  const key = cursorFilterKey({ exercise: 'bench' });

  it('round-trips the position', () => {
    expect(
      decodeCursor(encodeCursor({ performedAt: at, id: 42 }, key), key),
    ).toEqual({ performedAt: at, id: 42 });
  });

  it('keeps milliseconds', () => {
    const precise = new Date('2026-12-16T23:00:00.123Z');
    expect(
      decodeCursor(encodeCursor({ performedAt: precise, id: 1 }, key), key)
        .performedAt,
    ).toEqual(precise);
  });

  it('is URL safe', () => {
    expect(encodeCursor({ performedAt: at, id: 42 }, key)).toMatch(
      /^[A-Za-z0-9_-]+$/,
    );
  });

  it('rejects a cursor made for different filters', () => {
    const error = cursorError(
      encodeCursor({ performedAt: at, id: 42 }, key),
      cursorFilterKey({}),
    );
    expect(error.details[0]).toMatchObject({
      path: 'cursor',
      message: 'cursor does not match the current filters',
    });
  });

  it('builds the same filter key whatever the key order, ignoring absent filters', () => {
    expect(cursorFilterKey({ exercise: 'bench', from: '2026-12-01' })).toBe(
      cursorFilterKey({ from: '2026-12-01', exercise: 'bench' }),
    );
    expect(cursorFilterKey({ exercise: 'bench', to: undefined })).toBe(
      cursorFilterKey({ exercise: 'bench' }),
    );
    expect(cursorFilterKey({ exercise: 'bench' })).toMatch(/^[0-9a-f]{16}$/);
  });

  it('rejects malformed cursors with path cursor', () => {
    for (const bad of [
      '',
      'not-base64!',
      'abc',
      encodeB64('{}'),
      encodeB64('[]'),
      encodeB64(`{"performedAt":"2026-02-30T00:00:00Z","id":1,"f":"${key}"}`),
      encodeB64(
        `{"performedAt":"2026-12-16T23:00:00+07:00","id":1,"f":"${key}"}`,
      ),
      encodeB64(`{"performedAt":"2026-01-01T00:00:00Z","id":-1,"f":"${key}"}`),
      encodeB64(`{"performedAt":"2026-01-01T00:00:00Z","id":1.5,"f":"${key}"}`),
    ])
      expect(cursorError(bad, key).details[0].path).toBe('cursor');
  });
});
