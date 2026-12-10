import { randomUUID } from 'node:crypto';
import type { Role, User } from '../db';
import bcrypt from 'bcrypt';
import { authenticator } from 'otplib';
import { AppError, unauthorized } from '@mirona/shared';
import type { SELF_SERVICE_ROLES } from '../domain/identity';
import { assertCanSignIn, LOCKOUT, normalizeEmail, normalizePhone } from '../domain/identity';
import { randomToken, sha256 } from '../infrastructure/crypto';
import type { AuthDeps, RequestMeta } from './deps';
import { consumeOtp, issueOtp } from './otp';

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

export type LoginResult = TokenPair | { mfaRequired: true; mfaToken: string };

let dummyHash: string | null = null;
// compare against something even for unknown accounts, so timing doesn't reveal which ones exist
const hashForUnknownUser = async (rounds: number) =>
  (dummyHash ??= await bcrypt.hash('not-a-password', rounds));

const isEmail = (identifier: string) => identifier.includes('@');

export async function findByIdentifier(deps: AuthDeps, identifier: string): Promise<User | null> {
  return isEmail(identifier)
    ? deps.db.user.findUnique({ where: { email: normalizeEmail(identifier) } })
    : deps.db.user.findUnique({ where: { phone: normalizePhone(identifier) } });
}

async function audit(
  deps: AuthDeps,
  entry: { userId: string | null; identifier: string; method: string; success: boolean; reason?: string },
  meta: RequestMeta,
) {
  await deps.db.loginAudit.create({ data: { ...entry, ip: meta.ip, userAgent: meta.userAgent } });
}

export async function issueTokens(
  deps: AuthDeps,
  user: User,
  meta: RequestMeta,
  familyId: string = randomUUID(),
) {
  const { token } = await deps.signer.signAccess(user.id, user.roles);
  const refreshToken = randomToken();
  await deps.db.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: sha256(refreshToken),
      familyId,
      expiresAt: new Date(Date.now() + deps.env.REFRESH_TOKEN_TTL_DAYS * 86_400_000),
      ip: meta.ip,
      userAgent: meta.userAgent,
    },
  });
  return {
    accessToken: token,
    refreshToken,
    tokenType: 'Bearer' as const,
    expiresIn: deps.env.ACCESS_TOKEN_TTL_SECONDS,
  };
}

async function registerFailure(deps: AuthDeps, user: User): Promise<void> {
  const windowStart = new Date(Date.now() - LOCKOUT.windowMinutes * 60_000);
  const freshWindow = !user.failedLoginStarted || user.failedLoginStarted < windowStart;
  const failures = freshWindow ? 1 : user.failedLoginCount + 1;
  const locked = failures >= LOCKOUT.maxFailures;
  await deps.db.user.update({
    where: { id: user.id },
    data: {
      failedLoginCount: locked ? 0 : failures,
      failedLoginStarted: locked ? null : freshWindow ? new Date() : user.failedLoginStarted,
      lockedUntil: locked ? new Date(Date.now() + LOCKOUT.lockMinutes * 60_000) : user.lockedUntil,
    },
  });
}

function assertNotLocked(user: User): void {
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    const seconds = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 1000);
    throw new AppError(
      429,
      'ACCOUNT_LOCKED',
      `Too many failed attempts, try again in ${Math.ceil(seconds / 60)} min`,
    );
  }
}

// email or phone + password. 5 failures in 15 minutes lock the account for 15 minutes.
export async function loginWithPassword(
  deps: AuthDeps,
  input: { identifier: string; password: string },
  meta: RequestMeta,
): Promise<LoginResult> {
  const user = await findByIdentifier(deps, input.identifier);
  const invalid = unauthorized('Invalid credentials', 'INVALID_CREDENTIALS');

  if (!user || !user.passwordHash) {
    await bcrypt.compare(input.password, await hashForUnknownUser(deps.env.BCRYPT_ROUNDS));
    await audit(
      deps,
      {
        userId: user?.id ?? null,
        identifier: input.identifier,
        method: 'password',
        success: false,
        reason: 'unknown',
      },
      meta,
    );
    throw invalid;
  }
  assertNotLocked(user);
  if (!(await bcrypt.compare(input.password, user.passwordHash))) {
    await registerFailure(deps, user);
    await audit(
      deps,
      {
        userId: user.id,
        identifier: input.identifier,
        method: 'password',
        success: false,
        reason: 'password',
      },
      meta,
    );
    throw invalid;
  }
  assertCanSignIn(user);
  await deps.db.user.update({
    where: { id: user.id },
    data: { failedLoginCount: 0, failedLoginStarted: null, lockedUntil: null },
  });

  if (user.mfaEnabled) {
    await audit(
      deps,
      {
        userId: user.id,
        identifier: input.identifier,
        method: 'password',
        success: true,
        reason: 'mfa_pending',
      },
      meta,
    );
    return { mfaRequired: true, mfaToken: await deps.signer.signMfaChallenge(user.id) };
  }
  await audit(
    deps,
    { userId: user.id, identifier: input.identifier, method: 'password', success: true },
    meta,
  );
  return issueTokens(deps, user, meta);
}

