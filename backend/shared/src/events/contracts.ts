import type { Role } from '../auth/tokens';

// Messages exchanged between services through RabbitMQ (see broker.ts). Each one is written to the
// publisher's outbox in the same transaction as the change it describes, then relayed to the broker.
//
// Most are events (something happened). The *Requested ones are commands of the booking saga: booking-service
// asks schedule-service and payment-service to do something, and they answer with an event.

export interface EventPayloads {
  UserCreated: { userId: string; roles: Role[]; name: string; email: string | null; phone: string | null };
  UserVerified: { userId: string; channel: 'email' | 'phone' };
  UserSuspended: { userId: string; reason: string | null };
  UserReactivated: { userId: string };
  // GDPR erasure: consumers delete or anonymize what they hold about the user
  UserDeleted: { userId: string };

  // event-carried state: search builds its index from this without calling back
  ProfileUpdated: SearchDocument;
  ProfileDeleted: { profileId: string };
  ReviewAdded: { profileId: string; rating: number; average: number; count: number };

  SlotLocked: { lockId: string; barberId: string; startsAt: string; endsAt: string; expiresAt: string };
  SlotReleased: { lockId: string; barberId: string; reason: 'expired' | 'released' | 'cancelled' };
  SlotBooked: { lockId: string; barberId: string; bookingId: string };

  BookingCreated: BookingSnapshot;
  BookingConfirmed: BookingSnapshot;
  BookingCancelled: BookingSnapshot & { reason: string | null; refundAmount: number };
  BookingCompleted: BookingSnapshot;
  BookingRescheduled: BookingSnapshot & { previousStartsAt: string };

  PaymentSucceeded: { paymentId: string; bookingId: string; amount: number; currency: string };
  PaymentFailed: { paymentId: string; bookingId: string; reason: string | null };
  // amount: this refund; totalRefunded: everything refunded on the payment so far
  RefundProcessed: {
    paymentId: string;
    bookingId: string;
    amount: number;
    totalRefunded: number;
    currency: string;
    reason: RefundReason;
  };
  RefundFailed: {
    paymentId: string;
    bookingId: string;
    amount: number;
    idempotencyKey: string;
    reason: string;
  };

  // --- booking saga commands (compensations that must happen even if the target is down right now) ---
  // payment-service refunds; the idempotency key makes a repeated command refund once
  RefundRequested: {
    paymentId: string;
    bookingId: string;
    amount: number;
    currency: string;
    idempotencyKey: string;
    reason: RefundReason;
  };
  // schedule-service frees the time held or booked by this lock
  SlotReleaseRequested: { lockId: string; bookingId: string; reason: 'released' | 'cancelled' };
}

// why money goes back: a cancellation, a payment that arrived after the booking was cancelled, an admin,
// or a refund made directly in the payment provider's dashboard
export type RefundReason = 'cancellation' | 'late_payment' | 'admin' | 'gateway';

export type EventType = keyof EventPayloads;

export interface DomainEvent<T extends EventType = EventType> {
  id: string;
  type: T;
  source: string;
  occurredAt: string;
  // the request id that caused it, carried across services so logs can be followed end to end
  correlationId?: string | null;
  data: EventPayloads[T];
}

export interface SearchDocument {
  profileId: string;
  type: 'barber' | 'salon';
  name: string;
  description: string | null;
  tags: string[];
  services: { id: string; name: string; durationMins: number; priceAmount: number; priceCurrency: string }[];
  locations: { lat: number; lon: number; city: string | null }[];
  rating: { avg: number; count: number };
  // weekly opening hours, used for the "open now" filter: day 0 = Sunday
  hours: { dayOfWeek: number; opensAt: string; closesAt: string }[];
  timezone: string;
  sponsored: boolean;
  visible: boolean;
}

export interface BookingSnapshot {
  bookingId: string;
  userId: string;
  barberId: string;
  salonId: string | null;
  serviceId: string;
  startsAt: string;
  endsAt: string;
  status: 'provisional' | 'confirmed' | 'cancelled' | 'completed' | 'no_show';
  priceAmount: number;
  priceCurrency: string;
}

export type ServiceName = 'auth' | 'profile' | 'schedule' | 'booking' | 'payment' | 'search';

// Who consumes what: each consumer's RabbitMQ queue is bound to these types (see broker.ts).
export const EVENT_CONSUMERS: Record<EventType, ServiceName[]> = {
  UserCreated: ['profile'],
  UserVerified: [],
  UserSuspended: ['profile'],
  UserReactivated: ['profile'],
  UserDeleted: ['profile', 'booking'],
  ProfileUpdated: ['search'],
  ProfileDeleted: ['search'],
  ReviewAdded: [],
  SlotLocked: [],
  SlotReleased: [],
  SlotBooked: [],
  BookingCreated: ['profile'],
  BookingConfirmed: [],
  BookingCancelled: ['profile'],
  BookingCompleted: ['profile'],
  BookingRescheduled: [],
  PaymentSucceeded: ['booking'],
  PaymentFailed: ['booking'],
  RefundProcessed: ['booking'],
  RefundFailed: ['booking'],
  RefundRequested: ['payment'],
  SlotReleaseRequested: ['schedule'],
};
