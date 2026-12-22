/**
 * Every error code and client-facing message the API returns, in one place so wording stays consistent
 * across endpoints. HTTP status numbers come from Nest's `HttpStatus`.
 */

export const ERROR_CODES = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export const MESSAGES = {
  common: {
    VALIDATION_FAILED: 'Request validation failed',
    MALFORMED_JSON: 'Malformed JSON body',
    UNREADABLE_BODY: 'Request body could not be read',
    BODY_TOO_LARGE: 'Request body is too large',
    BODY_LENGTH_MISMATCH: 'Request body length does not match Content-Length',
    REQUEST_ABORTED: 'Request was aborted before the body was received',
    UNSUPPORTED_CHARSET: 'Request body must be UTF-8 encoded',
    UNSUPPORTED_ENCODING:
      'Content-Encoding must be one of: gzip, deflate, br, identity',
    UNSUPPORTED_MEDIA_TYPE: 'Unsupported media type',
    BAD_REQUEST: 'Bad request',
    CONFLICT: 'Conflict',
    INVALID_TEXT: 'Request contains characters that are not allowed',
    ROUTE_NOT_FOUND: 'Route not found',
    INTERNAL_ERROR: 'Internal server error',
    DATABASE_UNAVAILABLE:
      'The service is temporarily unavailable. Retry shortly',
    BODY_NOT_OBJECT: 'Request body must be a JSON object',
    ITEM_NOT_OBJECT: (item: string) => `Each ${item} must be an object`,
    REQUIRED: (field: string) => `${field} is required`,
    WRONG_TYPE: (field: string, expected: string) =>
      `${field} must be ${expected}`,
    REPEATED: (field: string) => `${field} must be given only once`,
    BLANK: (field: string) => `${field} must not be blank`,
    TOO_LONG: (field: string, max: number) =>
      `${field} must be at most ${max} characters`,
    INVALID_CHARACTERS: (field: string) =>
      `${field} must not contain control characters or invalid Unicode`,
    COUNT_RANGE: (field: string, min: number, max: number) =>
      `${field} must have ${min}–${max} items`,
    INT_RANGE: (field: string, min: number, max: number) =>
      `${field} must be a whole number from ${min} to ${max}`,
    UNRECOGNIZED_KEY: (key: string) => `Unrecognized key: ${key}`,
    CURSOR_INVALID: 'cursor is not valid',
    CURSOR_FILTER_MISMATCH: 'cursor does not match the current filters',
    DATE_FORMAT: (field: string) => `${field} must be a date like 2026-12-17`,
    UNIT_INVALID: (units: readonly string[]) =>
      `Unit must be one of: ${units.join(', ')}`,
  },
  users: {
    NOT_FOUND: 'User not found',
    ALREADY_EXISTS: 'User already exists',
    ID_FORMAT: 'User id must be 1–64 letters, digits, _ or -',
    TIMEZONE_FORMAT:
      'Timezone must be a valid IANA name, e.g. Asia/Ho_Chi_Minh',
    UPDATE_NEEDS_FIELD: 'Provide name or timezone to update',
  },
  workouts: {
    NONE_FOUND: 'No workouts found for the given filters',
    IDEMPOTENCY_KEY_REUSED:
      'Idempotency-Key was already used with a different request',
    IDEMPOTENCY_KEY_FORMAT:
      'Idempotency-Key must be 1–255 visible ASCII characters',
    PERFORMED_AT_UTC:
      'performedAt must be a UTC timestamp like 2026-12-16T23:00:00Z',
    PERFORMED_AT_TOO_EARLY: 'performedAt must be on or after 2000-01-01',
    PERFORMED_AT_FUTURE: 'performedAt cannot be in the future',
    WEIGHT_NEGATIVE: 'weight must be 0 or more',
    WEIGHT_DECIMALS: 'weight must have at most 1 decimal place',
    WEIGHT_TOO_HIGH: (maxKg: number) =>
      `Weight must be at most ${maxKg} kg or the same in another unit`,
    TO_BEFORE_FROM: 'to must be on or after from',
  },
  personalRecords: {
    NO_SETS: 'No sets logged for this exercise',
    GIVEN_TOGETHER: (start: string, end: string) =>
      `${start} and ${end} must be given together`,
    END_BEFORE_START: (start: string, end: string) =>
      `${end} must be on or after ${start}`,
    COMPARE_NEEDS_PERIOD:
      'compareFrom and compareTo can only be given with from and to',
  },
  health: {
    DATABASE_UNREACHABLE: 'Database unreachable',
  },
  exercises: {
    NONE_FOUND: 'No exercises found',
    MUSCLE_GROUP_INVALID: (codes: readonly string[]) =>
      `muscleGroup must be one of: ${[...codes].sort().join(', ')}`,
  },
} as const;
