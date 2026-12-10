import { Router } from 'express';
import { z } from 'zod';
import {
  created,
  currentUser,
  input,
  ok,
  page,
  pageQuery,
  requireRoles,
  validate,
  validationError,
  type AuthMiddleware,
} from '@mirona/shared';
import * as bookings from '../application/bookings';
import type { BookingDeps } from '../application/deps';
import * as lifecycle from '../application/lifecycle';

const id = z.string().uuid();
const idParam = z.object({ id });
const reasonBody = z.object({ reason: z.string().trim().max(500).nullable().default(null) });

const createBody = z
  .object({
    barberId: id,
    serviceId: id,
    startsAt: z.coerce.date(),
    paymentMode: z.enum(['online', 'at_salon']).default('online'),
    recurrence: z
      .object({ count: z.number().int().min(2).max(12), intervalWeeks: z.number().int().min(1).max(8) })
      .strict()
      .optional(),
  })
  .strict();

const listQuery = pageQuery.extend({
  userId: id.optional(),
  barberId: id.optional(),
  salonId: id.optional(),
  status: z.enum(['provisional', 'confirmed', 'cancelled', 'completed', 'no_show']).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

const rescheduleBody = z.object({ startsAt: z.coerce.date() }).strict();

export function createRoutes(deps: BookingDeps, auth: AuthMiddleware): Router {
  const router = Router();
  router.use('/bookings', auth.authenticate);

  // spec 6.7: an Idempotency-Key header is required, so a retried request never books twice
  router.post('/bookings', requireRoles('client'), validate({ body: createBody }), async (req, res) => {
    const key = req.header('idempotency-key');
    if (!key || key.length < 8 || key.length > 200) {
      throw validationError([
        { field: 'Idempotency-Key', message: 'header of 8 to 200 characters is required' },
      ]);
    }
    const result = await bookings.createBooking(
      deps,
      currentUser(req),
      input<typeof createBody>(res).body,
      key,
    );
    created(res, `/bookings/${result.booking.id}`, result);
  });

  router.get('/bookings', validate({ query: listQuery }), async (req, res) => {
    const query = input<never, typeof listQuery>(res).query;
    const { bookings: list, total } = await bookings.listBookings(deps, currentUser(req), query, query);
    page(res, list, query, total);
  });

  router.get('/bookings/:id', validate({ params: idParam }), async (req, res) => {
    ok(
      res,
      await bookings.getBooking(deps, currentUser(req), input<never, never, typeof idParam>(res).params.id),
    );
  });

  router.post('/bookings/:id/cancel', validate({ params: idParam, body: reasonBody }), async (req, res) => {
    const { params, body } = input<typeof reasonBody, never, typeof idParam>(res);
    ok(res, await lifecycle.cancelByUser(deps, currentUser(req), params.id, body.reason));
  });

  router.post(
    '/bookings/:id/reschedule',
    validate({ params: idParam, body: rescheduleBody }),
    async (req, res) => {
      const { params, body } = input<typeof rescheduleBody, never, typeof idParam>(res);
      ok(res, await lifecycle.reschedule(deps, currentUser(req), params.id, body.startsAt));
    },
  );

  // the barber's side
  router.post('/bookings/:id/confirm', validate({ params: idParam }), async (req, res) => {
    ok(
      res,
      await lifecycle.confirmByBarber(
        deps,
        currentUser(req),
        input<never, never, typeof idParam>(res).params.id,
      ),
    );
  });
  router.post('/bookings/:id/decline', validate({ params: idParam, body: reasonBody }), async (req, res) => {
    const { params, body } = input<typeof reasonBody, never, typeof idParam>(res);
    ok(res, await lifecycle.declineByBarber(deps, currentUser(req), params.id, body.reason));
  });
  router.post('/bookings/:id/complete', validate({ params: idParam }), async (req, res) => {
    ok(
      res,
      await lifecycle.completeBooking(
        deps,
        currentUser(req),
        input<never, never, typeof idParam>(res).params.id,
      ),
    );
  });
  router.post('/bookings/:id/no-show', validate({ params: idParam }), async (req, res) => {
    ok(
      res,
      await lifecycle.markNoShow(deps, currentUser(req), input<never, never, typeof idParam>(res).params.id),
    );
  });

  return router;
}
