import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { checkRouteDocs } from '@mirona/shared';
import { createApp } from '../src/app';
import { loadEnv } from '../src/config/env';
import { createAuth, createDeps } from '../src/container';
import { apiDocs } from '../src/presentation/docs';

const env = loadEnv();
const deps = createDeps(env);
const app = createApp(deps, createAuth(env));
afterAll(() => deps.db.$disconnect());

describe('API docs', () => {
  it('has a summary for every route, and none for a route that does not exist', () => {
    expect(checkRouteDocs(app, apiDocs.routes)).toEqual({ undocumented: [], unknown: [] });
  });

  it('serves the OpenAPI document and Swagger UI', async () => {
    const spec = (await request(app).get('/docs/openapi.json').expect(200)).body;
    expect(spec.info.title).toBe(apiDocs.title);
    expect(Object.keys(spec.paths).length).toBeGreaterThan(0);
    expect((await request(app).get('/docs/').expect(200)).text).toContain('swagger-ui');
  });
});
