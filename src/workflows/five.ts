import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TIME_ZONE } from "../core/config.js";
import type { Hub } from "../hub.js";

/**
 * "My five for today" (her pick, 2026-12-02, from Candy Kemp's dashboard): five spots for what matters today. Tick one
 * and it moves to Done today, leaving room for the next; untick to put it back. Unticked ones carry over to tomorrow.
 * Kept on her Mac only.
 */
export const SPOTS = 5;
export interface FiveItem {
  id: string;
  text: string;
  /** When she ticked it (ISO); absent while it's open. */
  done?: string;
}
export interface FiveDay {
  date: string;
  items: FiveItem[];
}

const file = (hub: Hub) => path.join(hub.cfg.stateDir, "five.json");
export const dayOf = (now: Date) => now.toLocaleDateString("en-CA", { timeZone: TIME_ZONE });

export function readFive(hub: Hub, now = new Date()): FiveDay {
  let d: FiveDay = { date: dayOf(now), items: [] };
  try {
    if (existsSync(file(hub))) d = JSON.parse(readFileSync(file(hub), "utf8"));
  } catch {
    /* start fresh */
  }
  // A new day: yesterday's done ones go, the open ones carry over.
  if (d.date !== dayOf(now)) d = { date: dayOf(now), items: d.items.filter((i) => !i.done) };
  return d;
}
function save(hub: Hub, d: FiveDay) {
  mkdirSync(hub.cfg.stateDir, { recursive: true });
  writeFileSync(file(hub), JSON.stringify(d, null, 2));
}
const open = (d: FiveDay) => d.items.filter((i) => !i.done);

export function addFive(hub: Hub, text: string, now = new Date()): FiveDay {
  const t = text.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!t) throw new Error("Type something first.");
  const d = readFive(hub, now);
  if (open(d).length >= SPOTS) throw new Error("All five spots are full. Tick one off or remove one first.");
  if (open(d).some((i) => i.text.toLowerCase() === t.toLowerCase())) throw new Error("That's already in your five.");
  d.items.push({ id: randomBytes(4).toString("hex"), text: t });
  save(hub, d);
  return d;
}

export function tickFive(hub: Hub, id: string, done: boolean, now = new Date()): FiveDay {
  const d = readFive(hub, now);
  const it = d.items.find((i) => i.id === id);
  if (!it) throw new Error("That one isn't on your list any more.");
  if (!done && it.done && open(d).length >= SPOTS) throw new Error("All five spots are full. Tick one off or remove one to put this back.");
  if (done) it.done = now.toISOString();
  else delete it.done;
  // Done ones go to the end (newest last), open ones keep their order.
  d.items = [...open(d), ...d.items.filter((i) => i.done).sort((a, b) => a.done!.localeCompare(b.done!))];
  save(hub, d);
  return d;
}

export function removeFive(hub: Hub, id: string, now = new Date()): FiveDay {
  const d = readFive(hub, now);
  d.items = d.items.filter((i) => i.id !== id);
  save(hub, d);
  return d;
}

/** Up or down one place among the open ones. */
export function moveFive(hub: Hub, id: string, dir: -1 | 1, now = new Date()): FiveDay {
  const d = readFive(hub, now);
  const o = open(d), i = o.findIndex((x) => x.id === id), j = i + dir;
  if (i >= 0 && j >= 0 && j < o.length) [o[i], o[j]] = [o[j], o[i]];
  d.items = [...o, ...d.items.filter((x) => x.done)];
  save(hub, d);
  return d;
}

/** The numbered lines of today's brief ("Do in this order"), without the app's button codes. */
export function briefLines(text: string): string[] {
  return text
    .split("\n")
    .map((l) => l.match(/^\s*\d+[.)]\s+(.+)$/)?.[1] ?? "")
    .map((l) => l.replace(/\s*\{(go|email):[^}]*\}/g, "").replace(/\*\*/g, "").trim())
    .filter(Boolean);
}

/** Things to tap into a spot: today's brief first, then her lists, then Motion today. No repeats, nothing already in. */
export function suggestions(d: FiveDay, sources: string[][], max = 8): string[] {
  const have = new Set(open(d).map((i) => i.text.toLowerCase()));
  const out: string[] = [];
  for (const s of sources.flat()) {
    const t = s.replace(/\s+/g, " ").trim().slice(0, 200);
    if (t && !have.has(t.toLowerCase()) && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
    if (out.length >= max) break;
  }
  return out;
}
