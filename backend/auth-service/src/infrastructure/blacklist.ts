import Redis from 'ioredis';

// Access tokens revoked before they expire (logout, suspension). Entries expire with the token.
export interface TokenBlacklist {
  add(tokenId: string, expiresAt: Date): Promise<void>;
  has(tokenId: string): Promise<boolean>;
  close(): Promise<void>;
}

export class RedisTokenBlacklist implements TokenBlacklist {
  private readonly redis: Redis;

  constructor(url: string) {
    this.redis = new Redis(url, { lazyConnect: false, maxRetriesPerRequest: 2 });
  }

  async add(tokenId: string, expiresAt: Date): Promise<void> {
    const ttl = Math.ceil((expiresAt.getTime() - Date.now()) / 1000);
    if (ttl > 0) await this.redis.set(`revoked:${tokenId}`, '1', 'EX', ttl);
  }

  async has(tokenId: string): Promise<boolean> {
    return (await this.redis.exists(`revoked:${tokenId}`)) === 1;
  }

  async close(): Promise<void> {
    await this.redis.quit();
  }
}

// development and tests only: a single process, forgotten on restart
export class MemoryTokenBlacklist implements TokenBlacklist {
  private readonly entries = new Map<string, number>();

  async add(tokenId: string, expiresAt: Date): Promise<void> {
    this.entries.set(tokenId, expiresAt.getTime());
  }

  async has(tokenId: string): Promise<boolean> {
    const expiresAt = this.entries.get(tokenId);
    if (expiresAt === undefined) return false;
    if (expiresAt < Date.now()) {
      this.entries.delete(tokenId);
      return false;
    }
    return true;
  }

  async close(): Promise<void> {}
}
