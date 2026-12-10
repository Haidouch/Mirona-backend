import { randomUUID } from 'node:crypto';
import type express from 'express';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../logger';
import { createServiceApp, finishApp } from '../http/app';
import { createTestTokens } from '../testing';
import { createAuthMiddleware, createTokenVerifier, requireRoles } from './tokens';

let tokens: Awaited<ReturnType<typeof createTestTokens>>;
let api: ReturnType<typeof request>;

beforeAll(async () => {
  tokens = await createTestTokens();
  const { authenticate, optionalAuth } = createAuthMiddleware(
    createTokenVerifier({ jwks: tokens.jwks, issuer: tokens.issuer, audience: tokens.audience }),
  );
  const app = createServiceApp({ name: 'test', logger: createLogger('test', 'silent') });
  app.get('/me', authenticate, (req, res) => void res.json({ data: req.user }));
  app.get('/admin', authenticate, requireRoles('admin'), (_req, res) => void res.json({ data: 'secret' }));
  app.get('/public', optionalAuth, (req: express.Request, res) => void res.json({ data: req.user ?? null }));
  api = request(finishApp(app));
});

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('access tokens', () => {
  it('accepts a valid token and exposes the user and roles', async () => {
    const userId = randomUUID();
    const res = await api
      .get('/me')
      .set(bearer(await tokens.sign(userId, ['client', 'barber'])))
      .expect(200);
    expect(res.body.data).toMatchObject({ id: userId, roles: ['client', 'barber'] });
  });

  it('refuses a missing, malformed or foreign token', async () => {
    expect((await api.get('/me')).status).toBe(401);
    expect((await api.get('/me').set(bearer('not-a-jwt'))).body.error.code).toBe('INVALID_TOKEN');
    // signed by another key, for another issuer
    const other = await createTestTokens('someone-else');
    expect((await api.get('/me').set(bearer(await other.sign(randomUUID(), ['admin'])))).status).toBe(401);
  });

  it('checks roles', async () => {
    expect((await api.get('/admin').set(bearer(await tokens.sign(randomUUID(), ['client'])))).status).toBe(
      403,
    );
    expect((await api.get('/admin').set(bearer(await tokens.sign(randomUUID(), ['admin'])))).status).toBe(
      200,
    );
  });

  it('lets anonymous users through optional routes, but not with a bad token', async () => {
    expect((await api.get('/public').expect(200)).body.data).toBeNull();
    expect((await api.get('/public').set(bearer('broken'))).status).toBe(401);
  });
});
