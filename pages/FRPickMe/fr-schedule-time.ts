/**
 * Pure helpers for Route Schedule tests: parse a saved schedule, expand it into
 * departures, read "now" in the org timezone and work out what Pick Me
 * availability should answer. No page, no network.
 *
 * Mirrors (read-only) TMSLive:
 * - libraries/Fr_Schedule_Rules.php expandWindow(): interval 0 = one departure
 *   at From; otherwise From, From + n, ... up to and INCLUDING To; To before
 *   From = the window runs past midnight (still the day it started on).
 * - models/Fr_Daywise_Model.php wantedTripsForSchedule(): "8" = every day, a
 *   row whose times all read "No Service" silences its weekdays, a Specific
 *   Date row runs on its date only.
 * - The rider API rules (docs/pickme-route-schedule-simulation/RIDER-PICKME-SETTINGS.md):
 *   a route with no trips is never refused; no departure left today = "No more
 *   trips on this route today" (L16, both settings); with "As per Route
 *   Schedule", before today's first departure = "Pick Me opens at h:mm A".
 */

export type ScheduleTime = { from: string; to: string; interval: number | string };

/** One saved row of route_schedules.schedule (the JSON metaData.schedules carries). */
export type ScheduleRow = {
  days: string;
  times: ScheduleTime[];
  dateMode?: string;
  date?: string;
  dateFrom?: string;
  dateTo?: string;
};

/** A live schedule as the Settings page holds it (metaData.schedules). */
export type LiveSchedule = { id: number; routeId: number; model: number; raw: string; rows: ScheduleRow[] };

export const NO_SERVICE = "No Service";
export const RUN_24_7 = "Run 24/7";
export const NO_SET_FREQUENCY = "No Set Frequency";
export const DAY_ORDER = [1, 2, 3, 4, 5, 6, 7] as const;
/** Weekday labels the schedule card uses (1 = Monday ... 7 = Sunday). */
export const CARD_DAY_LABELS = ["", "M", "T", "W", "Th", "F", "Sa", "Su"];
/** "No more trips" answer (L16) and the "opens at" prefix, as the rider API words them. */
export const L16_MESSAGE = "No more trips on this route today";
export const OPENS_AT_PREFIX = "Pick Me opens at ";

/** "06:00 AM", "6:00 pm", "18:00" or "18:00:00" as minutes after midnight; null for anything else. */
export function clockToMinutes(text: string): number | null {
  const value = (text || "").trim();
  const ampm = value.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (ampm) {
    const hour = Number(ampm[1]);
    const minute = Number(ampm[2]);
    if (hour < 1 || hour > 12 || minute > 59) return null;
    return (hour % 12) * 60 + minute + (ampm[3].toUpperCase() === "PM" ? 720 : 0);
  }
  const h24 = value.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (h24 && Number(h24[2]) < 60) return Number(h24[1]) * 60 + Number(h24[2]);
  return null;
}

/** Minutes after midnight in the form's own format, "hh:mm AM" ("06:05 PM"). */
export function formClock(minutes: number): string {
  const m = ((minutes % 1440) + 1440) % 1440;
  const hour12 = Math.floor(m / 60) % 12 || 12;
  return `${String(hour12).padStart(2, "0")}:${String(m % 60).padStart(2, "0")} ${m < 720 ? "AM" : "PM"}`;
}

/** Minutes after midnight the way the rider API prints them (moment "h:mm A", "6:05 PM"). */
export function riderClock(minutes: number): string {
  return formClock(minutes).replace(/^0/, "");
}

/** "8" or "1,3,5" as weekdays (1 = Monday ... 7 = Sunday). */
export function expandDays(days: string): number[] {
  const parts = String(days || "")
    .split(",")
    .map((d) => Number(d.trim()))
    .filter((d) => d >= 1 && d <= 8);
  return parts.includes(8) ? [...DAY_ORDER] : [...new Set(parts)].sort();
}

/** Departures of one time slot, in minutes after the start of its service day (may pass 1440). */
export function expandTime(time: ScheduleTime): number[] {
  const from = (time.from || "").trim();
  if (from === NO_SERVICE) return [];
  const start = from === RUN_24_7 ? 0 : clockToMinutes(from);
  if (start === null) return [];
  const to = (time.to || "").trim();
  const interval = /^(No Set Frequency|No Frequency)$/.test(to) ? 0 : Number(time.interval) || 0;
  if (interval <= 0) return [start];
  let end = from === RUN_24_7 ? 23 * 60 + 59 : clockToMinutes(to);
  if (end === null) return [];
  if (end < start) end += 1440;
  const out: number[] = [];
  for (let t = start; t <= end; t += interval) out.push(t);
  return out;
}

