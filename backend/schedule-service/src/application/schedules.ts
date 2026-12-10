import { DateTime } from 'luxon';
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  hasRole,
  notFound,
  validationError,
  type AuthUser,
  type EventPublisher,
  type Logger,
  type ServiceClient,
} from '@mirona/shared';
import type { ScheduleEnv } from '../config/env';
import type { Prisma } from '../db';
import { type PrismaClient } from '../db';
import {
  availableSlots,
  dayRange,
  fitsWorkingHours,
  isValidZone,
  type HoursRange,
  type TimeRange,
} from '../domain/slots';

export interface ScheduleDeps {
  db: PrismaClient;
  env: ScheduleEnv;
  logger: Logger;
  events: EventPublisher;
  // profile-service: who owns a barber, service durations
  profiles: ServiceClient;
}

interface BarberInfo {
  id: string;
  type: 'barber' | 'salon';
  ownerUserId: string;
  timezone: string;
  salonIds: string[];
}

// A barber's schedule is managed by the barber, by the owner of a salon they work in, or by an admin.
async function assertCanManage(deps: ScheduleDeps, user: AuthUser, barberId: string): Promise<BarberInfo> {
  const barber = await deps.profiles.get<BarberInfo>(`/internal/profiles/${barberId}`);
  if (barber.type !== 'barber') throw badRequest('Schedules belong to barber profiles', 'NOT_A_BARBER');
  if (hasRole(user, 'admin') || barber.ownerUserId === user.id) return barber;
  for (const salonId of barber.salonIds) {
    const salon = await deps.profiles.get<BarberInfo>(`/internal/profiles/${salonId}`);
    if (salon.ownerUserId === user.id) return barber;
  }
  throw forbidden('Only the barber or their salon can change this schedule');
}

async function ensureSchedule(deps: ScheduleDeps, barberId: string, timezone: string) {
  return deps.db.schedule.upsert({ where: { barberId }, create: { barberId, timezone }, update: {} });
}

// --- working hours ---

export async function getHours(deps: ScheduleDeps, barberId: string) {
  const schedule = await deps.db.schedule.findUnique({
    where: { barberId },
    include: { hours: { orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }] } },
  });
  if (!schedule) return { barberId, timezone: 'Africa/Casablanca', slotStepMins: 15, hours: [] };
  return {
    barberId,
    timezone: schedule.timezone,
    slotStepMins: schedule.slotStepMins,
    hours: schedule.hours.map(({ dayOfWeek, startTime, endTime, locationId }) => ({
      dayOfWeek,
      startTime,
      endTime,
      locationId,
    })),
  };
}

export async function replaceHours(
  deps: ScheduleDeps,
  user: AuthUser,
  barberId: string,
  input: { timezone?: string; slotStepMins?: number; hours: (HoursRange & { locationId?: string | null })[] },
) {
  const barber = await assertCanManage(deps, user, barberId);
  const timezone = input.timezone ?? barber.timezone;
  if (!isValidZone(timezone))
    throw validationError([{ field: 'timezone', message: 'is not a valid IANA time zone' }]);
  for (const [index, range] of input.hours.entries()) {
    if (range.startTime >= range.endTime)
      throw validationError([{ field: `hours.${index}.endTime`, message: 'must be after startTime' }]);
    const clash = input.hours.some(
      (other, j) =>
        j !== index &&
        other.dayOfWeek === range.dayOfWeek &&
        other.startTime < range.endTime &&
        range.startTime < other.endTime,
    );
    if (clash)
      throw validationError([{ field: `hours.${index}`, message: 'overlaps another range the same day' }]);
  }
  await ensureSchedule(deps, barberId, timezone);
  await deps.db.$transaction([
    deps.db.schedule.update({
      where: { barberId },
      data: { timezone, ...(input.slotStepMins && { slotStepMins: input.slotStepMins }) },
    }),
    deps.db.workingHours.deleteMany({ where: { barberId } }),
    deps.db.workingHours.createMany({
      data: input.hours.map((range) => ({
        barberId,
        dayOfWeek: range.dayOfWeek,
        startTime: range.startTime,
        endTime: range.endTime,
        locationId: range.locationId ?? null,
      })),
    }),
  ]);
  return getHours(deps, barberId);
}

