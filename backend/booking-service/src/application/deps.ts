import type { EmailSender, EventPublisher, Logger, SmsSender } from '@mirona/shared';
import type { BookingEnv } from '../config/env';
import type { PrismaClient } from '../db';
import type { Catalog, Directory, Payments, Scheduler } from './ports';

export interface BookingDeps {
  db: PrismaClient;
  env: BookingEnv;
  logger: Logger;
  events: EventPublisher;
  catalog: Catalog;
  scheduler: Scheduler;
  payments: Payments;
  directory: Directory;
  email: EmailSender;
  sms: SmsSender;
  clock: () => Date;
}