/** True when every slot of a row reads "No Service". */
export function rowIsAllNoService(row: ScheduleRow): boolean {
  return row.times.length > 0 && row.times.every((t) => (t.from || "").trim() === NO_SERVICE);
}

/** MM/DD/YYYY (the form's date format) as YYYY-MM-DD; null when malformed. */
export function usDateToIso(text: string | undefined): string | null {
  const match = (text || "").match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  return match ? `${match[3]}-${match[1]}-${match[2]}` : null;
}

/** YYYY-MM-DD as the form's MM/DD/YYYY. */
export function isoToUsDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${m}/${d}/${y}`;
}

/** ISO weekday (1 = Monday ... 7 = Sunday) of a YYYY-MM-DD date. */
export function isoWeekday(iso: string): number {
  const day = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

/** The calendar day after a YYYY-MM-DD date. */
export function nextIsoDate(iso: string): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

/**
 * Departures (minutes, sorted) a schedule produces on one service date:
 * plain weekly rows on that weekday (unless a weekly No Service row silences
 * it), Date Range rows inside their range, and Specific Date rows on their date.
 */
export function departuresOn(rows: ScheduleRow[], isoDate: string): number[] {
  const weekday = isoWeekday(isoDate);
  const silenced = new Set<number>();
  for (const row of rows) {
    if (!row.dateMode && rowIsAllNoService(row)) expandDays(row.days).forEach((d) => silenced.add(d));
  }
  const out = new Set<number>();
  for (const row of rows) {
    if (rowIsAllNoService(row) || row.dateMode === "no_service") continue;
    if (row.dateMode === "specific") {
      if (usDateToIso(row.date) !== isoDate) continue;
    } else if (row.dateMode === "range") {
      const from = usDateToIso(row.dateFrom);
      const to = usDateToIso(row.dateTo);
      if (!from || !to || isoDate < from || isoDate > to || silenced.has(weekday) || !expandDays(row.days).includes(weekday)) continue;
    } else if (silenced.has(weekday) || !expandDays(row.days).includes(weekday)) {
      continue;
    }
    row.times.forEach((t) => expandTime(t).forEach((m) => out.add(m)));
  }
  return [...out].sort((a, b) => a - b);
}

/** Departures per weekday of the plain weekly rows (what Trip Times shows as "weekly" trips). */
export function weeklyDepartures(rows: ScheduleRow[]): Record<number, number[]> {
  const weekly = rows.filter((r) => !r.dateMode);
  const silenced = new Set<number>();
  weekly.filter(rowIsAllNoService).forEach((r) => expandDays(r.days).forEach((d) => silenced.add(d)));
  const out: Record<number, number[]> = {};
  for (const day of DAY_ORDER) {
    const set = new Set<number>();
    if (!silenced.has(day)) {
      weekly
        .filter((r) => !rowIsAllNoService(r) && expandDays(r.days).includes(day))
        .forEach((r) => r.times.forEach((t) => expandTime(t).forEach((m) => set.add(m))));
    }
    out[day] = [...set].sort((a, b) => a - b);
  }
  return out;
}

/** True when the schedule produces at least one departure on some day. */
export function hasDepartures(rows: ScheduleRow[]): boolean {
  return rows.some((r) => !rowIsAllNoService(r) && r.times.some((t) => expandTime(t).length > 0));
}

/** "Now" in a timezone: ISO date, ISO weekday and minutes after midnight. */
export type OrgNow = { isoDate: string; weekday: number; minutes: number; epochSeconds: number; timeZone: string };

export function orgNow(epochSeconds: number, timeZone: string): OrgNow {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(epochSeconds * 1000));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const isoDate = `${get("year")}-${get("month")}-${get("day")}`;
  return { isoDate, weekday: isoWeekday(isoDate), minutes: Number(get("hour")) * 60 + Number(get("minute")), epochSeconds, timeZone };
}

export type ExpectedAvailability =
  | { certain: true; open: boolean; message: string; why: string }
  | { certain: false; why: string };

/**
 * What pickmeAvailability should answer for a route, given its live schedule
 * rows (null = no schedule), the availability setting and the org-time "now".
 * Returns `certain: false` within `toleranceMin` of a departure (the rider API
 * may count a trip leaving this minute either way) and near midnight /
 * overnight trips, which these rules don't model (plan SCH-045).
 */
export function expectedAvailability(
  rows: ScheduleRow[] | null,
  setting: string,
  now: OrgNow,
  toleranceMin = 3,
): ExpectedAvailability {
  if (!rows || !hasDepartures(rows)) return { certain: true, open: true, message: "", why: "no trips on the route: never refused" };
  const yesterday = departuresOn(rows, prevIsoDate(now.isoDate));
  if (yesterday.some((m) => m >= 1440)) return { certain: false, why: "yesterday has an overnight trip (not modelled)" };
  const today = departuresOn(rows, now.isoDate);
  if (today.some((m) => m >= 1440)) return { certain: false, why: "today has an overnight trip (not modelled)" };
  if (now.minutes < toleranceMin || now.minutes > 1440 - toleranceMin) return { certain: false, why: "too close to midnight" };
  const near = today.find((m) => Math.abs(m - now.minutes) <= toleranceMin);
  if (near !== undefined) return { certain: false, why: `a trip leaves at ${riderClock(near)}, within ${toleranceMin} min of now` };
  const ahead = today.filter((m) => m > now.minutes);
  if (ahead.length === 0) {
    return {
      certain: true,
      open: false,
      message: L16_MESSAGE,
      why: today.length ? `after today's last trip (${riderClock(today[today.length - 1])})` : "no trip today",
    };
  }
  if (setting === "schedule" && today[0] > now.minutes) {
    return { certain: true, open: false, message: `${OPENS_AT_PREFIX}${riderClock(today[0])}`, why: "before today's first trip, As per Route Schedule" };
  }
  return { certain: true, open: true, message: "", why: `a trip is still ahead today (${riderClock(ahead[0])})` };
}