// --- exceptions (holidays, closures) ---

export async function addException(
  deps: ScheduleDeps,
  user: AuthUser,
  barberId: string,
  input: { startDate?: string; endDate?: string; startsAt?: Date; endsAt?: Date; reason: string | null },
) {
  const barber = await assertCanManage(deps, user, barberId);
  const schedule = await ensureSchedule(deps, barberId, barber.timezone);
  const range: TimeRange =
    input.startsAt && input.endsAt
      ? { startsAt: input.startsAt, endsAt: input.endsAt }
      : dayRange(input.startDate!, input.endDate ?? input.startDate!, schedule.timezone);
  if (range.endsAt <= range.startsAt)
    throw validationError([{ field: 'endDate', message: 'must not be before startDate' }]);
  const exception = await deps.db.scheduleException.create({
    data: { barberId, ...range, reason: input.reason },
  });
  // bookings already made in that period are kept: booking-service decides what to do with them
  const conflicts = await deps.db.reservation.count({
    where: { barberId, status: 'booked', startsAt: { lt: range.endsAt }, endsAt: { gt: range.startsAt } },
  });
  return { ...exception, existingBookings: conflicts };
}

export async function listExceptions(deps: ScheduleDeps, barberId: string) {
  return deps.db.scheduleException.findMany({
    where: { barberId, endsAt: { gt: new Date() } },
    orderBy: { startsAt: 'asc' },
  });
}

export async function removeException(
  deps: ScheduleDeps,
  user: AuthUser,
  barberId: string,
  exceptionId: string,
) {
  await assertCanManage(deps, user, barberId);
  const result = await deps.db.scheduleException.deleteMany({ where: { id: exceptionId, barberId } });
  if (result.count === 0) throw notFound('Exception');
}

// --- availability ---

async function busyTime(
  deps: ScheduleDeps,
  barberId: string,
  from: Date,
  to: Date,
  now: Date,
): Promise<TimeRange[]> {
  const [exceptions, reservations] = await Promise.all([
    deps.db.scheduleException.findMany({ where: { barberId, startsAt: { lt: to }, endsAt: { gt: from } } }),
    deps.db.reservation.findMany({
      where: {
        barberId,
        startsAt: { lt: to },
        endsAt: { gt: from },
        OR: [{ status: 'booked' }, { status: 'locked', expiresAt: { gt: now } }],
      },
    }),
  ]);
  return [...exceptions, ...reservations];
}

export async function durationOf(
  deps: ScheduleDeps,
  barberId: string,
  serviceId?: string,
  duration?: number,
): Promise<number> {
  if (duration) return duration;
  if (!serviceId)
    throw validationError([{ field: 'serviceId', message: 'serviceId or duration is required' }]);
  const info = await deps.profiles.get<{ service: { durationMins: number }; barberIds: string[] }>(
    `/internal/services/${serviceId}`,
  );
  if (!info.barberIds.includes(barberId))
    throw badRequest('This barber does not offer this service', 'SERVICE_NOT_OFFERED');
  return info.service.durationMins;
}

export async function availability(
  deps: ScheduleDeps,
  barberId: string,
  input: { date: string; serviceId?: string; duration?: number },
  now = new Date(),
) {
  const durationMins = await durationOf(deps, barberId, input.serviceId, input.duration);
  const schedule = await deps.db.schedule.findUnique({ where: { barberId }, include: { hours: true } });
  if (!schedule) return { barberId, date: input.date, durationMins, slots: [] };
  const day = dayRange(input.date, input.date, schedule.timezone);
  const busy = await busyTime(deps, barberId, day.startsAt, day.endsAt, now);
  const slots = availableSlots({
    date: input.date,
    timezone: schedule.timezone,
    hours: schedule.hours,
    busy,
    durationMins,
    stepMins: schedule.slotStepMins,
    now,
  });
  return { barberId, date: input.date, timezone: schedule.timezone, durationMins, slots };
}

