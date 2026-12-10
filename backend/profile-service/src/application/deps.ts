import type { EventPublisher, Logger, ServiceClient } from '@mirona/shared';
import type { ProfileEnv } from '../config/env';
import type { PrismaClient } from '../db';
import type { Geocoder } from '../infrastructure/geocoder';
import type { MediaStorage } from '../infrastructure/media';

export interface ProfileDeps {
  db: PrismaClient;
  env: ProfileEnv;
  logger: Logger;
  events: EventPublisher;
  media: MediaStorage;
  geocoder: Geocoder;
  // auth-service, to check a user exists when an admin creates a profile for them
  auth: ServiceClient;
}
