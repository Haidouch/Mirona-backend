import { describe, expect, it } from 'vitest';
import { AppError } from './errors';
import { createLogger } from './logger';
import { createEmailSender, createSmsSender } from './notify';

const logger = createLogger('test', 'silent');

describe('notification senders without a provider', () => {
  it('write messages to the log in development', async () => {
    const sms = createSmsSender({ NODE_ENV: 'development' }, logger);
    expect(sms.available).toBe(true);
    await expect(sms.send('+212600000000', 'code 123456')).resolves.toBeUndefined();
    expect(createEmailSender({}, logger).available).toBe(true);
  });

  it('refuse to send in production, so one-time codes never end up in logs', async () => {
    const sms = createSmsSender({ NODE_ENV: 'production' }, logger);
    const email = createEmailSender({ NODE_ENV: 'production' }, logger);
    expect([sms.available, email.available]).toEqual([false, false]);
    await expect(sms.send('+212600000000', 'code 123456')).rejects.toMatchObject({
      status: 503,
      code: 'SMS_UNAVAILABLE',
    });
    await expect(email.send({ to: 'a@b.test', subject: 's', text: 't', html: 'h' })).rejects.toBeInstanceOf(
      AppError,
    );
  });

  it('use the provider when it is configured', () => {
    expect(
      createEmailSender(
        { NODE_ENV: 'production', SMTP_HOST: 'smtp.test', SMTP_FROM: 'Mirona <a@b.test>' },
        logger,
      ).available,
    ).toBe(true);
    expect(
      createSmsSender(
        {
          NODE_ENV: 'production',
          TWILIO_ACCOUNT_SID: 'AC00000000000000000000000000000000',
          TWILIO_AUTH_TOKEN: 'x',
          TWILIO_FROM: '+15550000000',
        },
        logger,
      ).available,
    ).toBe(true);
  });
});
