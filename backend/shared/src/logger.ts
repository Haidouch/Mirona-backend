import pino, { type Logger } from 'pino';

export function createLogger(service: string, level = process.env.LOG_LEVEL ?? 'info'): Logger {
  return pino({
    name: service,
    level: process.env.NODE_ENV === 'test' ? 'silent' : level,
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    // never log credentials, tokens or one-time codes
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-internal-token"]',
        '*.password',
        '*.newPassword',
        '*.token',
        '*.refreshToken',
        '*.code',
      ],
      censor: '[redacted]',
    },
  });
}

export type { Logger };