export async function completeMfaLogin(
  deps: AuthDeps,
  input: { mfaToken: string; code: string },
  meta: RequestMeta,
): Promise<TokenPair> {
  const userId = await deps.signer.verifyMfaChallenge(input.mfaToken);
  const user = await deps.db.user.findUnique({ where: { id: userId } });
  if (!user?.mfaEnabled || !user.mfaSecret)
    throw unauthorized('Invalid sign-in step', 'MFA_CHALLENGE_EXPIRED');
  assertNotLocked(user);
  assertCanSignIn(user);
  if (!authenticator.check(input.code, deps.secrets.decrypt(user.mfaSecret))) {
    await registerFailure(deps, user);
    await audit(deps, { userId, identifier: userId, method: 'mfa', success: false, reason: 'code' }, meta);
    throw unauthorized('Invalid authentication code', 'INVALID_MFA_CODE');
  }
  await audit(deps, { userId, identifier: userId, method: 'mfa', success: true }, meta);
  return issueTokens(deps, user, meta);
}

// passwordless: a code sent by SMS (phone) or e-mail
export async function sendLoginCode(deps: AuthDeps, identifier: string): Promise<void> {
  const user = await findByIdentifier(deps, identifier);
  // no account: answer the same way, but send nothing
  if (!user || user.status === 'deleted' || user.status === 'suspended') return;
  const viaPhone = !isEmail(identifier);
  await issueOtp(deps, {
    userId: user.id,
    destination: viaPhone ? user.phone! : user.email!,
    channel: viaPhone ? 'sms' : 'email',
    purpose: 'login',
  });
}

export async function loginWithCode(
  deps: AuthDeps,
  input: { identifier: string; code: string },
  meta: RequestMeta,
): Promise<TokenPair> {
  const destination = isEmail(input.identifier)
    ? normalizeEmail(input.identifier)
    : normalizePhone(input.identifier);
  const { userId } = await consumeOtp(deps, destination, 'login', input.code);
  const user = userId ? await deps.db.user.findUnique({ where: { id: userId } }) : null;
  if (!user) throw unauthorized('Invalid credentials', 'INVALID_CREDENTIALS');
  assertCanSignIn(user);
  // receiving the code proves the phone or address belongs to the user
  const verified = isEmail(input.identifier)
    ? { emailVerifiedAt: user.emailVerifiedAt ?? new Date() }
    : { phoneVerifiedAt: user.phoneVerifiedAt ?? new Date() };
  const activated = await deps.db.user.update({
    where: { id: user.id },
    data: { ...verified, status: user.status === 'pending_verification' ? 'active' : user.status },
  });
  await audit(deps, { userId: user.id, identifier: destination, method: 'otp', success: true }, meta);
  return issueTokens(deps, activated, meta);
}

