// src/utils/date-utils.ts
import { DateTime } from "luxon";
import type { Shift } from "../reflow/types";

export const MS_PER_MIN = 60_000;

export function dtFromISO(iso: string): DateTime {
  // All dates are UTC per spec
  return DateTime.fromISO(iso, { zone: "utc" });
}

export function isoFromDT(dt: DateTime): string {
  return dt.toUTC().toISO({ suppressMilliseconds: true }) as string;
}

export function maxMs(a: number, b: number): number {
  return a > b ? a : b;
}

export function ceilToMinuteMs(ms: number): number {
  const r = ms % MS_PER_MIN;
  return r === 0 ? ms : ms + (MS_PER_MIN - r);
}

function luxonDowToSpecDow(luxonWeekday: number): number {
  // Luxon: Monday=1..Sunday=7
  // Spec: Sunday=0..Saturday=6
  return luxonWeekday % 7;
}

function shiftWindowForDay(dayStart: DateTime, shift: Shift): { start: DateTime; end: DateTime } {
  const start = dayStart.plus({ hours: shift.startHour });
  let end = dayStart.plus({ hours: shift.endHour });

  // Overnight or 24-hour shift handling.
  if (shift.endHour <= shift.startHour) {
    end = end.plus({ days: 1 });
  }

  return { start, end };
}

function findShiftWindowFor(dt: DateTime, shifts: Shift[]): { shift: Shift; start: DateTime; end: DateTime } | null {
  const dayStart = dt.startOf("day");
  const candidateDays = [dayStart, dayStart.minus({ days: 1 })];

  for (const candidateDay of candidateDays) {
    const dow = luxonDowToSpecDow(candidateDay.weekday);
    for (const shift of shifts) {
      if (shift.dayOfWeek !== dow) continue;
      const window = shiftWindowForDay(candidateDay, shift);
      if (dt >= window.start && dt < window.end) {
        return { shift, start: window.start, end: window.end };
      }
    }
  }

  return null;
}

export function findShiftFor(dt: DateTime, shifts: Shift[]): Shift | null {
  const found = findShiftWindowFor(dt, shifts);
  return found ? found.shift : null;
}

export function shiftEnd(dt: DateTime, shifts: Shift[]): DateTime {
  const found = findShiftWindowFor(dt, shifts);
  if (!found) {
    // Caller should not call this unless inside a shift
    return dt;
  }
  return found.end;
}

export function nextShiftStartAtOrAfter(dt: DateTime, shifts: Shift[]): DateTime {
  // Scan forward with a hard cap to avoid infinite loops on bad shift configs.
  const MAX_DAYS = 366;
  let cursorDay = dt.startOf("day");

  for (let i = 0; i < MAX_DAYS; i++) {
    const dayStart = cursorDay;
    const dow = luxonDowToSpecDow(dayStart.weekday);

    const todays = shifts
      .filter((s) => s.dayOfWeek === dow)
      .sort((a, b) => a.startHour - b.startHour);

    for (const s of todays) {
      const start = dayStart.plus({ hours: s.startHour });
      if (start.toMillis() < dt.toMillis()) continue;
      return start;
    }

    cursorDay = dayStart.plus({ days: 1 });
  }

  throw new Error("No future shift start found within search horizon. Check shift configuration.");
}
