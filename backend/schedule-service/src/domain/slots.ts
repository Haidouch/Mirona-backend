import { DateTime, Interval } from 'luxon';

export interface HoursRange {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
}

export interface TimeRange {
  startsAt: Date;
  endsAt: Date;
}

// luxon weekdays are 1 (Monday) .. 7 (Sunday); ours are 0 (Sunday) .. 6
const toDayOfWeek = (weekday: number) => weekday % 7;

const at = (day: DateTime, time: string) => {
  const [hour, minute] = time.split(':').map(Number);
  return day.set({ hour, minute, second: 0, millisecond: 0 });
};

// The working ranges of one local calendar day, as absolute instants.
export function workingIntervals(date: string, timezone: string, hours: HoursRange[]): Interval[] {
  const day = DateTime.fromISO(date, { zone: timezone }).startOf('day');
  if (!day.isValid) return [];
  return hours
    .filter((range) => range.dayOfWeek === toDayOfWeek(day.weekday))
    .map((range) => Interval.fromDateTimes(at(day, range.startTime), at(day, range.endTime)))
    .filter((interval) => interval.isValid);
}

const overlaps = (a: TimeRange, b: TimeRange) => a.startsAt < b.endsAt && b.startsAt < a.endsAt;

export interface SlotQuery {
  date: string;
  timezone: string;
  hours: HoursRange[];
  // exceptions and active reservations: both make time unavailable
  busy: TimeRange[];
  durationMins: number;
  stepMins: number;
  now: Date;
}

// Every start time (step apart) where the service fits in working hours without touching busy time.
export function availableSlots(query: SlotQuery): TimeRange[] {
  const slots: TimeRange[] = [];
  for (const interval of workingIntervals(query.date, query.timezone, query.hours)) {
    let start = interval.start!;
    while (true) {
      const end = start.plus({ minutes: query.durationMins });
      if (end > interval.end!) break;
      const slot = { startsAt: start.toJSDate(), endsAt: end.toJSDate() };
      if (slot.startsAt > query.now && !query.busy.some((busy) => overlaps(slot, busy))) slots.push(slot);
      start = start.plus({ minutes: query.stepMins });
    }
  }
  return slots;
}

// A requested range must sit entirely inside one working range of its local day.
export function fitsWorkingHours(range: TimeRange, timezone: string, hours: HoursRange[]): boolean {
  const date = DateTime.fromJSDate(range.startsAt, { zone: timezone }).toISODate();
  if (!date) return false;
  return workingIntervals(date, timezone, hours).some(
    (interval) => interval.start!.toJSDate() <= range.startsAt && range.endsAt <= interval.end!.toJSDate(),
  );
}

// "2026-12-24" .. "2026-12-26" (inclusive, local days) -> absolute range
export function dayRange(startDate: string, endDate: string, timezone: string): TimeRange {
  return {
    startsAt: DateTime.fromISO(startDate, { zone: timezone }).startOf('day').toJSDate(),
    endsAt: DateTime.fromISO(endDate, { zone: timezone }).plus({ days: 1 }).startOf('day').toJSDate(),
  };
}

export const isValidZone = (timezone: string) => DateTime.local().setZone(timezone).isValid;
