import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  type KeyObject,
} from 'node:crypto';
import type { Role } from '../db';
import { exportJWK, jwtVerify, SignJWT, type JSONWebKeySet } from 'jose';
import { unauthorized } from '@mirona/shared';

export interface SignerOptions {
  privateKeyPem?: string;
  keyId: string;
  issuer: string;
  audience: string;
  accessTtlSeconds: number;
}

export interface AccessClaims {
  userId: string;
  roles: Role[];
  tokenId: string;
  expiresAt: Date;
}

const MFA_AUDIENCE = 'mirona-mfa';

// Signs RS256 access tokens. Other services verify them with the public key from /.well-known/jwks.json.
export class TokenSigner {
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;

  constructor(private readonly options: SignerOptions) {
    if (options.privateKeyPem) {
      this.privateKey = createPrivateKey(options.privateKeyPem.replace(/\\n/g, '\n'));
    } else {
      // development and tests: tokens stop working when the service restarts
      this.privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
    }
    this.publicKey = createPublicKey(this.privateKey);
  }

  async jwks(): Promise<JSONWebKeySet> {
    const jwk = await exportJWK(this.publicKey);
    return { keys: [{ ...jwk, kid: this.options.keyId, alg: 'RS256', use: 'sig' }] };
  }

  async signAccess(userId: string, roles: Role[]): Promise<{ token: string; claims: AccessClaims }> {
    const tokenId = randomUUID();
    const expiresAt = new Date(Date.now() + this.options.accessTtlSeconds * 1000);
    const token = await new SignJWT({ roles })
      .setProtectedHeader({ alg: 'RS256', kid: this.options.keyId })
      .setSubject(userId)
      .setJti(tokenId)
      .setIssuer(this.options.issuer)
      .setAudience(this.options.audience)
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(this.privateKey);
    return { token, claims: { userId, roles, tokenId, expiresAt } };
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, {
        issuer: this.options.issuer,
        audience: this.options.audience,
        algorithms: ['RS256'],
      });
      return {
        userId: String(payload.sub),
        roles: (payload.roles as Role[]) ?? [],
        tokenId: String(payload.jti),
        expiresAt: new Date(Number(payload.exp) * 1000),
      };
    } catch {
      throw unauthorized('Invalid or expired token', 'INVALID_TOKEN');
    }
  }

  // a 5-minute ticket between "password OK" and "TOTP code OK"
  signMfaChallenge(userId: string): Promise<string> {
    return new SignJWT({})
      .setProtectedHeader({ alg: 'RS256', kid: this.options.keyId })
      .setSubject(userId)
      .setIssuer(this.options.issuer)
      .setAudience(MFA_AUDIENCE)
      .setExpirationTime('5m')
      .sign(this.privateKey);
  }

  async verifyMfaChallenge(token: string): Promise<string> {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, {
        issuer: this.options.issuer,
        audience: MFA_AUDIENCE,
        algorithms: ['RS256'],
      });
      return String(payload.sub);
    } catch {
      throw unauthorized('The sign-in step expired, please start again', 'MFA_CHALLENGE_EXPIRED');
    }
  }
}
