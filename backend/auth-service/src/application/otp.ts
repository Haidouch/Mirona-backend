import type { OtpChannel, OtpPurpose } from '../db';
import { AppError, badRequest, tooManyRequests } from '@mirona/shared';
import { OTP_LIMITS } from '../domain/identity';
import { randomDigits, sha256 } from '../infrastructure/crypto';
import { loginCodeEmail, smsCode, verificationEmail } from '../infrastructure/templates';
import type { AuthDeps } from './deps';

interface IssueOtp {
  userId: string | null;
  destination: string;
  channel: OtpChannel;
  purpose: OtpPurpose;
  name?: string;
}

const hashCode = (otpId: string, code: string) => sha256(`${otpId}:${code}`);

// production without Twilio (or SMTP): say so before anything is stored
export function assertChannelAvailable(deps: AuthDeps, channel: OtpChannel): void {
  if (channel === 'sms' && !deps.sms.available) {
    throw new AppError(503, 'SMS_UNAVAILABLE', 'Codes by SMS are not available, use an e-mail address');
  }
  if (channel === 'email' && !deps.email.available) {
    throw new AppError(503, 'EMAIL_UNAVAILABLE', 'Codes by e-mail are not available');
  }
}

// Creates a 6-digit code, stores only its hash and sends it by e-mail or SMS.
export async function issueOtp(deps: AuthDeps, request: IssueOtp): Promise<void> {
  const { db, env } = deps;
  assertChannelAvailable(deps, request.channel);
  const since = new Date(Date.now() - 60 * 60 * 1000);
  const recent = await db.otp.findMany({
    where: { destination: request.destination, purpose: request.purpose, createdAt: { gte: since } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
  if (recent.length >= OTP_LIMITS.maxSendsPerHour) {
    throw tooManyRequests('Too many codes requested, try again later', 'OTP_RATE_LIMITED');
  }
  const last = recent[0];
  if (last && Date.now() - last.createdAt.getTime() < OTP_LIMITS.minSecondsBetweenSends * 1000) {
    throw tooManyRequests('Please wait a minute before asking for a new code', 'OTP_RATE_LIMITED');
  }

  const code = randomDigits(6);
  const otp = await db.otp.create({
    data: {
      userId: request.userId,
      destination: request.destination,
      channel: request.channel,
      purpose: request.purpose,
      codeHash: 'pending',
      expiresAt: new Date(Date.now() + env.OTP_TTL_MINUTES * 60_000),
    },
  });
  await db.otp.update({ where: { id: otp.id }, data: { codeHash: hashCode(otp.id, code) } });

  if (request.channel === 'sms') {
    await deps.sms.send(request.destination, smsCode(env.APP_NAME, code, env.OTP_TTL_MINUTES));
  } else if (request.purpose === 'verify_email') {
    await deps.email.send(
      verificationEmail(env.APP_NAME, request.destination, request.name ?? '', code, env.OTP_TTL_MINUTES),
    );
  } else {
    await deps.email.send(loginCodeEmail(env.APP_NAME, request.destination, code, env.OTP_TTL_MINUTES));
  }
}

// Checks the latest live code for that destination and purpose; each wrong guess counts.
export async function consumeOtp(
  deps: AuthDeps,
  destination: string,
  purpose: OtpPurpose,
  code: string,
): Promise<{ userId: string | null }> {
  const otp = await deps.db.otp.findFirst({
    where: { destination, purpose, consumedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
  });
  const invalid = badRequest('The code is invalid or has expired', 'INVALID_OTP');
  if (!otp) throw invalid;
  if (otp.attempts >= OTP_LIMITS.maxAttempts) {
    throw tooManyRequests('Too many wrong codes, ask for a new one', 'OTP_LOCKED');
  }
  if (otp.codeHash !== hashCode(otp.id, code)) {
    await deps.db.otp.update({ where: { id: otp.id }, data: { attempts: { increment: 1 } } });
    throw invalid;
  }
  // conditional update: two concurrent requests with the right code can't both succeed
  const consumed = await deps.db.otp.updateMany({
    where: { id: otp.id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  if (consumed.count === 0) throw invalid;
  return { userId: otp.userId };
}