// --- holds and bookings (called by booking-service) ---

const isOverlapViolation = (error: unknown) =>
  error instanceof Error && /23P01|reservations_no_overlap|exclusion constraint/i.test(error.message);

// Two holds inserted at the same instant can each wait for the other's constraint check; Postgres then aborts
// one of them as a deadlock. Trying again settles it: the other hold is committed by then.
const isDeadlock = (error: unknown) =>
  error instanceof Error &&
  ((error as { code?: string }).code === 'P2034' || /40P01|40001|deadlock detected/i.test(error.message));
const MAX_LOCK_ATTEMPTS = 3;

const slotUnavailable = () => conflict('This time is no longer available', 'SLOT_UNAVAILABLE');

async function assertBookableRange(deps: ScheduleDeps, barberId: string, range: TimeRange, now: Date) {
  if (range.startsAt <= now) throw badRequest('This time is in the past', 'SLOT_IN_PAST');
  const schedule = await deps.db.schedule.findUnique({ where: { barberId }, include: { hours: true } });
  if (!schedule || !fitsWorkingHours(range, schedule.timezone, schedule.hours)) {
    throw badRequest('This time is outside working hours', 'OUTSIDE_WORKING_HOURS');
  }
  const closed = await deps.db.scheduleException.count({
    where: { barberId, startsAt: { lt: range.endsAt }, endsAt: { gt: range.startsAt } },
  });
  if (closed > 0) throw conflict('The barber is unavailable at this time', 'BARBER_UNAVAILABLE');
}

export interface LockRequest {
  barberId: string;
  startsAt: Date;
  durationMins: number;
  bookingId?: string;
  ttlMs?: number;
}

// Holds the slots of one request; a recurring booking holds every occurrence or none (spec 5.3: block booking).
export async function lockSlots(
  deps: ScheduleDeps,
  request: Omit<LockRequest, 'startsAt'> & { startsAt: Date[] },
  now = new Date(),
) {
  const ttl = Math.min(request.ttlMs ?? deps.env.LOCK_TTL_MS, deps.env.MAX_LOCK_TTL_MS);
  const ranges = request.startsAt.map((startsAt) => ({
    startsAt,
    endsAt: new Date(startsAt.getTime() + request.durationMins * 60_000),
  }));
  for (const range of ranges) await assertBookableRange(deps, request.barberId, range, now);

  const holdAll = () =>
    deps.db.$transaction(async (tx) => {
      const created = [];
      for (const range of ranges) {
        // a hold that already expired doesn't block anyone
        await tx.reservation.updateMany({
          where: {
            barberId: request.barberId,
            status: 'locked',
            expiresAt: { lte: now },
            startsAt: { lt: range.endsAt },
            endsAt: { gt: range.startsAt },
          },
          data: { status: 'expired' },
        });
        created.push(
          await tx.reservation.create({
            data: {
              barberId: request.barberId,
              ...range,
              bookingId: request.bookingId ?? null,
              expiresAt: new Date(now.getTime() + ttl),
            },
          }),
        );
      }
      for (const lock of created) {
        await deps.events.publish(
          'SlotLocked',
          {
            lockId: lock.id,
            barberId: lock.barberId,
            startsAt: lock.startsAt.toISOString(),
            endsAt: lock.endsAt.toISOString(),
            expiresAt: lock.expiresAt!.toISOString(),
          },
          tx,
        );
      }
      return created;
    });

  let locks: Awaited<ReturnType<typeof holdAll>>;
  for (let attempt = 1; ; attempt++) {
    try {
      locks = await holdAll();
      break;
    } catch (error) {
      // spec 5.8: a concurrent attempt on a held slot must fail
      if (isOverlapViolation(error)) throw slotUnavailable();
      if (isDeadlock(error) && attempt < MAX_LOCK_ATTEMPTS) continue;
      throw error;
    }
  }
  return locks.map(toLockView);
}

