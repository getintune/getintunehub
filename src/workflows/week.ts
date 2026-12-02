import { TIME_ZONE } from "../core/config.js";
import type { Hub } from "../hub.js";
import { needs } from "./needs.js";

/**
 * Weekly reset (her pick, 2026-12-02): the week ahead (appointments, deadlines, the 3 most important things). A button
 * on the Brief page any time; on its own on Sunday at 6 PM only if she switches it on (off to start, like the
 * morning brief). Client sessions go to Gemini only as "Client session (details private)".
 */

/** Sunday 6 PM (her time) to Monday noon, if it hasn't run since this Sunday 6 PM. */
export function weekDue(now: Date, lastStartedAt: string | undefined): boolean {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, weekday: "short", hour: "numeric", hourCycle: "h23" }).formatToParts(now).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour), dow = parts.weekday;
  const inWindow = (dow === "Sun" && hour >= 18) || (dow === "Mon" && hour < 12);
  if (!inWindow) return false;
  const hoursSinceSun6 = dow === "Sun" ? hour - 18 : 6 + hour;
  const sun6 = now.getTime() - hoursSinceSun6 * 3600e3 - now.getMinutes() * 60e3 - now.getSeconds() * 1e3;
  return !lastStartedAt || Date.parse(lastStartedAt) < sun6 - 60e3;
}

const day = (iso: string) => new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: TIME_ZONE });
const hm = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TIME_ZONE });

/** What the app knows about the next 7 days: her own calendar (client sessions kept private), Motion deadlines, her lists. */
export async function weekFacts(hub: Hub, now = new Date()): Promise<string> {
  const lines: string[] = [];
  const d0 = new Date(now), d1 = new Date(now);
  d0.setHours(0, 0, 0, 0);
  d1.setDate(d1.getDate() + 7);
  d1.setHours(0, 0, 0, 0);
  if (hub.calendar.connected()) {
    const cals = await hub.calendar.calendars().catch(() => []);
    const mine = new Set(["primary", ...cals.filter((c) => c.primary).map((c) => c.id)]);
    const ev = (await hub.calendar.events({ start: d0.toISOString(), end: d1.toISOString() }).catch(() => []))
      .filter((e) => mine.has(e.calendarId) && e.myResponse !== "declined")
      .sort((a, b) => a.start.localeCompare(b.start));
    lines.push("My calendar for the next 7 days (my own calendar only):", ...(ev.length ? ev.map((e) => `- ${day(e.start)} ${e.allDay ? "all day" : hm(e.start)}: ${e.private ? "Client session (details private)" : `${e.title}${e.location ? ` @ ${e.location}` : ""}`}`) : ["- nothing booked"]));
  } else lines.push("My calendar: not connected.");
  try {
    const end = d1.toLocaleDateString("en-CA", { timeZone: TIME_ZONE });
    const ts = (await hub.motion.tasks()).filter((t) => !t.completed && t.mine && t.dueDate && t.dueDate.slice(0, 10) < end).sort((a, b) => a.dueDate!.localeCompare(b.dueDate!));
    lines.push("", "My Motion deadlines this week (Motion schedules them; don't move them):", ...(ts.length ? ts.map((t) => `- ${day(t.dueDate!.slice(0, 10))}: ${t.name}`) : ["- none"]));
  } catch {
    lines.push("", "Motion: not connected.");
  }
  const n = needs(hub, now);
  lines.push("", "From my lists, what needs me (therapy clients by initials only):", ...(n.length ? n.slice(0, 25).map((x) => `- ${x.name} (${x.list}): ${x.title}${x.kind === "next" ? (x.days > 0 ? `, ${x.days} days overdue` : ", due") : `, waiting ${x.days} days`}`) : ["- nothing"]));
  return lines.join("\n");
}

const SHAPE = `Write my week ahead in this shape, in markdown, and nothing else:
**This week at a glance:** one or two sentences (how full the week is, the one thing that matters most).

**The 3 most important things**
1. One line each.

**Day by day:** one short line per day with what's booked or due (skip empty days).

**Deadlines:** one line each (skip if none).`;

/** For Gemini (in the app). */
export async function weekPrompt(hub: Hub, now = new Date()): Promise<string> {
  return `Plan my week ahead. Here is what the app knows:\n\n${await weekFacts(hub, now)}\n\nRules: use only what's above (and my email, if something looks like it needs me this week). Therapy clients are initials only; nothing clinical. Every line is something I do. Don't draft or send any email.\n\n${SHAPE}`;
}

/** For her own Claude app ("Plan my week in Claude"). */
export async function weekHandoffPrompt(hub: Hub, now = new Date()): Promise<string> {
  return `I'm ${hub.cfg.profile.owner} (${hub.cfg.profile.business}). Today is ${day(now.toISOString())}. Please give me my week ahead.\n\n${await weekFacts(hub, now)}\n\nAlso check my calendar for the next 7 days and my email for anything due this week. Rules: don't send anything (drafts only). Therapy clients are confidential: don't name them or put anything about them in emails.\n\n${SHAPE}`;
}
