import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../errors';
import { createServiceClient, requireInternalToken } from './client';

const token = 'test-internal-token-0123456789';
let server: Server;
let baseUrl: string;
let calls: Record<string, number> = {};

// a fake callee answering the way real services do
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(requireInternalToken(token));
  app.use((req, _res, next) => {
    calls[req.path] = (calls[req.path] ?? 0) + 1;
    next();
  });
  app.get('/internal/ok', (_req, res) => void res.json({ data: { hello: 'world' } }));
  app.get('/internal/conflict', (_req, res) => {
    res.status(409).json({ error: { code: 'SLOT_UNAVAILABLE', message: 'This slot is taken' } });
  });
  app.post('/internal/disabled', (_req, res) => {
    res
      .status(503)
      .json({ error: { code: 'PAYMENTS_UNAVAILABLE', message: 'Online payment is not configured' } });
  });
  app.all('/internal/crash', (_req, res) => {
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'SQL details that must not leak' } });
  });
  app.get('/internal/flaky', (req, res) => {
    if (calls[req.path] === 1) res.status(502).end();
    else res.json({ data: { recovered: true } });
  });
  app.use((err: AppError, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(err.status).json({ error: { code: err.code, message: err.message } });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => {
  calls = {};
});
afterAll(() => new Promise((resolve) => server.close(resolve)));

const client = () => createServiceClient({ name: 'callee', baseUrl, internalToken: token, retries: 2 });

const failureOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error as AppError;
  }
  throw new Error('expected the call to fail');
};

describe('createServiceClient', () => {
  it('returns the data of a successful answer', async () => {
    expect(await client().get('/internal/ok')).toEqual({ hello: 'world' });
  });

  it("passes on the callee's error code, so the caller can react to it", async () => {
    const error = await failureOf(client().get('/internal/conflict'));
    expect(error).toBeInstanceOf(AppError);
    expect([error.status, error.code]).toEqual([409, 'SLOT_UNAVAILABLE']);
  });

  it('passes on a deliberate 503 with its code (a feature that is not configured)', async () => {
    const error = await failureOf(client().post('/internal/disabled', {}));
    expect([error.status, error.code]).toEqual([503, 'PAYMENTS_UNAVAILABLE']);
  });

  it('hides a crash behind UPSTREAM_UNAVAILABLE, after retrying reads', async () => {
    const error = await failureOf(client().get('/internal/crash'));
    expect([error.status, error.code]).toEqual([503, 'UPSTREAM_UNAVAILABLE']);
    expect(error.message).not.toContain('SQL');
    expect(calls['/internal/crash']).toBe(3);
  });

  it('never retries a write, which might have been applied', async () => {
    await failureOf(client().post('/internal/crash', {}));
    expect(calls['/internal/crash']).toBe(1);
  });

  it('recovers when a retried read succeeds', async () => {
    expect(await client().get('/internal/flaky')).toEqual({ recovered: true });
  });

  it('reports an unreachable service as UPSTREAM_UNAVAILABLE', async () => {
    const offline = createServiceClient({
      name: 'offline',
      baseUrl: 'http://127.0.0.1:1',
      internalToken: token,
      retries: 0,
    });
    const error = await failureOf(offline.get('/internal/ok'));
    expect([error.status, error.code]).toEqual([503, 'UPSTREAM_UNAVAILABLE']);
  });

  it('is refused by the callee without the right internal token', async () => {
    const intruder = createServiceClient({
      name: 'callee',
      baseUrl,
      internalToken: 'wrong-token-of-the-same-size',
      retries: 0,
    });
    const error = await failureOf(intruder.get('/internal/ok'));
    expect([error.status, error.code]).toEqual([403, 'FORBIDDEN']);
  });
});
