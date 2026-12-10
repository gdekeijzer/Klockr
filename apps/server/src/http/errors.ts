import type { AppError } from '@klockr/application';
import type { ErrorCode, ErrorResponse } from '@klockr/contracts';

const STATUS: Readonly<Record<ErrorCode, number>> = {
  validation_failed: 400,
  unauthenticated: 401,
  forbidden: 403,
  expired: 410,
  rate_limited: 429,
  not_configured: 503,
  step_up_required: 403,
  creation_paused: 503,
  not_found: 404,
  revision_conflict: 409,
  invalid_transition: 409,
  idempotency_conflict: 422,
  locked: 423,
  internal: 500,
};

export function httpStatusOf(error: AppError): number {
  return STATUS[error.code];
}

export function errorBody(error: AppError): ErrorResponse {
  return {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: { ...error.details } } : {}),
    },
  };
}

export const unauthenticated: ErrorResponse = {
  error: { code: 'unauthenticated', message: 'Missing or invalid credential' },
};
