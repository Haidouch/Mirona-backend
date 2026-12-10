import type { ApiDocsOptions } from '@mirona/shared';

// One summary per route; parameters, bodies, security and roles come from the routes themselves.
export const apiDocs: ApiDocsOptions = {
  title: 'Mirona · booking-service',
  description:
    'Bookings (spec 6): book online or at the salon, confirm, reschedule, cancel with refund, complete, no-show. ' +
    'Statuses: provisional → confirmed → completed / no_show, or cancelled.',
  routes: {
    'POST /bookings': {
      summary: 'Book a service',
      description:
        '`paymentMode: online` holds the slot for 10 minutes and returns `payment.clientSecret` for Stripe; ' +
        '`at_salon` confirms at once. The same `Idempotency-Key` always returns the same booking.',
      headers: [
        {
          name: 'Idempotency-Key',
          required: true,
          description: 'A unique value per booking attempt (e.g. a UUID), reused on retries',
        },
      ],
    },
    'GET /bookings': 'My bookings (client), my agenda (barber or salon), or everything (admin)',
    'GET /bookings/:id': 'A booking with its history',
    'POST /bookings/:id/cancel': 'Cancel, with the refund policy of the salon',
    'POST /bookings/:id/reschedule': 'Move to another time (clients: up to 2 h before, 3 times at most)',
    'POST /bookings/:id/confirm': 'Accept a request that needs confirmation (barber or salon)',
    'POST /bookings/:id/decline': 'Refuse a request (barber or salon; full refund)',
    'POST /bookings/:id/complete': 'Mark the visit done, after its start (barber or salon)',
    'POST /bookings/:id/no-show': 'Mark the client absent, after the start (barber or salon)',
  },
};
