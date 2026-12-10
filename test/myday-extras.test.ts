import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/core/config.js";
import { makeHub } from "../src/hub.js";
import { addFive, briefLines, moveFive, readFive, removeFive, suggestions, tickFive } from "../src/workflows/five.js";
import { addIdea, readIdeas, removeIdea, splitDump } from "../src/workflows/ideas.js";
import { toAnswer } from "../src/workflows/toanswer.js";
import { weekDue, weekHandoffPrompt, weekPrompt } from "../src/workflows/week.js";

const hubIn = (env: Record<string, string> = { HUB_MODE: "mock" }) => makeHub(loadConfig(env, mkdtempSync(path.join(tmpdir(), "hub-extras-"))));
const at = (iso: string) => new Date(iso);

describe("My five for today", () => {
  it("holds five, moves ticked ones to Done, and lets her untick when there's room", () => {
    const hub = hubIn(), now = at("2026-12-02T16:00:00Z");
    for (const t of ["one", "two", "three", "four", "five"]) addFive(hub, t, now);
    expect(() => addFive(hub, "six", now)).toThrow(/All five spots are full/);
    const id = readFive(hub, now).items[0].id;
    tickFive(hub, id, true, now);
    expect(readFive(hub, now).items.at(-1)).toMatchObject({ text: "one" });
    addFive(hub, "six", now);
    expect(() => tickFive(hub, id, false, now)).toThrow(/full/);
    removeFive(hub, readFive(hub, now).items.find((i) => i.text === "six")!.id, now);
    tickFive(hub, id, false, now);
    expect(readFive(hub, now).items.filter((i) => !i.done).map((i) => i.text)).toEqual(["two", "three", "four", "five", "one"]);
    moveFive(hub, id, -1, now);
    expect(readFive(hub, now).items.map((i) => i.text).slice(3)).toEqual(["one", "five"]);
  });

  it("starts a new day with yesterday's open ones and without yesterday's done ones", () => {
    const hub = hubIn(), mon = at("2026-12-02T16:00:00Z"), tue = at("2026-12-03T16:00:00Z");
    addFive(hub, "carry me", mon);
    const d = addFive(hub, "finished", mon);
    tickFive(hub, d.items[1].id, true, mon);
    expect(readFive(hub, tue).items.map((i) => i.text)).toEqual(["carry me"]);
  });

  it("suggests the brief's lines first, without the app's button codes, and nothing already in", () => {
    expect(briefLines("**Do in this order**\n1. Tom: send details {go:c2}\n2. Reply to Kristin {email:abc123}\nOther text")).toEqual(["Tom: send details", "Reply to Kristin"]);
    const hub = hubIn(), now = at("2026-12-02T16:00:00Z");
    addFive(hub, "Reply to Kristin", now);
    expect(suggestions(readFive(hub, now), [["Reply to Kristin", "Tom: send details"], ["Tom: send details", "Call Jess"]])).toEqual(["Tom: send details", "Call Jess"]);
  });
});

describe("Ideas & brain dump", () => {
  it("splits a brain dump into separate things", () => {
    expect(splitDump("- call Jess\n- send the invoice; book dentist. Ask Frankie about the reel and then email Kris")).toEqual(["call Jess", "send the invoice", "book dentist", "Ask Frankie about the reel", "email Kris"]);
  });
  it("saves and deletes ideas, newest first", () => {
    const hub = hubIn();
    addIdea(hub, "first");
    const [newest] = addIdea(hub, "second");
    expect(readIdeas(hub).map((i) => i.text)).toEqual(["second", "first"]);
    removeIdea(hub, newest.id);
    expect(readIdeas(hub).map((i) => i.text)).toEqual(["first"]);
    expect(() => addIdea(hub, "  ")).toThrow();
  });
});

