import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Hub } from "../hub.js";
import type { WorkMessage } from "../connectors/outlook/index.js";
import { pdfLines } from "../core/pdftext.js";
import { billedDates, check, parseHoursTab, parseReconTab, reconFor, sameName, type HoursPeriod, type ReconSlot } from "./siteinvoices.js";

/**
 * Phase 2 of site invoices: the subs' own invoices. Each sub emails a PDF invoice to info@. For a billing period, the
 * app finds each sub's PDF in info@ (only emails from senders who match a sub in Sub Recon: never Grow or client mail),
 * reads it on this computer with pdf.js, and compares its total, hours and dates with the sessions ticked TRUE in
 * Sub Recon. Nothing goes to Gemini or any AI, and nothing is sent or changed in Outlook.
 *
 * Only numbers and dates read from each PDF are kept (.hub/sub-invoices.json), so a PDF isn't downloaded twice.
 */

export interface ReadInvoice {
  total: number | null;
  hours: number | null;
  /** Session dates found on the invoice (YYYY-MM-DD). */
  dates: string[];
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const addDays = (key: string, n: number) => {
  const d = new Date(key + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const money = (s: string) => parseFloat(s.replace(/[$,\s]/g, ""));
const round2 = (n: number) => Math.round(n * 100) / 100;
/** Lines that state the invoice's own dates, not a session's. */
const NOT_A_SESSION = /invoice|due|issue|billed|period|statement|date\s*:|through|thru|pay\s*by/i;
const TOTAL = /amount\s*due|balance\s*due|total\s*due|total\s*amount|grand\s*total|^\s*total\b|\btotal\s*:/i;

/** Reads the total, hours and session dates from an invoice's text lines. Years left off are taken from the period. */
export function readInvoice(lines: string[], period: { from: string; to: string }): ReadInvoice {
  const year = (m: number, d: number, y?: string) => {
    if (y) return `${y.length === 2 ? "20" + y : y}-${pad(m)}-${pad(d)}`;
    const ty = +period.to.slice(0, 4);
    const k = `${ty}-${pad(m)}-${pad(d)}`;
    return k > addDays(period.to, 45) ? `${ty - 1}-${pad(m)}-${pad(d)}` : k;
  };
  const datesIn = (l: string) => {
    const out: string[] = [];
    for (const m of l.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/g)) if (+m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) out.push(year(+m[1], +m[2], m[3]));
    for (const m of l.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?\b/gi)) out.push(year(MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2], m[3]));
    return out;
  };
  const dates = new Set<string>();
  let hoursSum = 0, hoursSeen = false, total: number | null = null, totalHours: number | null = null;
  for (const l of lines) {
    const th = l.match(/total\s*hours?\s*:?\s*([\d.]+)/i);
    if (th) totalHours = parseFloat(th[1]);
    if (TOTAL.test(l) && !/sub\s*-?\s*total|total\s*hours?/i.test(l)) {
      // "$2,565.00", "$450", "675.00": a $ sign or cents marks an amount (not "Invoice #14").
      const amts = [...l.matchAll(/\$\s*(\d[\d,]*(?:\.\d{2})?)|(\d[\d,]*\.\d{2})\b/g)].map((m) => money(m[1] ?? m[2]));
      if (amts.length) total = amts[amts.length - 1];
    }
    const ds = datesIn(l);
    if (!ds.length || NOT_A_SESSION.test(l)) continue;
    const hrs = l.match(/(\d+(?:\.\d+)?)\s*(?:hrs?|hours?)\b/i);
    const hasNumber = hrs || /\$\s*\d|\d+\.\d{2}/.test(l);
    if (!hasNumber) continue;
    ds.forEach((d) => dates.add(d));
    if (hrs) {
      hoursSum += parseFloat(hrs[1]);
      hoursSeen = true;
    }
  }
  return { total, hours: totalHours ?? (hoursSeen ? round2(hoursSum) : null), dates: [...dates].sort() };
}

/** "Rosa Lane" ≈ "Rosa Lane, MT-BC" ≈ rosa.lane@… ≈ "RL". */
export function samePerson(who: string, name: string, address = ""): boolean {
  if (!who.trim()) return false;
  if (sameName(who, name)) return true;
  const first = (s: string) => s.toLowerCase().replace(/[^a-z\s._-]/g, " ").split(/[\s._-]+/).filter(Boolean)[0] ?? "";
  const w = first(who);
  return w.length >= 3 && (w === first(name) || w === first(address.split("@")[0] ?? ""));
}

export interface SubInvoiceCheck {
  who: string;
  /** What Sub Recon works out. */
  expected: { pay: number; hours: number; dates: string[] };
  invoice: (ReadInvoice & { from: string; subject: string; receivedAt: string; webLink: string; file: string }) | null;
  problems: string[];
}

type Cache = Record<string, ReadInvoice>;
const cacheFile = (hub: Hub) => path.join(hub.cfg.stateDir, "sub-invoices.json");
function loadCache(hub: Hub): Cache {
  try {
    return JSON.parse(readFileSync(cacheFile(hub), "utf8"));
  } catch {
    return {};
  }
}
function saveCache(hub: Hub, c: Cache) {
  mkdirSync(path.dirname(cacheFile(hub)), { recursive: true });
  writeFileSync(cacheFile(hub), JSON.stringify(c));
}

