import type { Page } from "@playwright/test";

/**
 * A made-up day for the Timeline and By stop boards (Phase 14).
 *
 * The boards are drawn in the browser from the JSON in #olBoardData
 * (ondemand-listview-board.js). Tests replace that JSON in their own page with
 * rides built around "now", so every board state shows on the shared org,
 * where most days have no assigned or in-progress ride. Nothing is sent: the
 * rides, drivers and ids are fake (ids 91000xx / 92000xx), the stops are the
 * org's own. No phone numbers.
 *
 * The List view re-reads the page every 30 s and on socket events, and that
 * replaces #olBoardData; `holdListRefresh` stops those re-reads for the test.
 */

export type BoardRide = {
  id: number;
  tab: "new" | "progress" | "completed";
  name: string;
  n: number;
  ada: boolean;
  t: number;
  pu: string;
  dr: string;
  drv: number;
  vin: string;
  trip: number;
  eta: number;
  picked: number;
  ended: number;
  room: string;
  fl: string;
  note: string;
  ph: string;
  key: string;
  st: string;
  cls: string;
  q: string;
};

export type BoardDriver = { id: number; name: string; veh: string; vin: string; cap: number };

export type BoardData = {
  off: number;
  today: string;
  future: boolean;
  hours: number;
  stops: Record<string, string>;
  listed: string[];
  drivers: BoardDriver[];
  rides: BoardRide[];
  trips: unknown[];
  cap: number;
};

/** The made-up drivers. Echo has no rides (folded away); Charlie has no shuttle. */
export const DRV = {
  alpha: { id: 9200001, name: "QA Board Alpha", veh: "QA Shuttle 1", vin: "qa1", cap: 4 },
  bravo: { id: 9200002, name: "QA Board Bravo", veh: "QA Shuttle 2", vin: "qa2", cap: 10 },
  charlie: { id: 9200003, name: "QA Board Charlie", veh: "", vin: "", cap: 0 },
  delta: { id: 9200004, name: "QA Board Delta", veh: "QA Shuttle 4", vin: "qa4", cap: 6 },
  echo: { id: 9200005, name: "QA Board Echo", veh: "QA Shuttle 5", vin: "qa5", cap: 6 },
  foxtrot: { id: 9200006, name: "QA Board Foxtrot", veh: "QA Shuttle 6", vin: "qa6", cap: 8 },
} as const;

/** The org's data as the server put it in this page. */
export async function readBoardData(page: Page): Promise<BoardData> {
  return page.evaluate(() => JSON.parse(document.getElementById("olBoardData")?.textContent || "{}"));
}

/** Two of the org's listed stops, by id and name (first both-ways pair the board knows). */
export function twoStops(D: BoardData): { a: string; b: string; aName: string; bName: string } {
  const ids = (D.listed || []).filter((id) => D.stops[id]);
  if (ids.length < 2) throw new Error("The org needs two listed stops for the board tests");
  return { a: ids[0], b: ids[1], aName: D.stops[ids[0]], bName: D.stops[ids[1]] };
}

function ride(over: Partial<BoardRide> & Pick<BoardRide, "id" | "tab" | "name" | "n" | "t" | "pu" | "dr" | "key" | "st" | "cls">, D: BoardData): BoardRide {
  const r: BoardRide = {
    ada: false, drv: 0, vin: "", trip: 0, eta: 0, picked: 0, ended: 0, room: "", fl: "", note: "", ph: "", q: "",
    ...over,
  };
  const driver = Object.values(DRV).find((d) => d.id === r.drv);
  r.q = `${r.name} ${driver?.name ?? ""} ${D.stops[r.pu] ?? ""} ${D.stops[r.dr] ?? ""}`.toLowerCase();
  return r;
}

/**
 * The full day, at `now` (unix seconds):
 * - Ann (2) and Ben (1): New Requests, 10 and 3 min ago: one "Not assigned" block of 2 rides, Ann running late.
 * - Cara (4): Alpha's, picked up 5 min ago, drop-off in 15 min: On trip, Alpha's 4 seats full.
 * - Dan (1): Bravo's, requested 2 min ago, not picked up: Next.
 * - Eve (1): Charlie's (no shuttle): Needs shuttle.
 * - Gus (2): Delta's, done 2 h ago: Done.
 * - Fay (2): Foxtrot's, requested 45 min ago, trip not started: Very late, in "Needs attention".
 * - Hal (5): canceled (Completed tab): on no board.
 * - Echo: no rides.
 */