describe("To answer", () => {
  it("lists unread mail from people, leaving out Grow, automatic mail, info@ and her own", async () => {
    const hub = hubIn();
    const now = at("2026-12-02T16:00:00Z");
    const msg = (id: string, from: string, subject: string, unread = true, mailbox = "marlys@getintunemusictherapy.com") => ({ id, mailbox, from: { name: from.split("@")[0], address: from }, to: [], subject, receivedAt: "2026-12-01T15:00:00Z", preview: "", unread, webLink: `https://outlook/${id}` });
    const asked: string[] = [];
    (hub as any).outlook = {
      kind: "microsoft", connected: () => true, mailboxes: () => ["info@getintunemusictherapy.com", "marlys@getintunemusictherapy.com"],
      list: async (o: { mailbox: string }) => (asked.push(o.mailbox), [msg("a", "priya@example.com", "Coaching question"), msg("b", "no-reply@wix.com", "New order"), msg("c", "info@growtherapy.com", "New message"), msg("d", "tom@example.com", "Thanks", false), msg("e", "marlys@getintunemusictherapy.com", "Note to self")]),
    };
    (hub as any).gmail = { kind: "google", search: async () => [{ id: "g1", from: "Jess Example <jess@example.com>", subject: "Lunch?", date: "2026-12-01T18:00:00Z", snippet: "", messageCount: 1 }, { id: "g2", from: "Shop <news@shop.example>", subject: "Weekly newsletter", date: "2026-12-01T18:00:00Z", snippet: "", messageCount: 1 }] };
    const r = await toAnswer(hub, now);
    expect(asked).toEqual(["marlys@getintunemusictherapy.com"]);
    expect(r.items.map((x) => `${x.source}: ${x.from}`)).toEqual(["Gmail: Jess Example", "Work email: priya"]);
  });
});

describe("Week ahead", () => {
  it("is due from Sunday 6 PM to Monday noon (her time), once", () => {
    expect(weekDue(at("2026-12-06T23:30:00Z"), undefined)).toBe(false); // Sun 4:30 PM MT
    expect(weekDue(at("2026-12-07T01:30:00Z"), undefined)).toBe(true); // Sun 6:30 PM MT
    expect(weekDue(at("2026-12-07T01:30:00Z"), "2026-12-07T01:05:00Z")).toBe(false); // already ran this Sunday
    expect(weekDue(at("2026-12-07T16:00:00Z"), "2026-11-30T01:10:00Z")).toBe(true); // Mon 9 AM, last ran a week ago
    expect(weekDue(at("2026-12-07T20:00:00Z"), undefined)).toBe(false); // Mon 1 PM
  });
  it("keeps client sessions private in what goes to Gemini or Claude", async () => {
    const hub = hubIn();
    (hub as any).calendar = { connected: () => true, calendars: async () => [{ id: "primary", primary: true }], events: async () => [{ id: "1", calendarId: "primary", title: "J.R. intake (secret)", start: "2026-12-03T17:00:00Z", end: "2026-12-03T18:00:00Z", private: true }, { id: "2", calendarId: "primary", title: "Dentist", start: "2026-12-04T17:00:00Z", end: "2026-12-04T18:00:00Z" }] };
    for (const p of [await weekPrompt(hub), await weekHandoffPrompt(hub)]) {
      expect(p).toContain("Client session (details private)");
      expect(p).toContain("Dentist");
      expect(p).not.toContain("secret");
      expect(p).toContain("The 3 most important things");
    }
  });
});

