import type { BookingSnapshot } from '@mirona/shared';
import type { Booking, BookingStatus } from '../db';

export interface RefundPolicy {
  fullRefundHours: number;
  partialRefundHours: number;
  partialRefundPercent: number;
}

export type Actor = 'client' | 'staff' | 'admin' | 'system';

const round2 = (value: number) => Math.round(value * 100) / 100;

// spec 6.7: refund depends on how long before the appointment the client cancels.
// When the salon, an admin or the system cancels, the client always gets everything back.
export function refundAmount(input: {
  paid: number;
  startsAt: Date;
  now: Date;
  policy: RefundPolicy;
  cancelledBy: Actor;
}): number {
  if (input.paid <= 0) return 0;
  if (input.cancelledBy !== 'client') return input.paid;
  const hoursBefore = (input.startsAt.getTime() - input.now.getTime()) / 3_600_000;
  if (hoursBefore >= input.policy.fullRefundHours) return input.paid;
  if (hoursBefore >= input.policy.partialRefundHours)
    return round2((input.paid * input.policy.partialRefundPercent) / 100);
  return 0;
}

const TRANSITIONS: Record<BookingStatus, BookingStatus[]> = {
  provisional: ['confirmed', 'cancelled'],
  confirmed: ['cancelled', 'completed', 'no_show'],
  cancelled: [],
  completed: [],
  no_show: [],
};

export const canMove = (from: BookingStatus, to: BookingStatus) => TRANSITIONS[from].includes(to);

export const isActive = (status: BookingStatus) => status === 'provisional' || status === 'confirmed';

export function toSnapshot(booking: Booking): BookingSnapshot {
  return {
    bookingId: booking.id,
    userId: booking.userId,
    barberId: booking.barberId,
    salonId: booking.salonId,
    serviceId: booking.serviceId,
    startsAt: booking.startsAt.toISOString(),
    endsAt: booking.endsAt.toISOString(),
    status: booking.status,
    priceAmount: Number(booking.priceAmount),
    priceCurrency: booking.priceCurrency,
  };
}

export function toBookingView(booking: Booking) {
  return {
    id: booking.id,
    userId: booking.userId,
    barberId: booking.barberId,
    salonId: booking.salonId,
    serviceId: booking.serviceId,
    serviceName: booking.serviceName,
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
    status: booking.status,
    awaitingBarber: booking.awaitingBarber,
    price: { amount: Number(booking.priceAmount), currency: booking.priceCurrency },
    paymentMode: booking.paymentMode,
    paymentId: booking.paymentId,
    holdExpiresAt: booking.holdExpiresAt,
    seriesId: booking.seriesId,
    rescheduleCount: booking.rescheduleCount,
    refundAmount: Number(booking.refundAmount),
    cancelReason: booking.cancelReason,
    cancelledBy: booking.cancelledBy,
    confirmedAt: booking.confirmedAt,
    cancelledAt: booking.cancelledAt,
    completedAt: booking.completedAt,
    createdAt: booking.createdAt,
  };
}
