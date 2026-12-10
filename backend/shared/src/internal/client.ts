import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { currentRequestId } from '../context';
import { AppError, forbidden, upstreamError } from '../errors';
import { describeHandler } from '../http/openapi';

export const INTERNAL_TOKEN_HEADER = 'x-internal-token';

// Guards /internal/* routes: only other Mirona services know the token.
export function requireInternalToken(expected: string) {
  const expectedBuffer = Buffer.from(expected);
  return describeHandler(
    (req: Request, _res: Response, next: NextFunction): void => {
      const given = Buffer.from(req.header(INTERNAL_TOKEN_HEADER) ?? '');
      if (given.length !== expectedBuffer.length || !timingSafeEqual(given, expectedBuffer)) {
        throw forbidden('Internal endpoint');
      }
      next();
    },
    { internal: true },
  );
}

export interface ServiceClientOptions {
  name: string;
  baseUrl: string;
  internalToken: string;
  timeoutMs?: number;
  // GET requests are retried on network errors and 5xx; writes never are
  retries?: number;
}

export interface ServiceClient {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
  patch<T>(path: string, body?: unknown): Promise<T>;
  delete<T>(path: string): Promise<T>;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Synchronous REST between services. 4xx answers come back as AppErrors with the callee's code,
// so a caller can react (e.g. SLOT_UNAVAILABLE); network errors and crashes become 503 UPSTREAM_UNAVAILABLE.
export function createServiceClient(options: ServiceClientOptions): ServiceClient {
  const { name, baseUrl, internalToken, timeoutMs = 3000, retries = 2 } = options;

  async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const attempts = method === 'GET' ? retries + 1 : 1;
    for (let attempt = 1; ; attempt++) {
      let response: globalThis.Response;
      try {
        response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            'content-type': 'application/json',
            [INTERNAL_TOKEN_HEADER]: internalToken,
            ...(currentRequestId() && { 'x-request-id': currentRequestId() }),
            ...headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        if (attempt < attempts) {
          await sleep(100 * 2 ** attempt);
          continue;
        }
        throw upstreamError(name);
      }

      if (response.status >= 500) {
        if (attempt < attempts) {
          await sleep(100 * 2 ** attempt);
          continue;
        }
        // a 503 with a code is a deliberate answer (e.g. PAYMENTS_UNAVAILABLE): pass it on; crashes stay generic
        const answer = (await response.json().catch(() => ({}))) as {
          error?: { code?: string; message?: string };
        };
        if (response.status === 503 && answer.error?.code) {
          throw new AppError(503, answer.error.code, answer.error.message ?? `${name} is unavailable`);
        }
        throw upstreamError(name);
      }
      if (response.status === 204) return undefined as T;

      const payload = (await response.json().catch(() => ({}))) as {
        data?: T;
        error?: { code?: string; message?: string; details?: { field: string; message: string }[] };
      };
      if (!response.ok) {
        throw new AppError(
          response.status,
          payload.error?.code ?? 'UPSTREAM_ERROR',
          payload.error?.message ?? `${name} answered ${response.status}`,
          payload.error?.details,
        );
      }
      return (payload.data ?? payload) as T;
    }
  }

  return {
    get: (path) => call('GET', path),
    post: (path, body, headers) => call('POST', path, body, headers),
    patch: (path, body) => call('PATCH', path, body),
    delete: (path) => call('DELETE', path),
  };
}
