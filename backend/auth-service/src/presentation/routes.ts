import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import {
  bearerToken,
  created,
  currentUser,
  input,
  noContent,
  ok,
  page,
  requireInternalToken,
  requireRoles,
  unauthorized,
  validate,
  type Role,
} from '@mirona/shared';
import * as accounts from '../application/accounts';
import * as admin from '../application/admin';
import type { AuthDeps, RequestMeta } from '../application/deps';
import * as sessions from '../application/sessions';
import * as s from './schemas';

const meta = (req: Request): RequestMeta => ({
  ip: req.ip ?? null,
  userAgent: req.header('user-agent') ?? null,
});

const limiter = (windowMinutes: number, limit: number) =>
  rateLimit({
    windowMs: windowMinutes * 60_000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) =>
      res
        .status(429)
        .json({ error: { code: 'RATE_LIMITED', message: 'Too many requests, please try again later' } }),
  });

export function createRoutes(deps: AuthDeps): Router {
  const router = Router();
  const limits = {
    login: limiter(15, 30),
    register: limiter(60, 20),
    codes: limiter(60, 20),
  };

  // verifies the token here (auth-service owns the keys) and checks revocation and account status
  const authenticate = async (req: Request, res: Response, next: NextFunction) => {
    const token = bearerToken(req);
    if (!token) throw unauthorized();
    const result = await sessions.introspect(deps, token);
    if (!result.active) throw unauthorized('Invalid or expired token', 'INVALID_TOKEN');
    req.user = { id: result.userId, roles: result.roles as Role[], tokenId: result.tokenId };
    // kept for logout-all, which revokes the token in hand until it would have expired
    res.locals.tokenExpiresAt = result.expiresAt;
    next();
  };

  router.get('/.well-known/jwks.json', async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json(await deps.signer.jwks());
  });

  // --- sign-up and verification ---
  router.post('/auth/register', limits.register, validate({ body: s.registerBody }), async (_req, res) => {
    const user = await accounts.register(deps, input<typeof s.registerBody>(res).body);
    created(res, '/auth/me', user);
  });

  router.post('/auth/otp/send', limits.codes, validate({ body: s.otpSendBody }), async (_req, res) => {
    const { purpose, identifier } = input<typeof s.otpSendBody>(res).body;
    if (purpose === 'login') await sessions.sendLoginCode(deps, identifier);
    else if (purpose === 'verify_email') await accounts.resendVerification(deps, 'email', identifier);
    else if (purpose === 'verify_phone') await accounts.resendVerification(deps, 'phone', identifier);
    else await accounts.sendPhoneResetCode(deps, identifier);
    // same answer whether or not the account exists
    res.status(202).json({ data: { sent: true } });
  });

  router.post('/auth/otp/verify', limits.login, validate({ body: s.otpVerifyBody }), async (req, res) => {
    const { purpose, identifier, code } = input<typeof s.otpVerifyBody>(res).body;
    if (purpose === 'login') {
      ok(res, await sessions.loginWithCode(deps, { identifier, code }, meta(req)));
      return;
    }
    ok(
      res,
      await accounts.verifyContact(deps, purpose === 'verify_email' ? 'email' : 'phone', identifier, code),
    );
  });

  // --- sessions ---
  router.post('/auth/login', limits.login, validate({ body: s.loginBody }), async (req, res) => {
    ok(res, await sessions.loginWithPassword(deps, input<typeof s.loginBody>(res).body, meta(req)));
  });

  router.post('/auth/mfa/verify', limits.login, validate({ body: s.mfaLoginBody }), async (req, res) => {
    ok(res, await sessions.completeMfaLogin(deps, input<typeof s.mfaLoginBody>(res).body, meta(req)));
  });

  router.post('/auth/google', limits.login, validate({ body: s.googleBody }), async (req, res) => {
    ok(res, await sessions.loginWithGoogle(deps, input<typeof s.googleBody>(res).body, meta(req)));
  });

  router.post('/auth/refresh', limits.login, validate({ body: s.refreshBody }), async (req, res) => {
    ok(res, await sessions.refresh(deps, input<typeof s.refreshBody>(res).body.refreshToken, meta(req)));
  });

  router.post('/auth/logout', validate({ body: s.logoutBody }), async (req, res) => {
    const token = bearerToken(req);
    let access: { id: string; expiresAt: Date } | undefined;
    if (token) {
      const claims = await deps.signer.verifyAccess(token).catch(() => null);
      if (claims) access = { id: claims.tokenId, expiresAt: claims.expiresAt };
    }
    await sessions.logout(deps, input<typeof s.logoutBody>(res).body.refreshToken, access);
    noContent(res);
  });

  router.post('/auth/logout-all', authenticate, async (req, res) => {
    const user = currentUser(req);
    await sessions.revokeAllSessions(deps, user.id);
    await deps.blacklist.add(user.tokenId, res.locals.tokenExpiresAt as Date);
    noContent(res);
  });

  // --- passwords ---
  router.post('/auth/password/forgot', limits.codes, validate({ body: s.forgotBody }), async (_req, res) => {
    await accounts.forgotPassword(deps, input<typeof s.forgotBody>(res).body.email);
    res.status(202).json({ data: { sent: true } });
  });

  router.post('/auth/password/reset', limits.codes, validate({ body: s.resetBody }), async (_req, res) => {
    const body = input<typeof s.resetBody>(res).body;
    if ('token' in body) await accounts.resetPassword(deps, body.token, body.newPassword);
    else await accounts.resetPasswordWithPhone(deps, body.phone, body.code, body.newPassword);
    noContent(res);
  });

  router.post(
    '/auth/password/change',
    authenticate,
    validate({ body: s.changePasswordBody }),
    async (req, res) => {
      const { currentPassword, newPassword } = input<typeof s.changePasswordBody>(res).body;
      await accounts.changePassword(deps, currentUser(req).id, currentPassword, newPassword);
      noContent(res);
    },
  );

  // --- the signed-in account ---
  router.get('/auth/me', authenticate, async (req, res) => {
    ok(res, await accounts.getMe(deps, currentUser(req).id));
  });

  router.delete('/auth/me', authenticate, validate({ body: s.deleteAccountBody }), async (req, res) => {
    await accounts.deleteOwnAccount(
      deps,
      currentUser(req).id,
      input<typeof s.deleteAccountBody>(res).body.password,
    );
    noContent(res);
  });

  router.post('/auth/mfa/setup', authenticate, async (req, res) => {
    ok(res, await accounts.setupMfa(deps, currentUser(req).id));
  });
  router.post('/auth/mfa/enable', authenticate, validate({ body: s.mfaCodeBody }), async (req, res) => {
    await accounts.enableMfa(deps, currentUser(req).id, input<typeof s.mfaCodeBody>(res).body.code);
    noContent(res);
  });
  router.post('/auth/mfa/disable', authenticate, validate({ body: s.mfaCodeBody }), async (req, res) => {
    await accounts.disableMfa(deps, currentUser(req).id, input<typeof s.mfaCodeBody>(res).body.code);
    noContent(res);
  });

  // --- token checks ---
  // nginx auth_request: 204 = let the request through, 401 = reject. No token = anonymous, allowed.
  router.get('/auth/introspect', async (req, res) => {
    const token = bearerToken(req);
    if (!token) {
      res.status(204).end();
      return;
    }
    const result = await sessions.introspect(deps, token);
    if (!result.active) {
      res.status(401).end();
      return;
    }
    res.set('X-User-Id', result.userId).set('X-User-Roles', result.roles.join(',')).status(204).end();
  });

  router.post(
    '/internal/introspect',
    requireInternalToken(deps.env.INTERNAL_TOKEN),
    validate({ body: s.introspectBody }),
    async (_req, res) => {
      const result = await sessions.introspect(deps, input<typeof s.introspectBody>(res).body.token);
      ok(res, {
        active: result.active,
        ...(result.active && { sub: result.userId, roles: result.roles, exp: result.expiresAt }),
      });
    },
  );

  // --- other services ---
  router.get(
    '/internal/users',
    requireInternalToken(deps.env.INTERNAL_TOKEN),
    validate({ query: s.internalUsersQuery }),
    async (_req, res) => {
      ok(res, await admin.internalUsers(deps, input<never, typeof s.internalUsersQuery>(res).query.ids));
    },
  );

  // --- administration ---
  const adminOnly = [authenticate, requireRoles('admin')];

  router.get('/auth/users', ...adminOnly, validate({ query: s.listUsersQuery }), async (_req, res) => {
    const query = input<never, typeof s.listUsersQuery>(res).query;
    const { users, total } = await admin.listUsers(deps, query, query);
    page(res, users, query, total);
  });

  router.post('/auth/users', ...adminOnly, validate({ body: s.createUserBody }), async (_req, res) => {
    const user = await admin.createUser(deps, input<typeof s.createUserBody>(res).body);
    created(res, `/auth/users/${user.id}`, user);
  });

  router.get('/auth/users/:id', ...adminOnly, validate({ params: s.userIdParam }), async (_req, res) => {
    ok(res, await admin.getUser(deps, input<never, never, typeof s.userIdParam>(res).params.id));
  });

  router.patch(
    '/auth/users/:id/status',
    ...adminOnly,
    validate({ params: s.userIdParam, body: s.userStatusBody }),
    async (req, res) => {
      const { params, body } = input<typeof s.userStatusBody, never, typeof s.userIdParam>(res);
      ok(res, await admin.setUserStatus(deps, currentUser(req).id, params.id, body.status, body.reason));
    },
  );

  router.get(
    '/auth/users/:id/logins',
    ...adminOnly,
    validate({ params: s.userIdParam, query: s.listUsersQuery.pick({ page: true, size: true }) }),
    async (_req, res) => {
      const { params, query } = input<never, typeof s.listUsersQuery, typeof s.userIdParam>(res);
      const { entries, total } = await admin.loginHistory(deps, params.id, query);
      page(res, entries, query, total);
    },
  );

  // GDPR erasure requested through support
  router.delete('/auth/users/:id', ...adminOnly, validate({ params: s.userIdParam }), async (req, res) => {
    const { id } = input<never, never, typeof s.userIdParam>(res).params;
    if (id === currentUser(req).id) throw unauthorized('Use DELETE /auth/me for your own account');
    await accounts.eraseAccount(deps, id);
    noContent(res);
  });

  return router;
}
