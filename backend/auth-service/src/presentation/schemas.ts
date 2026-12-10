import { ROLES, pageQuery } from '@mirona/shared';
import { z } from 'zod';
import { SELF_SERVICE_ROLES } from '../domain/identity';

const email = z.string().trim().email().max(255);
const phone = z.string().trim().min(6).max(25);
const password = z.string().min(1).max(200);
const code = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'must be 6 digits');
const name = z.string().trim().min(2).max(100);
// email or phone
const identifier = z.string().trim().min(3).max(255);

export const registerBody = z
  .object({
    name,
    email: email.optional(),
    phone: phone.optional(),
    password: password.optional(),
    role: z.enum(SELF_SERVICE_ROLES).default('client'),
  })
  .strict();

export const loginBody = z.object({ identifier, password });
export const mfaLoginBody = z.object({ mfaToken: z.string().min(10), code });
export const otpSendBody = z.object({
  purpose: z.enum(['login', 'verify_email', 'verify_phone', 'reset_password']),
  identifier,
});
export const otpVerifyBody = z.object({
  purpose: z.enum(['login', 'verify_email', 'verify_phone']),
  identifier,
  code,
});
export const googleBody = z.object({
  idToken: z.string().min(20),
  role: z.enum(SELF_SERVICE_ROLES).optional(),
});
export const refreshBody = z.object({ refreshToken: z.string().min(20) });
export const logoutBody = z.object({ refreshToken: z.string().min(20).optional() });
export const forgotBody = z.object({ email });
export const resetBody = z.union([
  z.object({ token: z.string().min(20), newPassword: password }),
  z.object({ phone, code, newPassword: password }),
]);
export const changePasswordBody = z.object({ currentPassword: password.optional(), newPassword: password });
export const mfaCodeBody = z.object({ code });
export const deleteAccountBody = z.object({ password: password.optional() });
export const introspectBody = z.object({ token: z.string().min(10) });

export const userIdParam = z.object({ id: z.string().uuid() });
export const listUsersQuery = pageQuery.extend({
  status: z.enum(['pending_verification', 'active', 'suspended', 'deleted']).optional(),
  role: z.enum(ROLES).optional(),
  q: z.string().trim().min(1).max(100).optional(),
});
export const userStatusBody = z.object({
  status: z.enum(['active', 'suspended']),
  reason: z.string().trim().max(500).nullable().default(null),
});
export const createUserBody = z.object({
  name,
  email,
  phone: phone.optional(),
  password,
  roles: z.array(z.enum(ROLES)).min(1),
});
export const internalUsersQuery = z.object({
  ids: z
    .string()
    .transform((value) => value.split(',').filter(Boolean))
    .pipe(z.array(z.string().uuid()).min(1).max(100)),
});
