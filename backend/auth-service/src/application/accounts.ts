import type { Role, User } from '../db';
import bcrypt from 'bcrypt';
import { authenticator } from 'otplib';
import { badRequest, conflict, notFound, unauthorized, validationError } from '@mirona/shared';
import {
  assertPasswordPolicy,
  normalizeEmail,
  normalizePhone,
  toPublicUser,
  type PublicUser,
} from '../domain/identity';
import { randomToken, sha256 } from '../infrastructure/crypto';
import { passwordResetEmail } from '../infrastructure/templates';
import type { AuthDeps } from './deps';
import { assertChannelAvailable, consumeOtp, issueOtp } from './otp';
import { forgetCachedStatus, revokeAllSessions } from './sessions';

export interface RegisterInput {
  name: string;
  email?: string;
  phone?: string;
  password?: string;
  role: Role;
}

// Sign-up by e-mail + password, or by phone (password optional: the phone code is enough to sign in).
// The account is "pending verification" until the e-mail or phone code is confirmed.
export async function register(deps: AuthDeps, input: RegisterInput): Promise<PublicUser> {
  const email = input.email ? normalizeEmail(input.email) : null;
  const phone = input.phone ? normalizePhone(input.phone) : null;
  if (!email && !phone) {
    throw validationError([{ field: 'email', message: 'an e-mail or a phone number is required' }]);
  }
  if (!phone && !input.password) {
    throw validationError([{ field: 'password', message: 'is required when signing up with an e-mail' }]);
  }
  if (input.password) assertPasswordPolicy(input.password, deps.env.PASSWORD_MIN_LENGTH);
  // a phone-only account is verified by SMS: refuse before creating it if SMS can't be sent
  assertChannelAvailable(deps, email ? 'email' : 'sms');

  const taken = await deps.db.user.findFirst({
    where: { OR: [...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])] },
    select: { email: true, phone: true },
  });
  if (taken) {
    throw conflict(
      taken.email && taken.email === email
        ? 'This e-mail is already registered'
        : 'This phone number is already registered',
      'ACCOUNT_EXISTS',
    );
  }

  const passwordHash = input.password ? await bcrypt.hash(input.password, deps.env.BCRYPT_ROUNDS) : null;
  const user = await deps.db.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: { name: input.name, email, phone, roles: [input.role], passwordHash },
    });
    await deps.events.publish(
      'UserCreated',
      { userId: created.id, roles: created.roles, name: created.name, email, phone },
      tx,
    );
    return created;
  });

  if (email)
    await issueOtp(deps, {
      userId: user.id,
      destination: email,
      channel: 'email',
      purpose: 'verify_email',
      name: user.name,
    });
  else if (phone)
    await issueOtp(deps, { userId: user.id, destination: phone, channel: 'sms', purpose: 'verify_phone' });
  return toPublicUser(user);
}

export async function resendVerification(
  deps: AuthDeps,
  channel: 'email' | 'phone',
  destination: string,
): Promise<void> {
  const normalized = channel === 'email' ? normalizeEmail(destination) : normalizePhone(destination);
  const user = await deps.db.user.findUnique({
    where: channel === 'email' ? { email: normalized } : { phone: normalized },
  });
  // same answer whether or not the account exists
  if (!user || (channel === 'email' ? user.emailVerifiedAt : user.phoneVerifiedAt)) return;
  await issueOtp(deps, {
    userId: user.id,
    destination: normalized,
    channel: channel === 'email' ? 'email' : 'sms',
    purpose: channel === 'email' ? 'verify_email' : 'verify_phone',
    name: user.name,
  });
}

