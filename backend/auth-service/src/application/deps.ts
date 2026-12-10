import type { PrismaClient } from '../db';
import type { EmailSender, EventPublisher, Logger, SmsSender } from '@mirona/shared';
import type { AuthEnv } from '../config/env';
import type { TokenBlacklist } from '../infrastructure/blacklist';
import type { SecretBox } from '../infrastructure/crypto';
import type { GoogleVerifier } from '../infrastructure/google';
import type { TokenSigner } from '../infrastructure/signer';

// Everything the use cases need, injected so tests can swap the outside world (mail, SMS, Google, events).
export interface AuthDeps {
  db: PrismaClient;
  env: AuthEnv;
  signer: TokenSigner;
  blacklist: TokenBlacklist;
  google: GoogleVerifier;
  email: EmailSender;
  sms: SmsSender;
  events: EventPublisher;
  secrets: SecretBox;
  logger: Logger;
}

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
}
