import { describe, expect, it } from 'vitest';
import { availableSlots, dayRange, fitsWorkingHours } from '../src/domain/slots';

// Monday 7 December 2026; Casablanca is UTC+1
const monday = '2026-12-07';
const zone = 'Africa/Casablanca';
const hours = [
  { dayOfWeek: 1, startTime: '09:00', endTime: '12:00' },
  { dayOfWeek: 1, startTime: '14:00', endTime: '15:00' },
];
const iso = (date: Date) => date.toISOString();

describe('availableSlots', () => {
  it('cuts working ranges into slots in the barber’s time zone, around the lunch break', () => {
    const slots = availableSlots({
      date: monday,
      timezone: zone,
      hours,
      busy: [],
      durationMins: 60,
      stepMins: 30,
      now: new Date('2026-12-01'),
    });
    expect(slots.map((s) => iso(s.startsAt))).toEqual([
      '2026-12-07T08:00:00.000Z',
      '2026-12-07T08:30:00.000Z',
      '2026-12-07T09:00:00.000Z',
      '2026-12-07T09:30:00.000Z',
      '2026-12-07T10:00:00.000Z',
      '2026-12-07T13:00:00.000Z',
    ]);
  });

  it('skips busy time and the past', () => {
    const busy = [{ startsAt: new Date('2026-12-07T08:30:00Z'), endsAt: new Date('2026-12-07T09:00:00Z') }];
    const slots = availableSlots({
      date: monday,
      timezone: zone,
      hours,
      busy,
      durationMins: 30,
      stepMins: 30,
      now: new Date('2026-12-07T09:10:00Z'),
    });
    expect(slots.map((s) => iso(s.startsAt))).toEqual([
      '2026-12-07T09:30:00.000Z',
      '2026-12-07T10:00:00.000Z',
      '2026-12-07T10:30:00.000Z',
      '2026-12-07T13:00:00.000Z',
      '2026-12-07T13:30:00.000Z',
    ]);
  });

  it('returns nothing on a day without hours', () => {
    expect(
      availableSlots({
        date: '2026-12-08',
        timezone: zone,
        hours,
        busy: [],
        durationMins: 30,
        stepMins: 15,
        now: new Date(0),
      }),
    ).toEqual([]);
  });
});

describe('fitsWorkingHours and dayRange', () => {
  it('accepts a range inside one working range only', () => {
    const inside = { startsAt: new Date('2026-12-07T08:00:00Z'), endsAt: new Date('2026-12-07T09:00:00Z') };
    const acrossLunch = {
      startsAt: new Date('2026-12-07T10:30:00Z'),
      endsAt: new Date('2026-12-07T13:30:00Z'),
    };
    expect(fitsWorkingHours(inside, zone, hours)).toBe(true);
    expect(fitsWorkingHours(acrossLunch, zone, hours)).toBe(false);
  });

  it('turns local dates into an inclusive absolute range', () => {
    expect(dayRange('2026-12-24', '2026-12-25', zone)).toEqual({
      startsAt: new Date('2026-12-23T23:00:00.000Z'),
      endsAt: new Date('2026-12-25T23:00:00.000Z'),
    });
  });
});