export async function verifyContact(
  deps: AuthDeps,
  channel: 'email' | 'phone',
  destination: string,
  code: string,
): Promise<PublicUser> {
  const normalized = channel === 'email' ? normalizeEmail(destination) : normalizePhone(destination);
  const { userId } = await consumeOtp(
    deps,
    normalized,
    channel === 'email' ? 'verify_email' : 'verify_phone',
    code,
  );
  if (!userId) throw badRequest('The code is invalid or has expired', 'INVALID_OTP');

  const current = await deps.db.user.findUniqueOrThrow({ where: { id: userId } });
  const user = await deps.db.$transaction(async (tx) => {
    const verified = await tx.user.update({
      where: { id: userId },
      data: {
        ...(channel === 'email' ? { emailVerifiedAt: new Date() } : { phoneVerifiedAt: new Date() }),
        status: current.status === 'pending_verification' ? 'active' : current.status,
      },
    });
    await deps.events.publish('UserVerified', { userId, channel }, tx);
    return verified;
  });
  return toPublicUser(user);
}

export async function getMe(deps: AuthDeps, userId: string): Promise<PublicUser> {
  const user = await deps.db.user.findUnique({ where: { id: userId } });
  if (!user || user.status === 'deleted') throw notFound('User');
  return toPublicUser(user);
}

// The answer never reveals whether the e-mail has an account.
export async function forgotPassword(deps: AuthDeps, email: string): Promise<void> {
  const user = await deps.db.user.findUnique({ where: { email: normalizeEmail(email) } });
  if (!user || user.status === 'deleted' || user.status === 'suspended') return;

  // a new link replaces the previous ones
  await deps.db.passwordReset.updateMany({
    where: { userId: user.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  const token = randomToken(32);
  const minutes = 30;
  await deps.db.passwordReset.create({
    data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + minutes * 60_000) },
  });
  const link = `${deps.env.APP_URL}/reset-password?token=${encodeURIComponent(token)}`;
  await deps.email.send(passwordResetEmail(deps.env.APP_NAME, user.email!, user.name, link, minutes));
}

export async function resetPassword(deps: AuthDeps, token: string, newPassword: string): Promise<void> {
  assertPasswordPolicy(newPassword, deps.env.PASSWORD_MIN_LENGTH);
  const reset = await deps.db.passwordReset.findUnique({ where: { tokenHash: sha256(token) } });
  if (!reset || reset.usedAt || reset.expiresAt < new Date()) {
    throw badRequest('This reset link is invalid or has expired', 'INVALID_RESET_TOKEN');
  }
  const passwordHash = await bcrypt.hash(newPassword, deps.env.BCRYPT_ROUNDS);
  await deps.db.$transaction([
    deps.db.passwordReset.update({ where: { id: reset.id }, data: { usedAt: new Date() } }),
    deps.db.user.update({
      where: { id: reset.userId },
      data: { passwordHash, failedLoginCount: 0, failedLoginStarted: null, lockedUntil: null },
    }),
  ]);
  // whoever had the old password is signed out everywhere
  await revokeAllSessions(deps, reset.userId);
}

// a phone OTP can also reset the password (accounts registered by phone)
export async function resetPasswordWithPhone(
  deps: AuthDeps,
  phone: string,
  code: string,
  newPassword: string,
): Promise<void> {
  assertPasswordPolicy(newPassword, deps.env.PASSWORD_MIN_LENGTH);
  const { userId } = await consumeOtp(deps, normalizePhone(phone), 'reset_password', code);
  if (!userId) throw badRequest('The code is invalid or has expired', 'INVALID_OTP');
  await deps.db.user.update({
    where: { id: userId },
    data: {
      passwordHash: await bcrypt.hash(newPassword, deps.env.BCRYPT_ROUNDS),
      lockedUntil: null,
      failedLoginCount: 0,
    },
  });
  await revokeAllSessions(deps, userId);
}

export async function sendPhoneResetCode(deps: AuthDeps, phone: string): Promise<void> {
  const normalized = normalizePhone(phone);
  const user = await deps.db.user.findUnique({ where: { phone: normalized } });
  if (!user || user.status === 'deleted' || user.status === 'suspended') return;
  await issueOtp(deps, {
    userId: user.id,
    destination: normalized,
    channel: 'sms',
    purpose: 'reset_password',
  });
}

export async function changePassword(
  deps: AuthDeps,
  userId: string,
  current: string | undefined,
  next: string,
) {
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.passwordHash && !(current && (await bcrypt.compare(current, user.passwordHash)))) {
    throw validationError([{ field: 'currentPassword', message: 'is incorrect' }]);
  }
  assertPasswordPolicy(next, deps.env.PASSWORD_MIN_LENGTH);
  if (user.passwordHash && (await bcrypt.compare(next, user.passwordHash))) {
    throw validationError([{ field: 'newPassword', message: 'must be different from the current password' }]);
  }
  await deps.db.user.update({
    where: { id: userId },
    data: { passwordHash: await bcrypt.hash(next, deps.env.BCRYPT_ROUNDS) },
  });
}

