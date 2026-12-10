import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { conflict } from '../errors';
import { createLogger } from '../logger';
import { createServiceApp, finishApp } from './app';
import { created, page, pageQuery } from './respond';
import { input, validate } from './validate';

const itemBody = z.object({ name: z.string().trim().min(2) }).strict();

function testApp(ready?: () => Promise<void>) {
  const app = createServiceApp({
    name: 'test-service',
    logger: createLogger('test-service', 'silent'),
    corsOrigins: ['http://localhost:3000'],
    ready,
  });
  app.post('/items', validate({ body: itemBody }), (_req, res) => {
    created(res, '/items/1', { id: '1', ...input<typeof itemBody>(res).body });
  });
  app.get('/items', validate({ query: pageQuery }), (_req, res) => {
    page(res, [{ id: '1' }], input<never, typeof pageQuery>(res).query, 41);
  });
  app.post('/duplicate', () => {
    throw conflict('This name is taken', 'NAME_TAKEN');
  });
  app.post('/prisma-unique', () => {
    throw Object.assign(new Error('Unique constraint failed on the fields: (`email`)'), { code: 'P2002' });
  });
  app.post('/crash', () => {
    throw new Error('connection to 10.0.0.3 refused');
  });
  return finishApp(app);
}

describe('createServiceApp', () => {
  const api = request(testApp());

  it('answers 201 with a Location header and the data envelope', async () => {
    const res = await api.post('/items').send({ name: '  Coupe  ' }).expect(201);
    expect(res.headers.location).toBe('/items/1');
    expect(res.body).toEqual({ data: { id: '1', name: 'Coupe' } });
  });

  it('lists with page metadata', async () => {
    const res = await api.get('/items?page=2&size=20').expect(200);
    expect(res.body.meta).toEqual({ page: 2, size: 20, total: 41, totalPages: 3 });
  });

  it('refuses invalid input with the fields at fault', async () => {
    const res = await api.post('/items').send({ name: 'x', extra: true }).expect(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(res.body.error.details.map((d: { field: string }) => d.field)).toContain('name');
    expect((await api.get('/items?size=1000')).status).toBe(400);
  });

  it('answers malformed JSON with INVALID_JSON, not a crash', async () => {
    const res = await api
      .post('/items')
      .set('content-type', 'application/json')
      .send('{"name": ')
      .expect(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('maps known errors to their status and hides unknown ones', async () => {
    expect((await api.post('/duplicate')).body.error).toMatchObject({ code: 'NAME_TAKEN' });
    expect((await api.post('/prisma-unique')).status).toBe(409);
    const crash = await api.post('/crash').expect(500);
    expect(crash.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(crash.body)).not.toContain('10.0.0.3');
  });

  it('answers unknown routes with a JSON 404', async () => {
    expect((await api.get('/nope').expect(404)).body.error.code).toBe('NOT_FOUND');
  });

  it('keeps a valid incoming request id and makes one otherwise', async () => {
    expect((await api.get('/health')).headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect((await api.get('/health').set('x-request-id', 'req-12345678')).headers['x-request-id']).toBe(
      'req-12345678',
    );
    expect((await api.get('/health').set('x-request-id', '<script>')).headers['x-request-id']).not.toBe(
      '<script>',
    );
  });

  it('sends security headers and allows only the configured origins', async () => {
    const res = await api.get('/health').set('origin', 'http://localhost:3000');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(
      (await api.get('/health').set('origin', 'https://evil.example')).headers['access-control-allow-origin'],
    ).toBeUndefined();
    const preflight = await api.options('/items').set('origin', 'http://localhost:3000').expect(204);
    expect(preflight.headers['access-control-allow-headers']).toContain('Idempotency-Key');
  });

  it('reports readiness from its dependency check', async () => {
    expect((await api.get('/ready')).status).toBe(200);
    const down = request(testApp(() => Promise.reject(new Error('database down'))));
    expect((await down.get('/ready')).status).toBe(503);
    expect((await api.get('/metrics')).text).toContain('http_request_duration_seconds');
  });
});