describe("Dashboard numbers she types", () => {
  it("shows her number for a list until she clears it", async () => {
    const { listCounts, setTileCount } = await import("../src/workflows/needs.js");
    const hub = hubIn();
    setTileCount(hub, "therapy", 8);
    setTileCount(hub, "supervision", 4);
    const l = listCounts(hub).lists;
    expect(l.find((x) => x.id === "therapy")?.manual).toBe(8);
    expect(l.find((x) => x.id === "supervision")?.manual).toBe(4);
    setTileCount(hub, "therapy", null);
    expect(listCounts(hub).lists.find((x) => x.id === "therapy")?.manual).toBeUndefined();
    expect(() => setTileCount(hub, "therapy", 2.5)).toThrow(/whole number/);
    expect(() => setTileCount(hub, "nope", 1)).toThrow(/isn't one of your lists/);
  });
});

describe("Routines", () => {
  it("starts with washing hair every 5 days, due now, then next due 5 days after it's done", async () => {
    const { addRoutine, markRoutine, removeRoutine, routineViews } = await import("../src/workflows/routines.js");
    const hub = hubIn();
    const mon = at("2026-12-02T16:00:00Z");
    expect(routineViews(hub, mon).find((r) => r.id === "hair")).toEqual({ id: "hair", name: "Wash hair", everyDays: 5, minutes: 60, next: "2026-12-02", due: true });
    markRoutine(hub, "hair", mon);
    expect(routineViews(hub, mon).find((r) => r.id === "hair")).toMatchObject({ next: "2026-12-07", due: false });
    expect(routineViews(hub, at("2026-12-07T16:00:00Z")).find((r) => r.id === "hair")!.due).toBe(true);
    markRoutine(hub, "hair", mon, 1); // done yesterday
    expect(routineViews(hub, mon).find((r) => r.id === "hair")).toMatchObject({ last: "2026-12-01", next: "2026-12-06" });
    addRoutine(hub, "Water plants", 3, 15);
    expect(routineViews(hub, mon).map((r) => r.name)).toContain("Water plants");
    expect(() => addRoutine(hub, "x", 0, 15)).toThrow(/how many days/);
    removeRoutine(hub, "hair");
    expect(routineViews(hub, mon).map((r) => r.id)).not.toContain("hair");
  });

  it("adds the Fullscript and Clear Water checks once, even where routines already exist, and keeps removed ones gone", async () => {
    const { removeRoutine, routineViews, setEvery } = await import("../src/workflows/routines.js");
    const { writeFileSync, mkdirSync } = await import("node:fs");
    const hub = hubIn();
    mkdirSync(hub.cfg.stateDir, { recursive: true });
    writeFileSync(path.join(hub.cfg.stateDir, "routines.json"), JSON.stringify([{ id: "hair", name: "Wash hair", everyDays: 5, minutes: 60, last: "2026-12-01" }]));
    const ids = routineViews(hub).map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(["hair", "fullscript", "clearwater"]));
    expect(routineViews(hub).find((r) => r.id === "fullscript")?.link).toMatch(/^https:\/\/fullscript\.com/);
    expect(routineViews(hub).find((r) => r.id === "clearwater")).toMatchObject({ name: expect.stringContaining("Clean Simple Eats"), link: "https://cleansimpleeats.com/account" });
    setEvery(hub, "clearwater", 14);
    expect(routineViews(hub).find((r) => r.id === "clearwater")?.everyDays).toBe(14);
    removeRoutine(hub, "clearwater");
    expect(routineViews(hub).map((r) => r.id)).not.toContain("clearwater");
    expect(routineViews(hub).find((r) => r.id === "hair")?.last).toBe("2026-12-01");
  });
});

describe("Reminders on ideas", () => {
  it("brings an idea back on its day, first in My five's suggestions", async () => {
    const { addIdea, dueIdeas, readIdeas, setRemind } = await import("../src/workflows/ideas.js");
    const hub = hubIn();
    const [idea] = addIdea(hub, "Ask Kris about a January workshop");
    setRemind(hub, idea.id, "2026-12-11");
    expect(dueIdeas(hub, at("2026-12-10T18:00:00Z"))).toEqual([]);
    expect(dueIdeas(hub, at("2026-12-11T18:00:00Z")).map((i) => i.text)).toEqual(["Ask Kris about a January workshop"]);
    expect(dueIdeas(hub, at("2026-12-13T18:00:00Z")).length).toBe(1); // still there until she deals with it
    setRemind(hub, idea.id, null);
    expect(readIdeas(hub)[0].remind).toBeUndefined();
    expect(() => setRemind(hub, idea.id, "tomorrow")).toThrow(/Pick a day/);
    const d = readFive(hub);
    expect(suggestions(d, [["Ask Kris about a January workshop"], ["From the brief"]])[0]).toBe("Ask Kris about a January workshop");
  });
});
