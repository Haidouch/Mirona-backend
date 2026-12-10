import type { ApiDocsOptions } from '@mirona/shared';

// One summary per route; parameters, bodies, security and roles come from the routes themselves.
export const apiDocs: ApiDocsOptions = {
  title: 'Mirona · schedule-service',
  description:
    "Barbers' availability (spec 5): working hours, days off, free slots, and the holds that prevent double booking.",
  routes: {
    'GET /schedules/:barberId/hours': 'Working hours, time zone and slot step of a barber',
    'PUT /schedules/:barberId/hours': 'Replace the working hours (the barber, their salon owner or an admin)',
    'GET /schedules/:barberId/exceptions': 'Upcoming unavailable periods (reasons for managers only)',
    'POST /schedules/:barberId/exceptions': 'Add whole days off, or an unavailable time range',
    'DELETE /schedules/:barberId/exceptions/:exceptionId': 'Remove an unavailable period',
    'GET /schedules/:barberId/available': 'Free slots of a day, for a service or a duration',
    'GET /schedules/:barberId/next-available': 'The first free slot in the next 14 days',
    'POST /internal/slots/lock': {
      summary: 'Hold a slot while the client pays',
      description: '409 `SLOT_UNAVAILABLE` when the time is taken.',
    },
    'POST /internal/slots/lock-series': 'Hold several start times at once, all or nothing',
    'POST /internal/slots/:lockId/book': 'The hold becomes a booking (410 `LOCK_EXPIRED` if too late)',
    'POST /internal/slots/:lockId/release': 'Free a held or booked slot',
  },
};