// The booking is confirmed (paid or accepted): the hold becomes permanent.
export async function bookLock(deps: ScheduleDeps, lockId: string, bookingId: string, now = new Date()) {
  const lock = await deps.db.reservation.findUnique({ where: { id: lockId } });
  if (!lock) throw notFound('Slot hold');
  if (lock.status === 'booked') {
    if (lock.bookingId === bookingId) return toLockView(lock);
    throw slotUnavailable();
  }
  if (lock.status !== 'locked' || (lock.expiresAt && lock.expiresAt <= now)) {
    throw new AppError(410, 'LOCK_EXPIRED', 'The hold on this time has expired');
  }
  const booked = await deps.db.$transaction(async (tx) => {
    // the status guard keeps a release or expiry that won the race
    const changed = await tx.reservation.updateMany({
      where: { id: lockId, status: 'locked' },
      data: { status: 'booked', bookingId, expiresAt: null },
    });
    if (changed.count === 0) return null;
    await deps.events.publish('SlotBooked', { lockId, barberId: lock.barberId, bookingId }, tx);
    return tx.reservation.findUniqueOrThrow({ where: { id: lockId } });
  });
  if (!booked) throw new AppError(410, 'LOCK_EXPIRED', 'The hold on this time has expired');
  return toLockView(booked);
}

// Cancellation or failed payment: the time is free again. Idempotent: booking-service may ask more than once
// (a SlotReleaseRequested command is delivered at least once).
export async function releaseLock(
  deps: ScheduleDeps,
  lockId: string,
  reason: 'released' | 'cancelled' = 'released',
) {
  return deps.db.$transaction(async (tx) => {
    const lock = await tx.reservation.findUnique({ where: { id: lockId } });
    if (!lock) throw notFound('Slot hold');
    const changed = await tx.reservation.updateMany({
      where: { id: lockId, status: { in: ['locked', 'booked'] } },
      data: { status: 'released' },
    });
    if (changed.count > 0) {
      await deps.events.publish('SlotReleased', { lockId, barberId: lock.barberId, reason }, tx);
    }
    return toLockView(await tx.reservation.findUniqueOrThrow({ where: { id: lockId } }));
  });
}

// spec 5.7: a hold expires on its own if the payment doesn't confirm it in time
export async function sweepExpiredLocks(deps: ScheduleDeps, now = new Date()): Promise<number> {
  return deps.db.$transaction(async (tx) => {
    // only the holds this statement expired: one booked meanwhile is left alone
    const expired = await tx.$queryRaw<{ id: string; barber_id: string }[]>`
      UPDATE reservations SET status = 'expired', updated_at = now()
      WHERE status = 'locked' AND expires_at <= ${now}
      RETURNING id, barber_id`;
    for (const lock of expired) {
      await deps.events.publish(
        'SlotReleased',
        { lockId: lock.id, barberId: lock.barber_id, reason: 'expired' },
        tx,
      );
    }
    return expired.length;
  });
}

export async function nextAvailable(
  deps: ScheduleDeps,
  barberId: string,
  durationMins: number,
  days = 14,
  now = new Date(),
) {
  const schedule = await deps.db.schedule.findUnique({ where: { barberId } });
  if (!schedule) return null;
  for (let offset = 0; offset < days; offset++) {
    const date = DateTime.fromJSDate(now, { zone: schedule.timezone }).plus({ days: offset }).toISODate()!;
    const { slots } = await availability(deps, barberId, { date, duration: durationMins }, now);
    if (slots[0]) return slots[0];
  }
  return null;
}

function toLockView(lock: Prisma.ReservationGetPayload<object>) {
  return {
    lockId: lock.id,
    barberId: lock.barberId,
    startsAt: lock.startsAt,
    endsAt: lock.endsAt,
    status: lock.status,
    bookingId: lock.bookingId,
    expiresAt: lock.expiresAt,
  };
}
