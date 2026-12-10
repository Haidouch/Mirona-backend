import type { Role, User, UserStatus } from '../db';
import { badRequest, validationError } from '@mirona/shared';

// Roles anyone can pick at sign-up. Admins are only created by another admin (or the seed).
export const SELF_SERVICE_ROLES = ['client', 'barber', 'salon'] as const satisfies readonly Role[];

export const LOCKOUT = {
  maxFailures: 5,
  windowMinutes: 15,
  lockMinutes: 15,
} as const;

export const OTP_LIMITS = {
  maxAttempts: 5,
  // per destination and purpose
  maxSendsPerHour: 5,
  minSecondsBetweenSends: 60,
} as const;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

// E.164: "+212 6 12-34-56-78" -> "+212612345678". Local Moroccan numbers (06…, 07…) get +212.
export function normalizePhone(phone: string): string {
  const digits = phone.replace(/[\s().-]/g, '');
  const normalized = /^0[5-7]\d{8}$/.test(digits) ? `+212${digits.slice(1)}` : digits;
  if (!/^\+[1-9]\d{7,14}$/.test(normalized)) {
    throw validationError([
      { field: 'phone', message: 'must be an international number, e.g. +212612345678' },
    ]);
  }
  return normalized;
}

export function assertPasswordPolicy(password: string, minLength: number): void {
  const problems: string[] = [];
  if (password.length < minLength) problems.push(`at least ${minLength} characters`);
  if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) problems.push('letters and digits');
  if (password.length > 72) problems.push('at most 72 characters');
  if (problems.length > 0) {
    throw validationError([{ field: 'password', message: `must contain ${problems.join(', ')}` }]);
  }
}

export function assertCanSignIn(user: Pick<User, 'status'>): void {
  if (user.status === 'suspended') throw badRequest('This account is suspended', 'ACCOUNT_SUSPENDED');
  if (user.status === 'deleted') throw badRequest('This account no longer exists', 'ACCOUNT_DELETED');
}

export interface PublicUser {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  roles: Role[];
  status: UserStatus;
  emailVerified: boolean;
  phoneVerified: boolean;
  mfaEnabled: boolean;
  createdAt: Date;
}

// the only shape that leaves the service: no hashes, secrets or lockout counters
export const toPublicUser = (user: User): PublicUser => ({
  id: user.id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  roles: user.roles,
  status: user.status,
  emailVerified: Boolean(user.emailVerifiedAt),
  phoneVerified: Boolean(user.phoneVerifiedAt),
  mfaEnabled: user.mfaEnabled,
  createdAt: user.createdAt,
});
