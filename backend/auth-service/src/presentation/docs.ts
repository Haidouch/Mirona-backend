import type { ApiDocsOptions } from '@mirona/shared';

// One summary per route; parameters, bodies, security and roles come from the routes themselves.
export const apiDocs: ApiDocsOptions = {
  title: 'Mirona · auth-service',
  description:
    'Identity and sessions (spec 3): sign-up, sign-in (password, one-time code, Google), MFA, tokens, roles, ' +
    'account deletion. Sign in with `POST /auth/login`, then click **Authorize** and paste the `accessToken`.',
  routes: {
    'POST /auth/register': {
      summary: 'Sign up with an e-mail and password, or a phone only',
      description:
        'Sends a 6-digit verification code by e-mail or SMS. `role`: client (default), barber or salon.',
    },
    'POST /auth/otp/send': 'Send a one-time code (sign-in, verification, password reset)',
    'POST /auth/otp/verify': {
      summary: 'Check a one-time code',
      description: 'With `purpose: login` it returns the tokens.',
    },
    'POST /auth/login': {
      summary: 'Sign in with an identifier (e-mail or phone) and a password',
      description:
        'Returns `{ accessToken, refreshToken, expiresIn }`, or `{ mfaRequired, mfaToken }` when MFA is on.',
    },
    'POST /auth/mfa/verify': 'Complete a sign-in with the MFA code',
    'POST /auth/google': 'Sign in or sign up with a Google ID token',
    'POST /auth/refresh': {
      summary: 'Get a new token pair with a refresh token',
      description: 'The refresh token is rotated; reusing an old one closes the whole session family.',
    },
    'POST /auth/logout': {
      summary: 'Sign out of this session',
      description:
        'Revokes the refresh token, and blacklists the access token sent in `Authorization`, if any.',
    },
    'POST /auth/logout-all': 'Sign out of every session',
    'POST /auth/password/forgot':
      'E-mail a password reset link (same answer whether the account exists or not)',
    'POST /auth/password/reset': 'Choose a new password with the link token, or with a phone and SMS code',
    'POST /auth/password/change': 'Change the password while signed in',
    'GET /auth/me': 'The signed-in user',
    'DELETE /auth/me': 'Delete my account (GDPR erasure)',
    'POST /auth/mfa/setup': 'Start MFA set-up: returns the TOTP secret and its otpauth:// URL',
    'POST /auth/mfa/enable': 'Turn MFA on with a code from the authenticator app',
    'POST /auth/mfa/disable': 'Turn MFA off',
    'GET /auth/introspect': {
      summary: 'Is this access token still good? (used by the gateway)',
      description:
        'Reads `Authorization: Bearer ...`. 204 with `X-User-Id` / `X-User-Roles` when valid, 401 when expired, ' +
        'revoked or the account is suspended; 204 without a token (anonymous).',
    },
    'GET /auth/users': 'List users (filters and pages)',
    'POST /auth/users': 'Create a user with any roles, admins included',
    'GET /auth/users/:id': 'One user',
    'PATCH /auth/users/:id/status': 'Suspend or reactivate a user',
    'GET /auth/users/:id/logins': "A user's sign-in history",
    'DELETE /auth/users/:id': "Erase a user's account",
    'GET /.well-known/jwks.json': {
      summary: 'Public keys that verify access tokens (JWKS)',
      description: 'Through the gateway at `/.well-known/jwks.json` (no `/api` prefix).',
    },
    'POST /internal/introspect': 'Token check for the services',
    'GET /internal/users': 'Names, e-mails and phones of users (`?ids=`)',
  },
};
