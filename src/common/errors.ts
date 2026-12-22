import { HttpStatus } from '@nestjs/common';
import { ERROR_CODES, MESSAGES, type ErrorCode } from './api-messages.js';

export type ErrorDetail = { path: string; code: string; message: string };

/** An error with a known HTTP status and error code, rendered as-is by the exception filter. */
export class AppError extends Error {
  constructor(
    readonly statusCode: HttpStatus,
    readonly code: ErrorCode,
    message: string,
    readonly details: ErrorDetail[] = [],
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(details: ErrorDetail[]) {
    super(
      HttpStatus.BAD_REQUEST,
      ERROR_CODES.VALIDATION_ERROR,
      MESSAGES.common.VALIDATION_FAILED,
      details,
    );
  }
}

export class NotFoundError extends AppError {
  constructor(message: string) {
    super(HttpStatus.NOT_FOUND, ERROR_CODES.NOT_FOUND, message);
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super(HttpStatus.CONFLICT, ERROR_CODES.CONFLICT, message);
  }
}
