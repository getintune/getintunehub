import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TIME_ZONE } from "../core/config.js";
import type { Hub } from "../hub.js";

/**
 * Routines (2026-12-02: "find 1 hour to wash my hair every 5 days"; Motion can't repeat every N days). The Today page
 * shows when one is due; "Add to Motion" gives Motion a task with that day as the deadline (after she says Yes), and
 * Motion finds the free time. Kept on her Mac only.
 */
export interface Routine {
  id: string;
  name: string;
  everyDays: number;
  minutes: number;
  /** YYYY-MM-DD she last did it or handed it to Motion. */
  last?: string;
}
export interface RoutineView extends Routine {
  /** YYYY-MM-DD it's next due. */
  next: string;
  due: boolean;
}

const file = (hub: Hub) => path.join(hub.cfg.stateDir, "routines.json");
export const ymd = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: TIME_ZONE });
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export function readRoutines(hub: Hub): Routine[] {
  try {
    if (existsSync(file(hub))) return JSON.parse(readFileSync(file(hub), "utf8"));
  } catch {
    /* fall through */
  }
  return [{ id: "hair", name: "Wash hair", everyDays: 5, minutes: 60 }];
}
function save(hub: Hub, r: Routine[]) {
  mkdirSync(hub.cfg.stateDir, { recursive: true });
  writeFileSync(file(hub), JSON.stringify(r, null, 2));
}

export function routineViews(hub: Hub, now = new Date()): RoutineView[] {
  const today = ymd(now);
  return readRoutines(hub)
    .map((r) => {
      const next = r.last ? addDays(r.last, r.everyDays) : today;
      return { ...r, next, due: next <= today };
    })
    .sort((a, b) => a.next.localeCompare(b.next));
}

export function addRoutine(hub: Hub, name: string, everyDays: number, minutes: number): Routine[] {
  const n = name.replace(/\s+/g, " ").trim().slice(0, 100);
  if (!n) throw new Error("Give it a name, like Wash hair.");
  if (!(Number.isInteger(everyDays) && everyDays >= 1 && everyDays <= 365)) throw new Error("Every how many days? Type a number from 1 to 365.");
  if (!(Number.isInteger(minutes) && minutes >= 5 && minutes <= 600)) throw new Error("How long? Type minutes, from 5 to 600.");
  const r = [...readRoutines(hub), { id: randomBytes(4).toString("hex"), name: n, everyDays, minutes }];
  save(hub, r);
  return r;
}
export function removeRoutine(hub: Hub, id: string): Routine[] {
  const r = readRoutines(hub).filter((x) => x.id !== id);
  save(hub, r);
  return r;
}
/** Done (or handed to Motion) on this day: the next one is everyDays later. */
export function markRoutine(hub: Hub, id: string, now = new Date()): Routine[] {
  const r = readRoutines(hub).map((x) => (x.id === id ? { ...x, last: ymd(now) } : x));
  save(hub, r);
  return r;
}
