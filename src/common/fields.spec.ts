import { z } from 'zod';
import { ValidationError } from './errors.js';
import {
  hasVisibleCharacter,
  isoDateField,
  isSafeText,
  textField,
  unitField,
} from './fields.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

function messages(schema: z.ZodType, value: unknown): string[] {
  try {
    new ZodValidationPipe(schema).transform(value, { type: 'body' });
  } catch (error) {
    if (error instanceof ValidationError)
      return error.details.map((d) => d.message);
    throw error;
  }
  throw new Error('Expected a ValidationError');
}

describe('isSafeText', () => {
  it('accepts ordinary and non-Latin text, including emoji', () => {
    for (const text of ['Bench Press', 'Đẩy ngực', 'ベンチ', 'Squat 💪'])
      expect(isSafeText(text)).toBe(true);
  });

  it('rejects NUL and other control characters', () => {
    for (const text of ['a\u0000b', 'a\nb', 'a\tb', 'a\u007Fb', 'a\u009Fb'])
      expect(isSafeText(text)).toBe(false);
  });

  it('rejects lone UTF-16 surrogates', () => {
    expect(isSafeText('a\uD800b')).toBe(false);
    expect(isSafeText('a\uDC00b')).toBe(false);
    expect(isSafeText('\uD83D\uDCAA')).toBe(true);
  });
});

describe('hasVisibleCharacter', () => {
  it('is false for whitespace, zero-width and format characters only', () => {
    for (const text of [' ', '\u200B', '\u200D\uFEFF', '\u2060'])
      expect(hasVisibleCharacter(text)).toBe(false);
    expect(hasVisibleCharacter('\u200Bx')).toBe(true);
  });
});

describe('textField', () => {
  const body = z.object({ name: textField('name', { max: 5 }) });
  const query = z.object({
    name: textField('name', { max: 5, source: 'query' }),
  });

  it('trims the value', () => {
    expect(body.parse({ name: '  abc ' })).toEqual({ name: 'abc' });
  });

  it.each([
    ['missing', {}, 'name is required'],
    ['a number', { name: 5 }, 'name must be a string'],
    ['null', { name: null }, 'name must be a string'],
    ['blank', { name: '   ' }, 'name must not be blank'],
    ['zero-width only', { name: '\u200B' }, 'name must not be blank'],
    ['too long', { name: 'abcdef' }, 'name must be at most 5 characters'],
    [
      'with NUL',
      { name: 'a\u0000b' },
      'name must not contain control characters or invalid Unicode',
    ],
    [
      'with a lone surrogate',
      { name: 'a\uD800' },
      'name must not contain control characters or invalid Unicode',
    ],
  ])('rejects a value that is %s with one clear message', (_n, value, msg) => {
    expect(messages(body, value)).toEqual([msg]);
  });

  it('says a repeated query parameter must be given once', () => {
    expect(messages(query, { name: ['a', 'b'] })).toEqual([
      'name must be given only once',
    ]);
    expect(messages(body, { name: ['a', 'b'] })).toEqual([
      'name must be a string',
    ]);
  });
});

describe('unitField', () => {
  it('says a missing unit is required and lists units for a wrong one', () => {
    const schema = z.object({ unit: unitField() });
    expect(messages(schema, {})).toEqual(['unit is required']);
    expect(messages(schema, { unit: 'stone' })).toEqual([
      'Unit must be one of: kg, lb',
    ]);
  });

  it('says a repeated query unit must be given once', () => {
    const schema = z.object({ unit: unitField('query') });
    expect(messages(schema, { unit: ['kg', 'lb'] })).toEqual([
      'unit must be given only once',
    ]);
  });
});

describe('isoDateField', () => {
  it('names the field in its messages', () => {
    const schema = z.object({ from: isoDateField('from') });
    expect(messages(schema, { from: '2026-2-3' })).toEqual([
      'from must be a date like 2026-12-17',
    ]);
    expect(messages(schema, { from: ['a', 'b'] })).toEqual([
      'from must be given only once',
    ]);
  });
});
