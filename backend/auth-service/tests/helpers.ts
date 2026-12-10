import request from 'supertest';
import { RecordingEventPublisher, RecordingNotifier } from '@mirona/shared';
import { createApp } from '../src/app';
import type { AuthDeps } from '../src/application/deps';
import { loadEnv } from '../src/config/env';
import { createDeps } from '../src/container';
import type { GoogleIdentity, GoogleVerifier } from '../src/infrastructure/google';

export class FakeGoogle implements GoogleVerifier {
  identities = new Map<string, GoogleIdentity>();
  async verify(idToken: string): Promise<GoogleIdentity> {
    const identity = this.identities.get(idToken);
    if (!identity) throw new Error('unknown token');
    return identity;
  }
}

export function setupAuth() {
  const notifier = new RecordingNotifier();
  const events = new RecordingEventPublisher();
  const google = new FakeGoogle();
  const deps: AuthDeps = createDeps(loadEnv(), { email: notifier, sms: notifier, events, google });
  const api = request(createApp(deps));

  const lastCode = (to: string) => {
    const text = [
      ...notifier.emails.filter((m) => m.to === to).map((m) => m.text),
      ...notifier.sms.filter((m) => m.to === to).map((m) => m.body),
    ].pop();
    const code = text?.match(/\b(\d{6})\b/)?.[1];
    if (!code) throw new Error(`no code sent to ${to}`);
    return code;
  };

  const reset = async () => {
    await deps.db.$executeRawUnsafe(
      'TRUNCATE login_audits, password_resets, otps, refresh_tokens, users RESTART IDENTITY CASCADE',
    );
    notifier.emails.length = 0;
    notifier.sms.length = 0;
    events.clear();
  };

  // a verified, active account with a password, signed in
  const signUp = async (email: string, password = 'secret-pass-1', role = 'client') => {
    await api.post('/auth/register').send({ name: 'Test User', email, password, role }).expect(201);
    await api
      .post('/auth/otp/verify')
      .send({ purpose: 'verify_email', identifier: email, code: lastCode(email) })
      .expect(200);
    const { body } = await api.post('/auth/login').send({ identifier: email, password }).expect(200);
    return body.data as { accessToken: string; refreshToken: string };
  };

  return { deps, api, notifier, events, google, lastCode, reset, signUp };
}