// Google Sign-In: links to an existing account with the same verified e-mail, or creates one.
export async function loginWithGoogle(
  deps: AuthDeps,
  input: { idToken: string; role?: (typeof SELF_SERVICE_ROLES)[number] },
  meta: RequestMeta,
): Promise<TokenPair> {
  const identity = await deps.google.verify(input.idToken);
  let user = await deps.db.user.findUnique({ where: { googleId: identity.googleId } });

  if (!user && identity.email && identity.emailVerified) {
    const byEmail = await deps.db.user.findUnique({ where: { email: normalizeEmail(identity.email) } });
    if (byEmail) {
      user = await deps.db.user.update({
        where: { id: byEmail.id },
        data: {
          googleId: identity.googleId,
          emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date(),
          status: byEmail.status === 'pending_verification' ? 'active' : byEmail.status,
        },
      });
    }
  }
  if (!user) {
    user = await deps.db.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          name: identity.name,
          email: identity.email && identity.emailVerified ? normalizeEmail(identity.email) : null,
          googleId: identity.googleId,
          roles: [input.role ?? 'client'],
          status: 'active',
          emailVerifiedAt: identity.emailVerified ? new Date() : null,
        },
      });
      await deps.events.publish(
        'UserCreated',
        {
          userId: created.id,
          roles: created.roles,
          name: created.name,
          email: created.email,
          phone: created.phone,
        },
        tx,
      );
      return created;
    });
  }
  assertCanSignIn(user);
  await audit(
    deps,
    { userId: user.id, identifier: identity.email ?? identity.googleId, method: 'google', success: true },
    meta,
  );
  return issueTokens(deps, user, meta);
}

// Rotation: the presented token is revoked and replaced. Presenting an already-rotated token
// means it leaked, so the whole family is revoked and the user has to sign in again.
export async function refresh(deps: AuthDeps, refreshToken: string, meta: RequestMeta): Promise<TokenPair> {
  const stored = await deps.db.refreshToken.findUnique({
    where: { tokenHash: sha256(refreshToken) },
    include: { user: true },
  });
  const invalid = unauthorized('Invalid or expired refresh token', 'INVALID_REFRESH_TOKEN');
  if (!stored) throw invalid;
  if (stored.revokedAt) {
    await deps.db.refreshToken.updateMany({
      where: { familyId: stored.familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    deps.logger.warn({ userId: stored.userId, familyId: stored.familyId }, 'refresh token reuse detected');
    throw invalid;
  }
  if (stored.expiresAt < new Date()) throw invalid;
  assertCanSignIn(stored.user);

  const tokens = await issueTokens(deps, stored.user, meta, stored.familyId);
  const replacement = await deps.db.refreshToken.findUniqueOrThrow({
    where: { tokenHash: sha256(tokens.refreshToken) },
  });
  // conditional: two concurrent refreshes with the same token can't both rotate it
  const rotated = await deps.db.refreshToken.updateMany({
    where: { id: stored.id, revokedAt: null },
    data: { revokedAt: new Date(), replacedBy: replacement.id },
  });
  if (rotated.count === 0) {
    await deps.db.refreshToken.delete({ where: { id: replacement.id } });
    throw invalid;
  }
  return tokens;
}

export async function logout(
  deps: AuthDeps,
  refreshToken: string | undefined,
  accessTokenId?: { id: string; expiresAt: Date },
) {
  if (refreshToken) {
    await deps.db.refreshToken.updateMany({
      where: { tokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  if (accessTokenId) await deps.blacklist.add(accessTokenId.id, accessTokenId.expiresAt);
}

export async function revokeAllSessions(deps: AuthDeps, userId: string): Promise<void> {
  await deps.db.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export type Introspection =
  { active: false } | { active: true; userId: string; roles: Role[]; tokenId: string; expiresAt: Date };

const statusCache = new Map<string, { status: User['status']; at: number }>();

// Used by the gateway on every request: signature, expiry, revocation and account status.
export async function introspect(deps: AuthDeps, token: string): Promise<Introspection> {
  let claims;
  try {
    claims = await deps.signer.verifyAccess(token);
  } catch {
    return { active: false };
  }
  if (await deps.blacklist.has(claims.tokenId)) return { active: false };

  // account status cached for 30 s: a suspension takes effect within that window
  const cached = statusCache.get(claims.userId);
  let status = cached && Date.now() - cached.at < 30_000 ? cached.status : undefined;
  if (!status) {
    const user = await deps.db.user.findUnique({ where: { id: claims.userId }, select: { status: true } });
    status = user?.status ?? 'deleted';
    statusCache.set(claims.userId, { status, at: Date.now() });
  }
  if (status === 'suspended' || status === 'deleted') return { active: false };
  return {
    active: true,
    userId: claims.userId,
    roles: claims.roles,
    tokenId: claims.tokenId,
    expiresAt: claims.expiresAt,
  };
}

export const forgetCachedStatus = (userId: string) => statusCache.delete(userId);
