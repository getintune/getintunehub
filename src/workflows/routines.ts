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
  /** A page to open for it (e.g. where to skip a subscription order). */
  link?: string;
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

/**
 * The ones she asked for. Each shows up once (also on a Mac that already has routines) unless she removed it.
 * 2026-12-03: check the Fullscript and Clear Water subscriptions before they ship, and skip what she doesn't need.
 */
export const STARTERS: Routine[] = [
  { id: "hair", name: "Wash hair", everyDays: 5, minutes: 60 },
  { id: "fullscript", name: "Check Fullscript order (skip if not needed)", everyDays: 28, minutes: 10, link: "https://fullscript.com/login" },
  // Clean Simple Eats' Clear Protein Water (she sent a photo of the can, 2026-12-03).
  { id: "clearwater", name: "Check Clean Simple Eats protein water order (skip if not needed)", everyDays: 28, minutes: 10, link: "https://cleansimpleeats.com/account" },
];
interface Stored {
  routines: Routine[];
  /** Starter ids she removed, so they don't come back. */
  removed: string[];
}
function load(hub: Hub): Stored {
  let s: Stored = { routines: [], removed: [] };
  try {
    if (existsSync(file(hub))) {
      const raw = JSON.parse(readFileSync(file(hub), "utf8"));
      // Before 2026-12-03 the file was just the list.
      s = Array.isArray(raw) ? { routines: raw, removed: [] } : { routines: raw.routines ?? [], removed: raw.removed ?? [] };
    }
  } catch {
    /* start over */
  }
  for (const st of STARTERS) if (!s.routines.some((r) => r.id === st.id) && !s.removed.includes(st.id)) s.routines.push({ ...st });
  // Starters saved before their name or link was known get them now (she can still change how often).
  for (const r of s.routines) {
    const st = STARTERS.find((x) => x.id === r.id);
    if (st && r.id === "clearwater" && r.name === "Check Clear Water delivery (skip if not needed)") r.name = st.name;
    if (st && st.link && !r.link) r.link = st.link;
  }
  return s;
}
export function readRoutines(hub: Hub): Routine[] {
  return load(hub).routines;
}
function save(hub: Hub, r: Routine[], removed = load(hub).removed) {
  mkdirSync(hub.cfg.stateDir, { recursive: true });
  writeFileSync(file(hub), JSON.stringify({ routines: r, removed }, null, 2));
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
  const s = load(hub);
  const r = s.routines.filter((x) => x.id !== id);
  save(hub, r, STARTERS.some((x) => x.id === id) ? [...new Set([...s.removed, id])] : s.removed);
  return r;
}
/** Done (or handed to Motion) on this day, or `daysAgo` days before ("Done yesterday"): the next one is everyDays later. */
export function markRoutine(hub: Hub, id: string, now = new Date(), daysAgo = 0): Routine[] {
  const day = addDays(ymd(now), -Math.max(0, Math.min(30, Math.floor(daysAgo))));
  const r = readRoutines(hub).map((x) => (x.id === id ? { ...x, last: day } : x));
  save(hub, r);
  return r;
}
/** Change how often (her ✎). */
export function setEvery(hub: Hub, id: string, everyDays: number): Routine[] {
  if (!(Number.isInteger(everyDays) && everyDays >= 1 && everyDays <= 365)) throw new Error("Every how many days? Type a number from 1 to 365.");
  const r = readRoutines(hub).map((x) => (x.id === id ? { ...x, everyDays } : x));
  save(hub, r);
  return r;
}