// --- MFA (TOTP: Google Authenticator, Authy, 1Password...) ---

export async function setupMfa(
  deps: AuthDeps,
  userId: string,
): Promise<{ secret: string; otpauthUrl: string }> {
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: userId } });
  if (user.mfaEnabled) throw conflict('Two-factor authentication is already enabled', 'MFA_ALREADY_ENABLED');
  const secret = authenticator.generateSecret();
  await deps.db.user.update({ where: { id: userId }, data: { mfaSecret: deps.secrets.encrypt(secret) } });
  const label = user.email ?? user.phone ?? user.id;
  return { secret, otpauthUrl: authenticator.keyuri(label, deps.env.APP_NAME, secret) };
}

export async function enableMfa(deps: AuthDeps, userId: string, code: string): Promise<void> {
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: userId } });
  if (!user.mfaSecret) throw badRequest('Start the two-factor setup first', 'MFA_NOT_SET_UP');
  if (!authenticator.check(code, deps.secrets.decrypt(user.mfaSecret))) {
    throw validationError([{ field: 'code', message: 'is incorrect' }]);
  }
  await deps.db.user.update({ where: { id: userId }, data: { mfaEnabled: true } });
}

export async function disableMfa(deps: AuthDeps, userId: string, code: string): Promise<void> {
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: userId } });
  if (!user.mfaEnabled || !user.mfaSecret)
    throw badRequest('Two-factor authentication is not enabled', 'MFA_NOT_ENABLED');
  if (!authenticator.check(code, deps.secrets.decrypt(user.mfaSecret))) {
    throw validationError([{ field: 'code', message: 'is incorrect' }]);
  }
  await deps.db.user.update({ where: { id: userId }, data: { mfaEnabled: false, mfaSecret: null } });
}

// --- GDPR: erasure on request ---

// Personal data is removed; the row stays (anonymized) so other records keep a valid reference.
export async function eraseAccount(deps: AuthDeps, userId: string): Promise<void> {
  const user = await deps.db.user.findUnique({ where: { id: userId } });
  if (!user || user.status === 'deleted') throw notFound('User');
  await deps.db.$transaction(async (tx) => {
    await tx.otp.deleteMany({ where: { userId } });
    await tx.passwordReset.deleteMany({ where: { userId } });
    await tx.refreshToken.deleteMany({ where: { userId } });
    await tx.loginAudit.updateMany({
      where: { userId },
      data: { identifier: 'deleted', ip: null, userAgent: null },
    });
    await tx.user.update({
      where: { id: userId },
      data: {
        name: 'Deleted user',
        email: null,
        phone: null,
        googleId: null,
        passwordHash: null,
        mfaSecret: null,
        mfaEnabled: false,
        status: 'deleted',
        deletedAt: new Date(),
      },
    });
    // profile-service and booking-service erase or cancel what they hold about the user
    await deps.events.publish('UserDeleted', { userId }, tx);
  });
  forgetCachedStatus(userId);
}

export async function deleteOwnAccount(
  deps: AuthDeps,
  userId: string,
  password: string | undefined,
): Promise<void> {
  const user: User | null = await deps.db.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User');
  if (user.passwordHash && !(password && (await bcrypt.compare(password, user.passwordHash)))) {
    throw unauthorized('Password is incorrect', 'INVALID_CREDENTIALS');
  }
  await eraseAccount(deps, userId);
}
