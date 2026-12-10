import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { setupAuth } from './helpers';

const t = setupAuth();
const { api } = t;

beforeEach(t.reset);
afterAll(() => t.deps.db.$disconnect());

describe('sign-up', () => {
  it('registers with e-mail, verifies the code and signs in (spec 3.8: a new user can register and sign in)', async () => {
    const res = await api
      .post('/auth/register')
      .send({ name: 'Yassine', email: 'Yassine@Mail.test', password: 'secret-pass-1', role: 'barber' });

    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      email: 'yassine@mail.test',
      roles: ['barber'],
      status: 'pending_verification',
    });
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
    expect(t.events.ofType('UserCreated')).toEqual([expect.objectContaining({ roles: ['barber'] })]);

    const verified = await api.post('/auth/otp/verify').send({
      purpose: 'verify_email',
      identifier: 'yassine@mail.test',
      code: t.lastCode('yassine@mail.test'),
    });
    expect(verified.body.data).toMatchObject({ status: 'active', emailVerified: true });
    expect(t.events.ofType('UserVerified')).toHaveLength(1);

    const login = await api
      .post('/auth/login')
      .send({ identifier: 'yassine@mail.test', password: 'secret-pass-1' });
    expect(login.status).toBe(200);
    expect(login.body.data).toMatchObject({ tokenType: 'Bearer', expiresIn: 900 });
  });

  it('registers by phone without a password and signs in with an SMS code', async () => {
    await api.post('/auth/register').send({ name: 'Sara', phone: '06 12 34 56 78' }).expect(201);
    const phone = '+212612345678';
    await api
      .post('/auth/otp/verify')
      .send({ purpose: 'verify_phone', identifier: phone, code: t.lastCode(phone) })
      .expect(200);

    // the minimum gap between two codes
    await t.deps.db.otp.updateMany({ data: { createdAt: new Date(Date.now() - 120_000) } });
    await api.post('/auth/otp/send').send({ purpose: 'login', identifier: phone }).expect(202);
    const res = await api
      .post('/auth/otp/verify')
      .send({ purpose: 'login', identifier: phone, code: t.lastCode(phone) });

    expect(res.status).toBe(200);
    expect(res.body.data.accessToken).toBeTruthy();
  });

  it('refuses phone sign-up and SMS codes up front when SMS is not configured (production)', async () => {
    await api.post('/auth/register').send({ name: 'Sara', phone: '06 12 34 56 78' }).expect(201);
    const working = t.deps.sms;
    t.deps.sms = {
      available: false,
      send: async () => {
        throw new Error('must not be called');
      },
    };
    try {
      const signUp = await api.post('/auth/register').send({ name: 'Omar', phone: '0687654321' });
      expect([signUp.status, signUp.body.error.code]).toEqual([503, 'SMS_UNAVAILABLE']);
      expect(await t.deps.db.user.count({ where: { phone: '+212687654321' } })).toBe(0);

      await t.deps.db.otp.updateMany({ data: { createdAt: new Date(Date.now() - 120_000) } });
      const code = await api.post('/auth/otp/send').send({ purpose: 'login', identifier: '+212612345678' });
      expect([code.status, code.body.error?.code]).toEqual([503, 'SMS_UNAVAILABLE']);
    } finally {
      t.deps.sms = working;
    }
  });

  it('refuses admin at sign-up, weak passwords and duplicates', async () => {
    const admin = await api
      .post('/auth/register')
      .send({ name: 'Eve', email: 'eve@mail.test', password: 'secret-pass-1', role: 'admin' });
    expect(admin.status).toBe(400);

    const weak = await api
      .post('/auth/register')
      .send({ name: 'Eve', email: 'eve@mail.test', password: 'short' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.details[0].field).toBe('password');

    await api
      .post('/auth/register')
      .send({ name: 'Eve', email: 'eve@mail.test', password: 'secret-pass-1' })
      .expect(201);
    const duplicate = await api
      .post('/auth/register')
      .send({ name: 'Eve', email: 'EVE@mail.test', password: 'secret-pass-1' });
    expect(duplicate.status).toBe(409);
  });

  it('limits code requests and wrong guesses', async () => {
    await api.post('/auth/register').send({ name: 'Sara', phone: '+212612345678' }).expect(201);
    const tooSoon = await api
      .post('/auth/otp/send')
      .send({ purpose: 'verify_phone', identifier: '+212612345678' });
    expect(tooSoon.status).toBe(429);

    for (let i = 0; i < 5; i++) {
      await api
        .post('/auth/otp/verify')
        .send({ purpose: 'verify_phone', identifier: '+212612345678', code: '000000' });
    }
    const locked = await api
      .post('/auth/otp/verify')
      .send({ purpose: 'verify_phone', identifier: '+212612345678', code: t.lastCode('+212612345678') });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('OTP_LOCKED');
  });
});

describe('sign-in', () => {
  it('answers the same way for an unknown account and a wrong password', async () => {
    await t.signUp('amine@mail.test');
    const unknown = await api
      .post('/auth/login')
      .send({ identifier: 'nobody@mail.test', password: 'secret-pass-1' });
    const wrong = await api
      .post('/auth/login')
      .send({ identifier: 'amine@mail.test', password: 'wrong-pass-1' });
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body.error.code).toBe(wrong.body.error.code);
  });

  it('locks the account for 15 minutes after 5 failures in 15 minutes (spec 3.8)', async () => {
    await t.signUp('amine@mail.test');
    for (let i = 0; i < 5; i++) {
      await api
        .post('/auth/login')
        .send({ identifier: 'amine@mail.test', password: 'wrong-pass-1' })
        .expect(401);
    }
    const locked = await api
      .post('/auth/login')
      .send({ identifier: 'amine@mail.test', password: 'secret-pass-1' });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('ACCOUNT_LOCKED');

    const user = await t.deps.db.user.findUniqueOrThrow({ where: { email: 'amine@mail.test' } });
    expect(user.lockedUntil!.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
    // every attempt is in the audit log
    expect(await t.deps.db.loginAudit.count({ where: { userId: user.id, success: false } })).toBe(5);
  });

  it('resets the password by e-mail link and signs out every session', async () => {
    const { refreshToken } = await t.signUp('amine@mail.test');
    await api.post('/auth/password/forgot').send({ email: 'amine@mail.test' }).expect(202);
    await api.post('/auth/password/forgot').send({ email: 'nobody@mail.test' }).expect(202);

    const link = t.notifier.emails.at(-1)!.text.match(/token=([\w%-]+)/)![1]!;
    await api
      .post('/auth/password/reset')
      .send({ token: decodeURIComponent(link), newPassword: 'new-secret-2' })
      .expect(204);

    expect((await api.post('/auth/refresh').send({ refreshToken })).status).toBe(401);
    expect(
      (await api.post('/auth/login').send({ identifier: 'amine@mail.test', password: 'secret-pass-1' }))
        .status,
    ).toBe(401);
    expect(
      (await api.post('/auth/login').send({ identifier: 'amine@mail.test', password: 'new-secret-2' }))
        .status,
    ).toBe(200);
    // single use
    expect(
      (
        await api
          .post('/auth/password/reset')
          .send({ token: decodeURIComponent(link), newPassword: 'other-secret-3' })
      ).status,
    ).toBe(400);
  });
});
