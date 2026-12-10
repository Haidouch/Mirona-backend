import { Router } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createAuthMiddleware, requireRoles } from '../auth/tokens';
import { requireInternalToken } from '../internal/client';
import { createLogger } from '../logger';
import { createServiceApp, finishApp } from './app';
import { checkRouteDocs, describeHandler, zodToJsonSchema, type RouteDocs } from './openapi';
import { pageQuery } from './respond';
import { validate } from './validate';

const { authenticate, optionalAuth } = createAuthMiddleware(async () => ({
  id: 'u',
  roles: [],
  tokenId: 't',
}));
const noop = (_req: unknown, res: { json: (body: unknown) => void }) => res.json({ data: null });

const routes: RouteDocs = {
  'GET /things': 'List things',
  'POST /things': { summary: 'Create a thing', headers: [{ name: 'Idempotency-Key', required: true }] },
  'GET /things/:id': 'Read a thing',
  'POST /things/:id/photo': 'Upload a photo',
  'GET /bookings/:id': 'Read a booking',
  'POST /internal/things': 'Internal creation',
};

function testApp(docs = routes) {
  const app = createServiceApp({
    name: 'thing-service',
    logger: createLogger('thing-service', 'silent'),
    docs: { title: 'Things API', routes: docs },
  });
  const router = Router();
  router.get(
    '/things',
    optionalAuth,
    validate({ query: pageQuery.extend({ q: z.string().max(50).optional(), sort: z.enum(['new', 'old']) }) }),
    noop,
  );
  router.post(
    '/things',
    authenticate,
    requireRoles('admin', 'salon'),
    validate({
      body: z
        .object({ name: z.string().min(2), price: z.number().positive().nullable().default(null) })
        .strict(),
    }),
    noop,
  );
  router.get('/things/:id', validate({ params: z.object({ id: z.string().uuid() }) }), noop);
  router.post(
    '/things/:id/photo',
    authenticate,
    describeHandler((_req: unknown, _res: unknown, next: () => void) => next(), { upload: 'file' }),
    validate({ body: z.object({ caption: z.string().optional() }) }),
    noop,
  );
  // router-level auth, as booking-service does
  router.use('/bookings', authenticate);
  router.get('/bookings/:id', noop);
  router.post('/internal/things', requireInternalToken('x'.repeat(24)), noop);
  app.use(router);
  return finishApp(app);
}

describe('OpenAPI from the routes', () => {
  it('documents every route with its parameters, body, security and roles', async () => {
    const spec = (await request(testApp()).get('/docs/openapi.json').expect(200)).body;
    expect(Object.keys(spec.paths).sort()).toEqual([
      '/bookings/{id}',
      '/internal/things',
      '/things',
      '/things/{id}',
      '/things/{id}/photo',
    ]);

    const list = spec.paths['/things'].get;
    expect(list.summary).toBe('List things');
    expect(list.security).toEqual([{}, { bearerAuth: [] }]);
    expect(list.parameters).toEqual([
      { name: 'page', in: 'query', required: false, schema: { type: 'integer', minimum: 1, default: 1 } },
      expect.objectContaining({ name: 'size', in: 'query', required: false }),
      { name: 'q', in: 'query', required: false, schema: { type: 'string', maxLength: 50 } },
      { name: 'sort', in: 'query', required: true, schema: { type: 'string', enum: ['new', 'old'] } },
    ]);

    const create = spec.paths['/things'].post;
    expect(create.security).toEqual([{ bearerAuth: [] }]);
    expect(create.description).toContain('**Roles:** admin, salon');
    expect(create.parameters).toEqual([
      { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
    ]);
    expect(create.requestBody.content['application/json'].schema).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 2 },
        price: { type: 'number', minimum: 0, exclusiveMinimum: true, nullable: true, default: null },
      },
      required: ['name'],
      additionalProperties: false,
    });

    expect(spec.paths['/things/{id}'].get.parameters).toEqual([
      { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
    ]);
    expect(spec.paths['/things/{id}'].get.security).toEqual([]);

    const upload = spec.paths['/things/{id}/photo'].post.requestBody.content['multipart/form-data'].schema;
    expect(upload.properties).toEqual({
      file: { type: 'string', format: 'binary' },
      caption: { type: 'string' },
    });

    expect(spec.paths['/bookings/{id}'].get.security).toEqual([{ bearerAuth: [] }]);
    const internal = spec.paths['/internal/things'].post;
    expect([internal.tags, internal.security]).toEqual([['internal'], [{ internalToken: [] }]]);
  });

  it('serves Swagger UI with a content security policy that allows it', async () => {
    const api = request(testApp());
    expect((await api.get('/docs')).headers.location).toBe('docs/');
    const page = await api.get('/docs/').expect(200);
    expect(page.text).toContain('swagger-ui-bundle.js');
    expect(page.headers['content-security-policy']).toContain('https://cdn.jsdelivr.net');
    expect((await api.get('/docs/init.js').expect(200)).text).toContain('SwaggerUIBundle');
    expect((await api.get('/openapi.json').expect(200)).body.info.title).toBe('Things API');
  });

  it('reports routes without a summary and summaries of routes that no longer exist', () => {
    const { 'GET /things': _removed, ...rest } = routes;
    expect(checkRouteDocs(testApp({ ...rest, 'DELETE /gone': 'Old route' }), rest)).toEqual({
      undocumented: ['GET /things'],
      unknown: [],
    });
    expect(checkRouteDocs(testApp(), { ...routes, 'DELETE /gone': 'Old route' }).unknown).toEqual([
      'DELETE /gone',
    ]);
  });

  it('converts the Zod types the services use', () => {
    expect(zodToJsonSchema(z.coerce.date())).toEqual({ type: 'string', format: 'date-time' });
    expect(zodToJsonSchema(z.string().regex(/^\d{6}$/))).toEqual({ type: 'string', pattern: '^\\d{6}$' });
    expect(
      zodToJsonSchema(z.union([z.object({ a: z.string() }), z.object({ b: z.number().int() })])),
    ).toEqual({
      anyOf: [
        { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] },
        { type: 'object', properties: { b: { type: 'integer' } }, required: ['b'] },
      ],
    });
    // what the client sends, before transforms
    expect(
      zodToJsonSchema(
        z
          .string()
          .transform((s) => s.split(','))
          .pipe(z.array(z.string())),
      ),
    ).toEqual({
      type: 'string',
    });
    expect(zodToJsonSchema(z.array(z.string().email()).min(1).max(3))).toEqual({
      type: 'array',
      items: { type: 'string', format: 'email' },
      minItems: 1,
      maxItems: 3,
    });
    expect(zodToJsonSchema(z.record(z.unknown()))).toEqual({ type: 'object', additionalProperties: {} });
  });
});
