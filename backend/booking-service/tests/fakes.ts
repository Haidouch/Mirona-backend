import { randomUUID } from 'node:crypto';
import { AppError, conflict, notFound } from '@mirona/shared';
import type {
  Catalog,
  Contact,
  Directory,
  PaymentInfo,
  Payments,
  ProfileInfo,
  Scheduler,
  ServiceInfo,
  SlotHold,
} from '../src/application/ports';

export class FakeCatalog implements Catalog {
  services = new Map<string, ServiceInfo>();
  profiles = new Map<string, ProfileInfo>();
  async serviceInfo(serviceId: string) {
    const info = this.services.get(serviceId);
    if (!info) throw notFound('Service');
    return info;
  }
  async profile(profileId: string) {
    const profile = this.profiles.get(profileId);
    if (!profile) throw notFound('Profile');
    return profile;
  }
}

interface Hold extends SlotHold {
  barberId: string;
  bookingId: string | null;
}

// in-memory schedule with the same rules as schedule-service: no overlap between active holds
export class FakeScheduler implements Scheduler {
  holds = new Map<string, Hold>();
  constructor(private readonly clock: () => Date) {}

  private active(hold: Hold) {
    return (
      hold.status === 'booked' ||
      (hold.status === 'locked' && (!hold.expiresAt || new Date(hold.expiresAt) > this.clock()))
    );
  }

  async lock(input: {
    barberId: string;
    startsAt: Date;
    durationMins: number;
    bookingId?: string;
    ttlMs?: number;
  }) {
    const startsAt = input.startsAt.getTime();
    const endsAt = startsAt + input.durationMins * 60_000;
    for (const hold of this.holds.values()) {
      const overlaps =
        new Date(hold.startsAt).getTime() < endsAt && startsAt < new Date(hold.endsAt).getTime();
      if (hold.barberId === input.barberId && overlaps && this.active(hold))
        throw conflict('This time is no longer available', 'SLOT_UNAVAILABLE');
    }
    const hold: Hold = {
      lockId: randomUUID(),
      barberId: input.barberId,
      bookingId: input.bookingId ?? null,
      startsAt: new Date(startsAt).toISOString(),
      endsAt: new Date(endsAt).toISOString(),
      status: 'locked',
      expiresAt: new Date(this.clock().getTime() + (input.ttlMs ?? 600_000)).toISOString(),
    };
    this.holds.set(hold.lockId, hold);
    return { ...hold };
  }

  async lockSeries(input: { barberId: string; startsAt: Date[]; durationMins: number }) {
    const created: SlotHold[] = [];
    try {
      for (const startsAt of input.startsAt) created.push(await this.lock({ ...input, startsAt }));
    } catch (error) {
      for (const hold of created) this.holds.delete(hold.lockId);
      throw error;
    }
    return created;
  }

  async book(lockId: string, bookingId: string) {
    const hold = this.holds.get(lockId);
    if (!hold) throw notFound('Slot hold');
    if (hold.status !== 'locked' && hold.status !== 'booked')
      throw new AppError(410, 'LOCK_EXPIRED', 'expired');
    if (hold.status === 'locked' && !this.active(hold)) throw new AppError(410, 'LOCK_EXPIRED', 'expired');
    Object.assign(hold, { status: 'booked', bookingId, expiresAt: null });
    return { ...hold };
  }

  async release(lockId: string) {
    const hold = this.holds.get(lockId);
    if (hold) hold.status = 'released';
  }

  statusOf(lockId: string | null) {
    return lockId ? this.holds.get(lockId)?.status : undefined;
  }
}

export class FakePayments implements Payments {
  intents = new Map<string, PaymentInfo & { key: string; amount: number; refunded: number }>();
  refunds: { paymentId: string; amount: number; key: string }[] = [];

  async createIntent(input: { amount: number; idempotencyKey: string }) {
    const existing = [...this.intents.values()].find((intent) => intent.key === input.idempotencyKey);
    if (existing) return { ...existing, clientSecret: 'secret_test' };
    const intent = {
      id: randomUUID(),
      status: 'pending' as const,
      key: input.idempotencyKey,
      amount: input.amount,
      refunded: 0,
    };
    this.intents.set(intent.id, intent);
    return { ...intent, clientSecret: 'secret_test' };
  }

  // what payment-service does with a RefundRequested command: once per key; returns the total refunded
  refund(paymentId: string, amount: number, key: string): number {
    const intent = this.intents.get(paymentId)!;
    if (!this.refunds.some((r) => r.key === key)) {
      this.refunds.push({ paymentId, amount, key });
      intent.refunded += amount;
    }
    return intent.refunded;
  }

  async sync(paymentId: string) {
    const intent = this.intents.get(paymentId)!;
    return { id: paymentId, status: intent.status, amountRefunded: intent.refunded };
  }

  succeed(paymentId: string) {
    this.intents.get(paymentId)!.status = 'succeeded';
  }
}

export class FakeDirectory implements Directory {
  contactsById = new Map<string, Contact>();
  async contacts(userIds: string[]) {
    return userIds.map((id) => this.contactsById.get(id)).filter((c): c is Contact => Boolean(c));
  }
}
