import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../errors';

interface PrismaLikeError {
  code?: string;
  meta?: { target?: unknown };
}

function toAppError(err: unknown): AppError | null {
  if (err instanceof AppError) return err;

  const { type, name, code } = err as { type?: string; name?: string; code?: string };
  if (type === 'entity.parse.failed')
    return new AppError(400, 'INVALID_JSON', 'The request body is not valid JSON');
  if (type === 'entity.too.large')
    return new AppError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large');
  // multer (uploads), matched by name so the shared package doesn't depend on it
  if (name === 'MulterError') {
    return code === 'LIMIT_FILE_SIZE'
      ? new AppError(413, 'FILE_TOO_LARGE', 'The file is too large')
      : new AppError(400, 'INVALID_UPLOAD', 'The upload is invalid');
  }

  // Prisma known request errors, matched by code so the shared package doesn't depend on Prisma
  switch ((err as PrismaLikeError).code) {
    case 'P2002':
      return new AppError(409, 'CONFLICT', 'A record with the same unique value already exists');
    case 'P2003':
      return new AppError(409, 'CONFLICT', 'This record is linked to other records');
    case 'P2025':
      return new AppError(404, 'NOT_FOUND', 'Record not found');
    default:
      return null;
  }
}

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.path} not found`, requestId: req.id },
  });
}

// Internal details (SQL, stack traces) are logged, never sent to the client.
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const known = toAppError(err);
  if (!known || known.status >= 500) req.log?.error({ err }, 'request failed');

  res.status(known?.status ?? 500).json({
    error: {
      code: known?.code ?? 'INTERNAL_ERROR',
      message: known?.message ?? 'Something went wrong, please try again later',
      ...(known?.details && { details: known.details }),
      requestId: req.id,
    },
  });
}
