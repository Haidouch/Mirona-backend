import bcrypt from 'bcrypt';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { setupAuth } from './helpers';

const t = setupAuth();
const { api } = t;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

beforeEach(t.reset);
afterAll(() => t.deps.db.$disconnect());

async function signInAdmin() {
  await t.deps.db.user.create({
    data: {
      name: 'Admin',
      email: 'admin@mirona.test',
      roles: ['admin'],
      status: 'active',
      passwordHash: await bcrypt.hash('admin-pass-1', 4),
    },
  });
  const { body } = await api
    .post('/auth/login')
    .send({ identifier: 'admin@mirona.test', password: 'admin-pass-1' });
  return body.data.accessToken as string;
}

describe('administration', () => {
  it('keeps user management for admins', async () => {
    const { accessToken } = await t.signUp('client@mail.test');
    expect((await api.get('/auth/users')).status).toBe(401);
    expect((await api.get('/auth/users').set(bearer(accessToken))).status).toBe(403);

    const admin = await signInAdmin();
    const res = await api.get('/auth/users?role=client').set(bearer(admin)).expect(200);
    expect(res.body.meta.total).toBe(1);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|mfaSecret/);
  });

  it('suspends an account: sessions end, sign-in is refused, consumers are told', async () => {
    const client = await t.signUp('client@mail.test');
    const admin = await signInAdmin();
    const user = await t.deps.db.user.findUniqueOrThrow({ where: { email: 'client@mail.test' } });

    await api
      .patch(`/auth/users/${user.id}/status`)
      .set(bearer(admin))
      .send({ status: 'suspended', reason: 'fraud' })
      .expect(200);

    expect((await api.get('/auth/introspect').set(bearer(client.accessToken))).status).toBe(401);
    expect((await api.post('/auth/refresh').send({ refreshToken: client.refreshToken })).status).toBe(401);
    const login = await api
      .post('/auth/login')
      .send({ identifier: 'client@mail.test', password: 'secret-pass-1' });
    expect(login.body.error.code).toBe('ACCOUNT_SUSPENDED');
    expect(t.events.ofType('UserSuspended')).toEqual([{ userId: user.id, reason: 'fraud' }]);

    await api
      .patch(`/auth/users/${user.id}/status`)
      .set(bearer(admin))
      .send({ status: 'active' })
      .expect(200);
    expect(
      (await api.post('/auth/login').send({ identifier: 'client@mail.test', password: 'secret-pass-1' }))
        .status,
    ).toBe(200);
  });

  it('creates staff accounts, including admins', async () => {
    const admin = await signInAdmin();
    const res = await api
      .post('/auth/users')
      .set(bearer(admin))
      .send({ name: 'Support', email: 'support@mirona.test', password: 'support-pass-1', roles: ['admin'] });
    expect(res.status).toBe(201);
    expect(res.headers.location).toBe(`/auth/users/${res.body.data.id}`);
  });
});

describe('GDPR erasure', () => {
  it('anonymizes the account on request and tells the other services', async () => {
    const { accessToken } = await t.signUp('client@mail.test');
    await api.delete('/auth/me').set(bearer(accessToken)).send({ password: 'wrong-pass-1' }).expect(401);
    await api.delete('/auth/me').set(bearer(accessToken)).send({ password: 'secret-pass-1' }).expect(204);

    const user = await t.deps.db.user.findFirstOrThrow({ where: { status: 'deleted' } });
    expect(user).toMatchObject({ email: null, phone: null, passwordHash: null, name: 'Deleted user' });
    expect(t.events.ofType('UserDeleted')).toEqual([{ userId: user.id }]);
    expect((await api.get('/auth/introspect').set(bearer(accessToken))).status).toBe(401);
    // the e-mail can be used again
    await api
      .post('/auth/register')
      .send({ name: 'Again', email: 'client@mail.test', password: 'secret-pass-1' })
      .expect(201);
  });
});

describe('internal API', () => {
  it('gives other services contact details, behind the internal token', async () => {
    await t.signUp('client@mail.test');
    const user = await t.deps.db.user.findUniqueOrThrow({ where: { email: 'client@mail.test' } });

    expect((await api.get(`/internal/users?ids=${user.id}`)).status).toBe(403);
    const res = await api
      .get(`/internal/users?ids=${user.id}`)
      .set('x-internal-token', t.deps.env.INTERNAL_TOKEN);
    expect(res.body.data).toEqual([
      {
        id: user.id,
        name: 'Test User',
        email: 'client@mail.test',
        phone: null,
        roles: ['client'],
        status: 'active',
      },
    ]);
  });
});
