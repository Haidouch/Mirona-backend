import { Router } from 'express';
import { z } from 'zod';
import {
  currentUser,
  input,
  noContent,
  ok,
  requireInternalToken,
  validate,
  type AuthMiddleware,
} from '@mirona/shared';
import * as schedules from '../application/schedules';

const id = z.string().uuid();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:mm');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');

const barberParam = z.object({ barberId: id });
const exceptionParam = z.object({ barberId: id, exceptionId: id });
const lockParam = z.object({ lockId: id });

const hoursBody = z
  .object({
    timezone: z.string().min(3).max(60).optional(),
    slotStepMins: z.number().int().min(5).max(120).optional(),
    hours: z
      .array(
        z
          .object({
            dayOfWeek: z.number().int().min(0).max(6),
            startTime: time,
            endTime: time,
            locationId: id.nullable().optional(),
          })
          .strict(),
      )
      .max(42),
  })
  .strict();

const exceptionBody = z.union([
  z
    .object({
      startDate: date,
      endDate: date.optional(),
      reason: z.string().trim().max(300).nullable().default(null),
    })
    .strict(),
  z
    .object({
      startsAt: z.coerce.date(),
      endsAt: z.coerce.date(),
      reason: z.string().trim().max(300).nullable().default(null),
    })
    .strict(),
]);

const availabilityQuery = z
  .object({ date, serviceId: id.optional(), duration: z.coerce.number().int().min(5).max(480).optional() })
  .refine((query) => query.serviceId || query.duration, 'send serviceId or duration');

const nextQuery = z.object({ duration: z.coerce.number().int().min(5).max(480) });

const lockBody = z
  .object({
    barberId: id,
    startsAt: z.coerce.date(),
    durationMins: z.number().int().min(5).max(480),
    bookingId: id.optional(),
    ttlMs: z.number().int().min(10_000).optional(),
  })
  .strict();
const lockSeriesBody = lockBody
  .omit({ startsAt: true })
  .extend({ startsAt: z.array(z.coerce.date()).min(1).max(26) });
const bookBody = z.object({ bookingId: id });
const releaseBody = z.object({ reason: z.enum(['released', 'cancelled']).default('released') });

export function createRoutes(deps: schedules.ScheduleDeps, auth: AuthMiddleware): Router {
  const router = Router();
  const internal = requireInternalToken(deps.env.INTERNAL_TOKEN);

  router.get('/schedules/:barberId/hours', validate({ params: barberParam }), async (_req, res) => {
    ok(res, await schedules.getHours(deps, input<never, never, typeof barberParam>(res).params.barberId));
  });
  router.put(
    '/schedules/:barberId/hours',
    auth.authenticate,
    validate({ params: barberParam, body: hoursBody }),
    async (req, res) => {
      const { params, body } = input<typeof hoursBody, never, typeof barberParam>(res);
      ok(res, await schedules.replaceHours(deps, currentUser(req), params.barberId, body));
    },
  );

  router.get('/schedules/:barberId/exceptions', validate({ params: barberParam }), async (_req, res) => {
    const list = await schedules.listExceptions(
      deps,
      input<never, never, typeof barberParam>(res).params.barberId,
    );
    // the reason can be personal: clients only see that the time is unavailable
    ok(
      res,
      list.map((exception) => ({ id: exception.id, startsAt: exception.startsAt, endsAt: exception.endsAt })),
    );
  });
  router.post(
    '/schedules/:barberId/exceptions',
    auth.authenticate,
    validate({ params: barberParam, body: exceptionBody }),
    async (req, res) => {
      const { params, body } = input<typeof exceptionBody, never, typeof barberParam>(res);
      ok(res, await schedules.addException(deps, currentUser(req), params.barberId, body), 201);
    },
  );
  router.delete(
    '/schedules/:barberId/exceptions/:exceptionId',
    auth.authenticate,
    validate({ params: exceptionParam }),
    async (req, res) => {
      const { params } = input<never, never, typeof exceptionParam>(res);
      await schedules.removeException(deps, currentUser(req), params.barberId, params.exceptionId);
      noContent(res);
    },
  );

  router.get(
    '/schedules/:barberId/available',
    validate({ params: barberParam, query: availabilityQuery }),
    async (_req, res) => {
      const { params, query } = input<never, typeof availabilityQuery, typeof barberParam>(res);
      ok(res, await schedules.availability(deps, params.barberId, query));
    },
  );
  router.get(
    '/schedules/:barberId/next-available',
    validate({ params: barberParam, query: nextQuery }),
    async (_req, res) => {
      const { params, query } = input<never, typeof nextQuery, typeof barberParam>(res);
      ok(res, { slot: await schedules.nextAvailable(deps, params.barberId, query.duration) });
    },
  );

  // --- holds, used by booking-service only (spec: POST /slots/lock, /slots/unlock) ---
  router.post('/internal/slots/lock', internal, validate({ body: lockBody }), async (_req, res) => {
    const { startsAt, ...rest } = input<typeof lockBody>(res).body;
    const [lock] = await schedules.lockSlots(deps, { ...rest, startsAt: [startsAt] });
    ok(res, lock, 201);
  });
  router.post(
    '/internal/slots/lock-series',
    internal,
    validate({ body: lockSeriesBody }),
    async (_req, res) => {
      ok(res, await schedules.lockSlots(deps, input<typeof lockSeriesBody>(res).body), 201);
    },
  );
  router.post(
    '/internal/slots/:lockId/book',
    internal,
    validate({ params: lockParam, body: bookBody }),
    async (_req, res) => {
      const { params, body } = input<typeof bookBody, never, typeof lockParam>(res);
      ok(res, await schedules.bookLock(deps, params.lockId, body.bookingId));
    },
  );
  router.post(
    '/internal/slots/:lockId/release',
    internal,
    validate({ params: lockParam, body: releaseBody }),
    async (_req, res) => {
      const { params, body } = input<typeof releaseBody, never, typeof lockParam>(res);
      ok(res, await schedules.releaseLock(deps, params.lockId, body.reason));
    },
  );

  return router;
}
