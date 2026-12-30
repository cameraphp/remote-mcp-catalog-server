import * as z from 'zod/v4';

export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'PRODUCT_NOT_FOUND',
  'PRODUCT_NOT_SAVEABLE',
  'PROJECT_NOT_FOUND',
  'INVALID_CURSOR',
  'IDEMPOTENCY_CONFLICT',
  'BACKEND_BUSY',
  'BACKEND_UNAVAILABLE',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** An expected failure with a message that is safe to show to the caller. */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly guidance: string;

  constructor(code: ErrorCode, message: string, guidance: string, retryable = false) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.guidance = guidance;
    this.retryable = retryable;
  }
}

export const errorBodySchema = z.strictObject({
  code: z.enum(ERROR_CODES),
  message: z.string().max(500),
  guidance: z.string().max(500),
  retryable: z.boolean(),
});
export type ErrorBody = z.infer<typeof errorBodySchema>;

export function toErrorBody(error: DomainError): ErrorBody {
  return { code: error.code, message: error.message, guidance: error.guidance, retryable: error.retryable };
}