export function fullDay(D: BoardData, now: number): BoardData {
  const { a, b } = twoStops(D);
  const m = (min: number) => now + min * 60;
  const rides = [
    ride({ id: 9100001, tab: "new", name: "QA Board Ann", n: 2, t: m(-10), pu: a, dr: b, key: "assign_now", st: "Assign now", cls: "ol-st-warn" }, D),
    ride({ id: 9100002, tab: "new", name: "QA Board Ben", n: 1, t: m(-3), pu: b, dr: a, key: "assign_now", st: "Assign now", cls: "ol-st-info" }, D),
    ride({ id: 9100003, tab: "progress", name: "QA Board Cara", n: 4, t: m(-12), pu: a, dr: b, drv: DRV.alpha.id, vin: DRV.alpha.vin, picked: m(-5), eta: m(15), key: "on_trip", st: "Heading to Dropoff", cls: "ol-st-down" }, D),
    ride({ id: 9100004, tab: "progress", name: "QA Board Dan", n: 1, t: m(-2), pu: b, dr: a, drv: DRV.bravo.id, vin: DRV.bravo.vin, key: "waiting_driver", st: "Waiting on driver", cls: "ol-st-waiting" }, D),
    ride({ id: 9100005, tab: "progress", name: "QA Board Eve", n: 1, t: m(-1), pu: a, dr: b, drv: DRV.charlie.id, key: "waiting_driver", st: "Waiting on driver", cls: "ol-st-waiting" }, D),
    ride({ id: 9100006, tab: "completed", name: "QA Board Gus", n: 2, t: m(-150), pu: b, dr: a, drv: DRV.delta.id, vin: DRV.delta.vin, picked: m(-140), ended: m(-120), key: "completed", st: "Completed", cls: "ol-st-done" }, D),
    ride({ id: 9100007, tab: "progress", name: "QA Board Fay", n: 2, t: m(-45), pu: a, dr: b, drv: DRV.foxtrot.id, vin: DRV.foxtrot.vin, key: "not_started", st: "Trip not started", cls: "ol-st-alert" }, D),
    ride({ id: 9100008, tab: "completed", name: "QA Board Hal", n: 5, t: m(-60), pu: a, dr: b, key: "cancelled", st: "Canceled", cls: "ol-st-canceled" }, D),
  ];
  return { ...D, drivers: Object.values(DRV).map((d) => ({ ...d })), rides, trips: [] };
}

/** Only rides that have a driver (nobody waits). */
export function everyoneAssigned(D: BoardData, now: number): BoardData {
  const day = fullDay(D, now);
  return { ...day, rides: day.rides.filter((r) => r.tab !== "new") };
}

/** No rides at all (drivers still listed). */
export function emptyDay(D: BoardData): BoardData {
  return { ...D, drivers: Object.values(DRV).map((d) => ({ ...d })), rides: [], trips: [] };
}

/**
 * Stop the List view's re-reads of the page (every 30 s and on socket events),
 * which would replace the made-up data. Only the page's own address, fetched by
 * script, is held; nothing else changes.
 */
export async function holdListRefresh(page: Page): Promise<void> {
  const path = new URL(page.url()).pathname;
  await page.route(
    (url) => url.pathname === path,
    (route) => (["xhr", "fetch"].includes(route.request().resourceType()) ? route.abort() : route.fallback())
  );
}

/** Put a day in the page and redraw the board that is open. */
export async function showBoardData(page: Page, D: BoardData): Promise<void> {
  await page.evaluate((json) => {
    const el = document.getElementById("olBoardData");
    if (!el) throw new Error("#olBoardData is not on the page");
    el.textContent = json;
    (window as unknown as { OdBoard?: { redraw(): void } }).OdBoard?.redraw();
  }, JSON.stringify(D));
}

/** "4:25 AM" in the org's time (the boards' clock). */
export function orgTime(ts: number, off: number): string {
  const d = new Date((ts + off) * 1000);
  const h = d.getUTCHours();
  return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** The start of the 24 h window the ASAP boards show: now - 24 h, back to the hour in org time. */
export function windowStart(now: number, D: BoardData): number {
  const b = now - (D.hours || 24) * 3600;
  return b - (((b + (D.off || 0)) % 3600) + 3600) % 3600;
}

export function orgWeekday(ts: number, off: number): string {
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date((ts + off) * 1000).getUTCDay()];
}