const todayIn = (hub: Hub) => new Intl.DateTimeFormat("en-CA", { timeZone: hub.cfg.profile.timeZone }).format(new Date());
const fmt = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}`;
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Each sub's invoice for one billing period, checked against Sub Recon. */
export async function checkSubInvoices(hub: Hub, label?: string, today = todayIn(hub)): Promise<{ period: HoursPeriod | null; mailbox: string; subs: SubInvoiceCheck[] }> {
  const sc = hub.cfg.schedule;
  const [hoursRows, reconRows] = await Promise.all([hub.sheets.values(sc.sheetId, sc.hoursTab), hub.sheets.values(sc.sheetId, sc.reconTab)]);
  const periods = parseHoursTab(hoursRows, today);
  const period = periods.find((p) => p.label === label) ?? periods[0] ?? null;
  const mailbox = hub.outlook.mailboxes().find((m) => /^info@/i.test(m)) ?? hub.outlook.mailboxes()[0] ?? "";
  if (!period) return { period, mailbox, subs: [] };
  const recon = reconFor(period, parseReconTab(reconRows, today));
  const c = check(period, recon, today);
  if (!c.subs.length) return { period, mailbox, subs: [] };

  // Invoices for a period come in around its end: from a week before to five weeks after.
  const mails = await hub.outlook.withAttachments(mailbox, `${addDays(period.to, -7)}T00:00:00Z`, `${addDays(period.to, 35)}T23:59:59Z`, 100);
  const cache = loadCache(hub);
  const out: SubInvoiceCheck[] = [];
  for (const s of c.subs) {
    const slots: ReconSlot[] = (recon?.slots ?? []).filter((x) => samePerson(s.who, x.who) || samePerson(x.who, s.who));
    const heldDates = [...new Set(slots.flatMap(billedDates))].sort();
    const row: SubInvoiceCheck = { who: s.who, expected: { pay: s.pay, hours: s.hours, dates: heldDates }, invoice: null, problems: [] };
    // Only this sub's emails are opened.
    const theirs = mails.filter((m: WorkMessage) => samePerson(s.who, m.from.name, m.from.address));
    let best: SubInvoiceCheck["invoice"] = null, bestScore = -1;
    for (const m of theirs) {
      let pdfs: { name: string; read: ReadInvoice }[] = [];
      const cached = Object.entries(cache).filter(([k]) => k.startsWith(m.id + "|"));
      if (cached.length) pdfs = cached.map(([k, read]) => ({ name: k.split("|")[1], read }));
      else {
        for (const a of await hub.outlook.pdfs(mailbox, m.id)) {
          try {
            const lines = a.text ?? (a.bytes ? await pdfLines(a.bytes) : []);
            const read = readInvoice(lines, period);
            cache[`${m.id}|${a.name}`] = read;
            pdfs.push({ name: a.name, read });
          } catch {
            /* not a readable PDF: skipped */
          }
        }
        saveCache(hub, cache);
      }
      for (const p of pdfs) {
        const inside = p.read.dates.filter((d) => d >= period.from && d <= period.to).length;
        const score = inside * 10 + (p.read.total !== null ? 1 : 0);
        if (score > bestScore || (score === bestScore && best && m.receivedAt > best.receivedAt)) {
          bestScore = score;
          best = { ...p.read, from: m.from.name || m.from.address, subject: m.subject, receivedAt: m.receivedAt, webLink: m.webLink, file: p.name };
        }
      }
    }
    row.invoice = best;
    const charged = s.notes.some((n) => /not counted/.test(n)) ? " A charged cancellation with no date may explain it." : "";
    if (!best) row.problems.push(`No PDF invoice from ${s.who} in ${mailbox} yet`);
    else {
      if (best.total === null) row.problems.push("Couldn't find the total on the PDF: open it to check");
      else if (Math.abs(best.total - s.pay) >= 0.01) row.problems.push(`Invoice total ${usd(best.total)}, Sub Recon works out ${usd(s.pay)}.${charged}`);
      if (best.hours !== null && Math.abs(best.hours - s.hours) >= 0.01) row.problems.push(`Invoice has ${best.hours} hours, Sub Recon ${s.hours}`);
      if (best.dates.length) {
        const extra = best.dates.filter((d) => d >= period.from && d <= period.to && !heldDates.includes(d));
        const missing = heldDates.filter((d) => !best!.dates.includes(d));
        if (extra.length) row.problems.push(`Bills ${extra.map(fmt).join(", ")}, not ticked TRUE (or charged) in Sub Recon`);
        if (missing.length) row.problems.push(`Sub Recon has ${missing.map(fmt).join(", ")}, not on the invoice`);
      }
    }
    out.push(row);
  }
  return { period, mailbox, subs: out };
}

/** For tests: forget what was read. */
export function forgetSubInvoices(hub: Hub) {
  if (existsSync(cacheFile(hub))) writeFileSync(cacheFile(hub), "{}");
}
