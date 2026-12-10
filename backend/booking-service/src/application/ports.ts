import type { ServiceClient } from '@mirona/shared';
import type { RefundPolicy } from '../domain/policy';

// What booking-service asks the other services synchronously, as interfaces: HTTP, fakes in tests. What can
// happen later (releasing a slot, refunding) is a command published through the outbox instead.

export interface ServiceInfo {
  service: { id: string; name: string; durationMins: number; price: { amount: number; currency: string } };
  profile: {
    id: string;
    type: 'barber' | 'salon';
    ownerUserId: string;
    name: string;
    timezone: string;
    bookingRules: RefundPolicy & { manualConfirmation: boolean };
  };
  barberIds: string[];
}

export interface ProfileInfo {
  id: string;
  type: 'barber' | 'salon';
  ownerUserId: string;
  name: string;
  salonIds: string[];
}

export interface Catalog {
  serviceInfo(serviceId: string): Promise<ServiceInfo>;
  profile(profileId: string): Promise<ProfileInfo>;
}

export interface SlotHold {
  lockId: string;
  startsAt: string;
  endsAt: string;
  status: 'locked' | 'booked' | 'released' | 'expired';
  expiresAt: string | null;
}

export interface Scheduler {
  lock(input: {
    barberId: string;
    startsAt: Date;
    durationMins: number;
    bookingId: string;
    ttlMs?: number;
  }): Promise<SlotHold>;
  lockSeries(input: {
    barberId: string;
    startsAt: Date[];
    durationMins: number;
    ttlMs?: number;
  }): Promise<SlotHold[]>;
  book(lockId: string, bookingId: string): Promise<SlotHold>;
  // only for a hold the booking never recorded; otherwise a SlotReleaseRequested command goes with the change
  release(lockId: string, reason: 'released' | 'cancelled'): Promise<void>;
}

export interface PaymentInfo {
  id: string;
  status: 'pending' | 'succeeded' | 'failed' | 'canceled' | 'partially_refunded' | 'refunded';
  amountRefunded?: number;
  clientSecret?: string | null;
}

export interface Payments {
  createIntent(input: {
    bookingId: string;
    userId: string;
    payeeId: string;
    amount: number;
    currency: string;
    idempotencyKey: string;
  }): Promise<PaymentInfo>;
  // asks the gateway for the real status (a lost payment event); refunds go through the saga's events
  sync(paymentId: string): Promise<PaymentInfo>;
}

export interface Contact {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
}

export interface Directory {
  contacts(userIds: string[]): Promise<Contact[]>;
}

export const httpCatalog = (client: ServiceClient): Catalog => ({
  serviceInfo: (serviceId) => client.get(`/internal/services/${serviceId}`),
  profile: (profileId) => client.get(`/internal/profiles/${profileId}`),
});

export const httpScheduler = (client: ServiceClient): Scheduler => ({
  lock: (input) => client.post('/internal/slots/lock', input),
  lockSeries: (input) => client.post('/internal/slots/lock-series', input),
  book: (lockId, bookingId) => client.post(`/internal/slots/${lockId}/book`, { bookingId }),
  release: async (lockId, reason) => {
    await client.post(`/internal/slots/${lockId}/release`, { reason });
  },
});

export const httpPayments = (client: ServiceClient): Payments => ({
  createIntent: (input) => client.post('/internal/payments/intents', { ...input, method: 'card' }),
  sync: (paymentId) => client.post(`/internal/payments/${paymentId}/sync`),
});

export const httpDirectory = (client: ServiceClient): Directory => ({
  contacts: (userIds) => client.get(`/internal/users?ids=${userIds.join(',')}`),
});
