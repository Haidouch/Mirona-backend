export interface FieldError {
  field: string;
  message: string;
}

// Business errors carry no HTTP knowledge beyond the status the presentation layer maps them to.
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: FieldError[],
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, code = 'BAD_REQUEST', details?: FieldError[]) =>
  new AppError(400, code, message, details);

export const validationError = (details: FieldError[]) =>
  new AppError(400, 'VALIDATION_ERROR', 'The request contains invalid fields', details);

export const unauthorized = (message = 'Authentication required', code = 'UNAUTHORIZED') =>
  new AppError(401, code, message);

export const forbidden = (message = 'You are not allowed to do this') =>
  new AppError(403, 'FORBIDDEN', message);

export const notFound = (resource: string) => new AppError(404, 'NOT_FOUND', `${resource} not found`);

export const conflict = (message: string, code = 'CONFLICT') => new AppError(409, code, message);

export const tooManyRequests = (message: string, code = 'TOO_MANY_REQUESTS') =>
  new AppError(429, code, message);

// another service failed or could not be reached
export const upstreamError = (service: string, message = `${service} is unavailable`) =>
  new AppError(503, 'UPSTREAM_UNAVAILABLE', message);