function prevIsoDate(iso: string): string {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

/** Creation time (epoch ms) encoded in a ULID (fr_trips.uid): its first 10 Crockford base32 characters. */
export function ulidTime(uid: string): number | null {
  const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const head = (uid || "").toUpperCase().slice(0, 10);
  if (head.length !== 10) return null;
  let time = 0;
  for (const ch of head) {
    const value = alphabet.indexOf(ch);
    if (value < 0) return null;
    time = time * 32 + value;
  }
  return time;
}

/** Parse metaData.schedules entries. */
export function parseLiveSchedules(raw: { id: string | number; route_id: string | number; schedule: string; model?: string | number }[]): LiveSchedule[] {
  return raw.map((s) => {
    let rows: ScheduleRow[] = [];
    try {
      const parsed = JSON.parse(s.schedule);
      rows = Array.isArray(parsed) ? parsed : [];
    } catch {
      rows = [];
    }
    return { id: Number(s.id), routeId: Number(s.route_id), model: Number(s.model ?? 0), raw: s.schedule, rows };
  });
}

/**
 * The five cells (Days, Date, From, To, Shuttles Depart Every) the schedule
 * card prints for each time slot, the way settingmap.js updateScheduleCards()
 * and settings_routeschedule.php render them.
 */
export function expectedCardCells(rows: ScheduleRow[]): string[][] {
  const out: string[][] = [];
  for (const row of rows) {
    let daysLabel: string;
    let dateLabel = "-";
    if (row.dateMode === "specific") {
      daysLabel = "Specific Date";
      dateLabel = row.date || "-";
    } else {
      const days = String(row.days).split(",").map((d) => d.trim());
      daysLabel = days.includes("8") || days.length === 7 ? "Everyday" : days.map((d) => CARD_DAY_LABELS[Number(d)]).join(",");
      if (row.dateMode === "range") dateLabel = `${row.dateFrom || ""} - ${row.dateTo || ""}`;
    }
    row.times.forEach((t, i) => {
      const from = (t.from || "").trim();
      const noService = from === NO_SERVICE;
      const noEnd = noService || from === RUN_24_7;
      const to = noEnd ? "-" : t.to === "No Frequency" ? NO_SET_FREQUENCY : t.to;
      const every = noService ? "-" : Number(t.interval) === 0 ? NO_SET_FREQUENCY : `${Number(t.interval)} mins`;
      out.push([i === 0 ? daysLabel : "", i === 0 ? dateLabel : "", t.from, to, every]);
    });
  }
  return out;
}
