import { authenticator } from 'otplib';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createTokenVerifier } from '@mirona/shared';
import { setupAuth } from './helpers';

const t = setupAuth();
const { api } = t;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeEach(t.reset);
afterAll(() => t.deps.db.$disconnect());

describe('tokens', () => {
  it('issues RS256 tokens that other services verify with the published JWKS', async () => {
    const { accessToken } = await t.signUp('amine@mail.test', 'secret-pass-1', 'salon');
    const jwks = (await api.get('/.well-known/jwks.json').expect(200)).body;

    const verify = createTokenVerifier({ jwks, issuer: 'mirona-auth', audience: 'mirona' });
    await expect(verify(accessToken)).resolves.toMatchObject({ roles: ['salon'] });
  });

  it('rotates refresh tokens and revokes the family when an old one is reused (spec 3.8)', async () => {
    const first = await t.signUp('amine@mail.test');
    const second = (await api.post('/auth/refresh').send({ refreshToken: first.refreshToken }).expect(200))
      .body.data;

    // the stolen first token comes back: refused, and the legitimate second one dies with it
    expect((await api.post('/auth/refresh').send({ refreshToken: first.refreshToken })).status).toBe(401);
    expect((await api.post('/auth/refresh').send({ refreshToken: second.refreshToken })).status).toBe(401);
  });

  it('logs out: the refresh token is revoked and the access token rejected at once', async () => {
    const { accessToken, refreshToken } = await t.signUp('amine@mail.test');
    await api.get('/auth/introspect').set(bearer(accessToken)).expect(204);

    await api.post('/auth/logout').set(bearer(accessToken)).send({ refreshToken }).expect(204);

    expect((await api.get('/auth/introspect').set(bearer(accessToken))).status).toBe(401);
    expect((await api.get('/auth/me').set(bearer(accessToken))).status).toBe(401);
    expect((await api.post('/auth/refresh').send({ refreshToken })).status).toBe(401);
  });

  it('lets anonymous requests through the gateway check and exposes the user to services', async () => {
    await api.get('/auth/introspect').expect(204);
    const { accessToken } = await t.signUp('amine@mail.test', 'secret-pass-1', 'barber');
    const res = await api.get('/auth/introspect').set(bearer(accessToken)).expect(204);
    expect(res.headers['x-user-roles']).toBe('barber');

    expect((await api.post('/internal/introspect').send({ token: accessToken })).status).toBe(403);
    const internal = await api
      .post('/internal/introspect')
      .set('x-internal-token', t.deps.env.INTERNAL_TOKEN)
      .send({ token: accessToken });
    expect(internal.body.data).toMatchObject({ active: true, roles: ['barber'] });
  });
});

describe('two-factor authentication', () => {
  it('requires a TOTP code after the password once enabled', async () => {
    const { accessToken } = await t.signUp('amine@mail.test');
    const { secret } = (await api.post('/auth/mfa/setup').set(bearer(accessToken)).expect(200)).body.data;
    await api.post('/auth/mfa/enable').set(bearer(accessToken)).send({ code: '123456' }).expect(400);
    await api
      .post('/auth/mfa/enable')
      .set(bearer(accessToken))
      .send({ code: authenticator.generate(secret) })
      .expect(204);

    const stored = await t.deps.db.user.findUniqueOrThrow({ where: { email: 'amine@mail.test' } });
    expect(stored.mfaSecret).not.toContain(secret);

    const step1 = (
      await api.post('/auth/login').send({ identifier: 'amine@mail.test', password: 'secret-pass-1' })
    ).body.data;
    expect(step1).toEqual({ mfaRequired: true, mfaToken: expect.any(String) });

    const wrong = await api.post('/auth/mfa/verify').send({ mfaToken: step1.mfaToken, code: '000000' });
    expect(wrong.status).toBe(401);
    const step2 = await api
      .post('/auth/mfa/verify')
      .send({ mfaToken: step1.mfaToken, code: authenticator.generate(secret) });
    expect(step2.status).toBe(200);
    expect(step2.body.data.accessToken).toBeTruthy();
  });
});

describe('Google sign-in', () => {
  it('creates an account, then links an existing one with the same verified e-mail', async () => {
    t.google.identities.set('google-token-new-user-xxxxxx', {
      googleId: 'g-1',
      email: 'new@gmail.test',
      emailVerified: true,
      name: 'New',
    });
    const created = await api.post('/auth/google').send({ idToken: 'google-token-new-user-xxxxxx' });
    expect(created.status).toBe(200);
    expect(t.events.ofType('UserCreated')).toHaveLength(1);

    await t.signUp('amine@mail.test');
    t.google.identities.set('google-token-existing-xxxxxx', {
      googleId: 'g-2',
      email: 'amine@mail.test',
      emailVerified: true,
      name: 'Amine',
    });
    await api.post('/auth/google').send({ idToken: 'google-token-existing-xxxxxx' }).expect(200);

    const linked = await t.deps.db.user.findUniqueOrThrow({ where: { email: 'amine@mail.test' } });
    expect(linked.googleId).toBe('g-2');
    expect(await t.deps.db.user.count()).toBe(2);
  });
});
