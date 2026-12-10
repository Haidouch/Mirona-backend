import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from 'node:crypto';

// one-way hash for refresh tokens, reset tokens and OTP codes: they're random and short-lived, so no salt is needed
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export const randomToken = (bytes = 48) => randomBytes(bytes).toString('base64url');

export const randomDigits = (length = 6) =>
  Array.from({ length }, () => randomInt(0, 10).toString()).join('');

// AES-256-GCM for secrets that must be read back (TOTP secrets): iv.tag.ciphertext, base64url
export class SecretBox {
  private readonly key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== 32) throw new Error('The encryption key must be 32 bytes');
    this.key = key;
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64url')).join('.');
  }

  decrypt(sealed: string): string {
    const [iv, tag, encrypted] = sealed.split('.').map((part) => Buffer.from(part, 'base64url'));
    if (!iv || !tag || !encrypted) throw new Error('Malformed secret');
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }
}
