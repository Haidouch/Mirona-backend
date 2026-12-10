import { randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from 'jose';
import type { Role } from './auth/tokens';

// Test-only: a throwaway RS256 key pair and a signer, so services can be tested without auth-service.
export async function createTestTokens(issuer = 'mirona-auth', audience = 'mirona') {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
  const jwks: JSONWebKeySet = { keys: [jwk] };

  const sign = (userId: string, roles: Role[], expiresIn = '15m') =>
    new SignJWT({ roles })
      .setProtectedHeader({ alg: 'RS256', kid: 'test' })
      .setSubject(userId)
      .setJti(randomUUID())
      .setIssuer(issuer)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(expiresIn)
      .sign(privateKey);

  return { jwks, sign, issuer, audience };
}
