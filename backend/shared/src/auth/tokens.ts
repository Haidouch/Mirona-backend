import type { NextFunction, Request, Response } from 'express';
import { createLocalJWKSet, createRemoteJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';
import { forbidden, unauthorized } from '../errors';
import { describeHandler } from '../http/openapi';

export const ROLES = ['client', 'barber', 'salon', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface AuthUser {
  id: string;
  roles: Role[];
  tokenId: string;
}

// Express's own extension point for request properties
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      // set by `authenticate` / `optionalAuth`
      user?: AuthUser;
    }
  }
}

export interface TokenVerifierOptions {
  // a URL (production: auth-service's /.well-known/jwks.json) or a key set (tests)
  jwks: string | JSONWebKeySet;
  issuer: string;
  audience: string;
}

export type TokenVerifier = (token: string) => Promise<AuthUser>;

// Access tokens are RS256: services verify them with the public keys only, auth-service keeps the private key.
export function createTokenVerifier({ jwks, issuer, audience }: TokenVerifierOptions): TokenVerifier {
  const keySet =
    typeof jwks === 'string'
      ? createRemoteJWKSet(new URL(jwks), { cooldownDuration: 30_000, cacheMaxAge: 10 * 60_000 })
      : createLocalJWKSet(jwks);

  return async (token) => {
    try {
      const { payload } = await jwtVerify(token, keySet, { issuer, audience, algorithms: ['RS256'] });
      const roles = Array.isArray(payload.roles) ? (payload.roles as Role[]) : [];
      if (!payload.sub || !payload.jti) throw new Error('missing claims');
      return { id: payload.sub, roles, tokenId: payload.jti };
    } catch {
      throw unauthorized('Invalid or expired token', 'INVALID_TOKEN');
    }
  };
}

export const bearerToken = (req: Request): string | null => {
  const [scheme, token] = (req.header('authorization') ?? '').split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
};

export interface AuthMiddleware {
  authenticate: (req: Request, res: Response, next: NextFunction) => Promise<void>;
  optionalAuth: (req: Request, res: Response, next: NextFunction) => Promise<void>;
}

export function createAuthMiddleware(verify: TokenVerifier): AuthMiddleware {
  const authenticate = async (req: Request, _res: Response, next: NextFunction) => {
    const token = bearerToken(req);
    if (!token) throw unauthorized();
    req.user = await verify(token);
    next();
  };
  const optionalAuth = async (req: Request, res: Response, next: NextFunction) => {
    if (!req.header('authorization')) return next();
    return authenticate(req, res, next);
  };
  return {
    authenticate: describeHandler(authenticate, { auth: 'required' }),
    optionalAuth: describeHandler(optionalAuth, { auth: 'optional' }),
  };
}

export const hasRole = (user: AuthUser | undefined, ...roles: Role[]) =>
  Boolean(user && user.roles.some((role) => roles.includes(role)));

export const requireRoles = (...roles: Role[]) =>
  describeHandler(
    (req: Request, _res: Response, next: NextFunction): void => {
      if (!req.user) throw unauthorized();
      if (!hasRole(req.user, ...roles)) throw forbidden();
      next();
    },
    { roles },
  );

// for controllers behind `authenticate`
export const currentUser = (req: Request): AuthUser => {
  if (!req.user) throw unauthorized();
  return req.user;
};
