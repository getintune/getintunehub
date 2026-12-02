import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Hub } from "../hub.js";
import type { WaveCustomer, WavePastInvoice } from "../connectors/wave/index.js";

/**
 * Site invoices from the GIT Schedule sheet her VA keeps, so the VA doesn't have to check and type them up:
 *  - "Sub Recon": each weekly session (sub, site, hours, sub pay per hour) with TRUE/FALSE per date and notes.
 *  - "Monthly Hours by site & Invoicing": per billing period, each site's hours, rate, amount and whether it was sent.
 * The app checks the hours on the invoicing tab against the sessions ticked in Sub Recon, works out each sub's pay,
 * and (after she says Yes) makes DRAFT invoices in Wave, which the VA reviews and sends from Wave.
 *
 * Privacy: the sheet names some private-pay clients. Everything here is plain arithmetic on this computer; none of it
 * goes to Gemini or any AI, and nothing is written back to the sheet.
 */

export interface HoursRow {
  site: string;
  hours: number;
  rate: number;
  amount: number;
  sent: boolean;
  dateSent: string;
  note: string;
}
export interface HoursPeriod {
  label: string;
  from: string;
  to: string;
  rows: HoursRow[];
}
export interface ReconSlot {
  day: string;
  who: string;
  site: string;
  /** Sub pay per hour. */
  pay: number;
  hours: number;
  marks: { date: string; held: boolean | null }[];
  notes: string[];
}
export interface ReconPeriod {
  label: string;
  from: string;
  to: string;
  slots: ReconSlot[];
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const num = (s: string | undefined) => {
  const n = parseFloat(String(s ?? "").replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
};
const addDays = (key: string, n: number) => {
  const d = new Date(key + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
/** The year that puts month/day closest before today (allowing a month ahead), since the sheet leaves years off. */
function withYear(m: number, d: number, today: string): string {
  const y = +today.slice(0, 4);
  return ymd(y, m, d) <= addDays(today, 31) ? ymd(y, m, d) : ymd(y - 1, m, d);
}

/** "Sept 26-oct 24" → { from, to } (years worked out from today). */
export function parsePeriodLabel(label: string, today: string): { from: string; to: string } | null {
  const parts = label.split(/\s*[-–]\s*/);
  if (parts.length !== 2) return null;
  const md = (s: string) => {
    const m = s.trim().match(/^([a-z]+)\.?\s+(\d{1,2})/i);
    const mi = m ? MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) : -1;
    return mi < 0 || !m ? null : { m: mi + 1, d: +m[2] };
  };
  const a = md(parts[0]), b = md(parts[1]);
  if (!a || !b) return null;
  const to = withYear(b.m, b.d, today);
  const from = ymd(+to.slice(0, 4) - (a.m > b.m ? 1 : 0), a.m, a.d);
  return { from, to };
}

export function parseHoursTab(rows: string[][], today: string): HoursPeriod[] {
  const out: HoursPeriod[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i] ?? [];
    if ((r[0] ?? "").trim().toLowerCase() !== "site" || !(r[1] ?? "").trim()) continue;
    const label = r[1].trim();
    const range = parsePeriodLabel(label, today);
    const p: HoursPeriod = { label, from: range?.from ?? "", to: range?.to ?? "", rows: [] };
    for (i = i + 1; i < rows.length; i++) {
      const x = rows[i] ?? [];
      const site = (x[0] ?? "").trim();
      if (!site || site.toLowerCase() === "site") {
        if (site.toLowerCase() === "site") i--;
        break;
      }
      const dateish = /^\d{1,2}\/\d{1,2}(\/\d{2,4})?$/.test((x[5] ?? "").trim());
      p.rows.push({
        site,
        hours: num(x[1]),
        rate: num(x[2]),
        amount: num(x[3]),
        sent: /^true$/i.test((x[4] ?? "").trim()),
        dateSent: dateish ? x[5].trim() : "",
        note: [dateish ? "" : (x[5] ?? "").trim(), ...(x.slice(6) ?? [])].map((s) => String(s ?? "").trim()).filter(Boolean).join(" · "),
      });
    }
    out.push(p);
  }
  return out;
}

const DAY = /^(mon|tue|wed|thu|fri|sat|sun)/i;
const MARK = /^(true|false)$/i;

export function parseReconTab(rows: string[][], today: string): ReconPeriod[] {
  const out: ReconPeriod[] = [];
  let cur: ReconPeriod | null = null;
  let day = "", dates: string[] = [];
  for (const r0 of rows) {
    const r = (r0 ?? []).map((c) => String(c ?? "").trim());
    if ((r[1] ?? "").toUpperCase() === "PAY") {
      cur = { label: r[0] ?? "", from: "", to: "", slots: [] };
      out.push(cur);
      day = "";
      dates = [];
      continue;
    }
    if (!cur) continue;
    if (DAY.test(r[0] ?? "")) {
      day = r[0];
      dates = r.slice(8).map((c) => {
        const m = c.match(/^(\d{1,2})\/(\d{1,2})$/);
        return m ? withYear(+m[1], +m[2], today) : "";
      });
      continue;
    }
    if ((r[0] ?? "") !== "" || !(r[3] || r[4]) || !num(r[2])) continue;
    const marks: ReconSlot["marks"] = [];
    const notes: string[] = [];
    r.slice(8).forEach((c, k) => {
      if (k < dates.length && dates[k]) marks.push({ date: dates[k], held: MARK.test(c) ? /^true$/i.test(c) : null });
      else if (c && !MARK.test(c)) notes.push(c);
    });
    // A short row (a name but no site yet) ends early: missing cells are blank, not undefined.
    cur.slots.push({ day, who: r[3] ?? "", site: r[4] ?? "", pay: num(r[1]), hours: num(r[2]), marks, notes });
  }
  for (const p of out) {
    const all = p.slots.flatMap((s) => s.marks.map((m) => m.date)).sort();
    p.from = all[0] ?? "";
    p.to = all[all.length - 1] ?? "";
  }
  return out;
}

/** "Clearview Long Beach" ≈ "Clearview LB", "Edcare" ≈ "EDC", "Aveanna (L)" ≈ "L", "JM" ≈ "Jean Marc". */
const tokens = (s: string) => s.toLowerCase().replace(/[()]/g, " ").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
export function sameName(a: string, b: string): boolean {
  const ta = tokens(a), tb = tokens(b);
  if (!ta.length || !tb.length) return false;
  if (ta.join(" ") === tb.join(" ")) return true;
  const short = (t: string[]) => (t.length === 1 ? t[0] : t[0] + " " + t.slice(1).map((w) => (w.length <= 3 ? w : w[0])).join(""));
  if (short(ta) === short(tb)) return true;
  const initials = (t: string[]) => t.map((w) => w[0]).join("");
  if (ta.length === 1 && tb.length > 1 && ta[0] === initials(tb)) return true;
  if (tb.length === 1 && ta.length > 1 && tb[0] === initials(ta)) return true;
  if (ta.length === 1 && tb.length === 1 && Math.min(ta[0].length, tb[0].length) >= 3 && (ta[0].startsWith(tb[0]) || tb[0].startsWith(ta[0]))) return true;
  if (ta.length === 1 && ta[0].length >= 3 && tb.length > 1 && tb.slice(1).includes(ta[0])) return true;
  if (tb.length === 1 && tb[0].length >= 3 && ta.length > 1 && ta.slice(1).includes(tb[0])) return true;
  return false;
}

export interface CheckedRow extends HoursRow {
  reconHours: number | null;
  /** Cancellations marked FALSE with a dated "charge" note: billed to the site (and the sub is paid). */
  charged: string[];
  /** Sessions with no tick at all, on dates already past. */
  unticked: number;
  notes: string[];
  problems: string[];
  /** Each session billed (ticked TRUE, or a charged cancellation), oldest first: one invoice line each. */
  sessions: { date: string; hours: number }[];
}
export interface SubPay {
  who: string;
  sessions: number;
  hours: number;
  pay: number;
  notes: string[];
}
export interface Check {
  rows: CheckedRow[];
  /** Sub Recon sessions with no line on the invoicing tab. */
  extra: { site: string; who: string; hours: number }[];
  subs: SubPay[];
  recon: ReconPeriod | null;
}

/**
 * The Sub Recon block covering this billing period (most of its dates inside it). The tab has no years and keeps the
 * newest block at the top, so an old year's block (say November 2022) can look like this November: the first match wins.
 */
export function reconFor(period: HoursPeriod, recon: ReconPeriod[]): ReconPeriod | null {
  for (const r of recon) {
    const ds = r.slots.flatMap((s) => s.marks.map((m) => m.date));
    const inside = ds.filter((d) => d >= period.from && d <= period.to).length;
    if (ds.length && inside / ds.length > 0.5) return r;
  }
  return null;
}

const isOwner = (who: string) => /^marlys$/i.test(who.trim());
const charged = (n: string) => /charge/i.test(n) && !/no\s*charge/i.test(n);
/** Dates of this session named in a "charge" note ("10/1 no show, charge"). */
export function chargedDates(s: ReconSlot): Set<string> {
  const out = new Set<string>();
  for (const n of s.notes.filter(charged))
    for (const m of n.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) {
      const hit = s.marks.find((k) => k.date.endsWith(`-${pad(+m[1])}-${pad(+m[2])}`));
      if (hit && !hit.held) out.add(hit.date);
    }
  return out;
}
/** Sessions to bill (and pay the sub for): ticked TRUE, plus cancellations charged by a dated note. */
export function billedDates(s: ReconSlot): string[] {
  const c = chargedDates(s);
  return s.marks.filter((m) => m.held || c.has(m.date)).map((m) => m.date);
}
const undatedCharge = (s: ReconSlot) => s.notes.some((n) => charged(n) && !/\b\d{1,2}\/\d{1,2}\b/.test(n));

export function check(period: HoursPeriod, recon: ReconPeriod | null, today: string): Check {
  const slots = recon?.slots ?? [];
  const used = new Set<ReconSlot>();
  const rows = period.rows.map((h): CheckedRow => {
    const mine = slots.filter((s) => sameName(s.site, h.site));
    mine.forEach((s) => used.add(s));
    const reconHours = recon && mine.length ? round2(mine.reduce((t, s) => t + s.hours * billedDates(s).length, 0)) : null;
    const charges = mine.flatMap((s) => [...chargedDates(s)]).sort();
    const unticked = mine.reduce((t, s) => t + s.marks.filter((m) => m.held === null && m.date <= today && !chargedDates(s).has(m.date)).length, 0);
    const notes = mine.flatMap((s) => s.notes);
    const problems: string[] = [];
    if (Math.abs(h.hours * h.rate - h.amount) >= 0.01) problems.push(`Amount isn't hours × rate (${h.hours} × ${h.rate} = ${round2(h.hours * h.rate)})`);
    if (reconHours === null) problems.push(recon ? "Not found in Sub Recon" : "No Sub Recon for this period");
    else if (Math.abs(reconHours - h.hours) >= 0.01) problems.push(`Sub Recon has ${round2(reconHours)} hours ticked, the invoicing tab ${h.hours}`);
    if (unticked) problems.push(`${unticked} past session${unticked === 1 ? "" : "s"} not ticked TRUE or FALSE`);
    if (mine.some(undatedCharge)) problems.push("A note says a cancellation is charged but gives no date: check it's billed");
    const sessions = mine.flatMap((s) => billedDates(s).map((date) => ({ date, hours: s.hours }))).sort((a, b) => a.date.localeCompare(b.date));
    return { ...h, reconHours, charged: charges, unticked, notes, problems, sessions };
  });
  const extra = slots.filter((s) => !used.has(s) && billedDates(s).length).map((s) => ({ site: s.site, who: s.who, hours: round2(s.hours * billedDates(s).length) }));
  const subs: SubPay[] = [];
  for (const s of slots) {
    if (!s.who || isOwner(s.who) || !s.pay) continue;
    let p = subs.find((x) => sameName(x.who, s.who));
    if (!p) subs.push((p = { who: s.who, sessions: 0, hours: 0, pay: 0, notes: [] }));
    if (s.who.length > p.who.length) p.who = s.who;
    const n = billedDates(s).length;
    p.sessions += n;
    p.hours = round2(p.hours + n * s.hours);
    p.pay = round2(p.pay + n * s.hours * s.pay);
    // Marlys: a cancellation that's charged still pays the sub. Dated ones are counted; say so.
    p.notes.push(...s.notes.filter(charged).map((n) => `${s.site}: "${n}": ${/\b\d{1,2}\/\d{1,2}\b/.test(n) ? "counted as paid" : "no date, so not counted: check it"}`));
  }
  return { rows, extra, subs, recon };
}
const round2 = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- what's remembered (data/site-invoices.json)

interface Saved {
  /** Sheet site name (lowercased) → Wave customer id. */
  customerFor: Record<string, string>;
  productId?: string;
  /** Period label → site → the draft made. */
  created: Record<string, Record<string, { id: string; number: string; viewUrl: string; at: string }>>;
}
const file = (hub: Hub) => path.join(hub.cfg.dataDir, "site-invoices.json");
function load(hub: Hub): Saved {
  try {
    return { customerFor: {}, created: {}, ...JSON.parse(readFileSync(file(hub), "utf8")) };
  } catch {
    return { customerFor: {}, created: {} };
  }
}
function save(hub: Hub, s: Saved) {
  mkdirSync(path.dirname(file(hub)), { recursive: true });
  if (existsSync(file(hub))) writeFileSync(file(hub) + ".bak", readFileSync(file(hub)));
  writeFileSync(file(hub), JSON.stringify(s, null, 2));
}
export function setCustomer(hub: Hub, site: string, customerId: string) {
  const s = load(hub);
  if (customerId) s.customerFor[site.trim().toLowerCase()] = customerId;
  else delete s.customerFor[site.trim().toLowerCase()];
  save(hub, s);
}
/** Forget the draft made for this site and period (it was removed in Wave), so it can be made again. */
export function forgetDraft(hub: Hub, label: string, site: string) {
  const s = load(hub);
  if (!s.created[label]?.[site]) return;
  s.created[label] = Object.fromEntries(Object.entries(s.created[label]).filter(([k]) => k !== site));
  save(hub, s);
}
export function setProduct(hub: Hub, productId: string) {
  const s = load(hub);
  s.productId = productId || undefined;
  save(hub, s);
}

function customerOf(site: string, customers: WaveCustomer[], saved: Saved): WaveCustomer | null {
  const id = saved.customerFor[site.trim().toLowerCase()];
  if (id) return customers.find((c) => c.id === id) ?? null;
  const hits = customers.filter((c) => sameName(c.name, site));
  return hits.length === 1 ? hits[0] : null;
}

const todayIn = (hub: Hub) => new Intl.DateTimeFormat("en-CA", { timeZone: hub.cfg.profile.timeZone }).format(new Date());

export interface SiteInvoicesView {
  periods: { label: string; from: string; to: string }[];
  period: HoursPeriod | null;
  check: Check | null;
  wave: { kind: string; connected: boolean; error?: string; customers: WaveCustomer[]; products: { id: string; name: string }[]; productId?: string };
  customerFor: Record<string, string>;
  created: Record<string, { id: string; number: string; viewUrl: string; at: string }>;
  sheet: { kind: string; connected: boolean; error?: string };
}

/** Everything the Site invoices page shows, for one billing period (default: the newest). */
export async function siteInvoicesView(hub: Hub, label?: string, today = todayIn(hub)): Promise<SiteInvoicesView> {
  const sc = hub.cfg.schedule;
  const view: SiteInvoicesView = {
    periods: [],
    period: null,
    check: null,
    wave: { kind: hub.wave.kind, connected: hub.wave.connected(), customers: [], products: [] },
    customerFor: {},
    created: {},
    sheet: { kind: hub.sheets.kind, connected: hub.sheets.connected() },
  };
  try {
    const [hoursRows, reconRows] = await Promise.all([hub.sheets.values(sc.sheetId, sc.hoursTab), hub.sheets.values(sc.sheetId, sc.reconTab)]);
    const periods = parseHoursTab(hoursRows, today);
    view.periods = periods.map((p) => ({ label: p.label, from: p.from, to: p.to }));
    view.period = periods.find((p) => p.label === label) ?? periods[0] ?? null;
    if (view.period) view.check = check(view.period, reconFor(view.period, parseReconTab(reconRows, today)), today);
  } catch (e) {
    view.sheet.error = (e as Error).message;
  }
  const saved = load(hub);
  view.wave.productId = saved.productId;
  if (view.period) view.created = saved.created[view.period.label] ?? {};
  if (hub.wave.connected()) {
    // A draft made here and then removed in Wave (say, a test) is forgotten, so that site can be ticked again.
    if (view.period) {
      const label = view.period.label;
      for (const [site, d] of Object.entries(view.created)) {
        const there = await hub.wave.invoiceExists(d.id).catch(() => true);
        if (!there) forgetDraft(hub, label, site);
      }
      view.created = load(hub).created[label] ?? {};
    }
    try {
      [view.wave.customers, view.wave.products] = await Promise.all([hub.wave.customers(), hub.wave.products()]);
      // Named items (like "Music therapy groups") first, A to Z; the VA's old date items ("11/3/26") after them.
      const dated = (n: string) => /^\s*\d{1,2}\/\d{1,2}/.test(n);
      view.wave.products = [...view.wave.products].sort((a, b) => Number(dated(a.name)) - Number(dated(b.name)) || a.name.localeCompare(b.name, "en", { numeric: true }));
      if (!view.wave.productId && view.wave.products.length === 1) view.wave.productId = view.wave.products[0].id;
      for (const r of view.period?.rows ?? []) {
        const c = customerOf(r.site, view.wave.customers, saved);
        if (c) view.customerFor[r.site] = c.id;
      }
    } catch (e) {
      view.wave.error = (e as Error).message;
    }
  }
  return view;
}

/**
 * Makes DRAFT invoices in Wave for the chosen sites of one billing period, after one Yes/No card that lists them all.
 * Sites already drafted for this period are skipped. Returns what was made.
 */
/** "CP27" → "CP28", "0045" → "0046", "1001" → "1002"; "" when there's no number at the end to count on from. */
export function nextNumber(n: string): string {
  const m = n.match(/^(.*?)(\d+)(\D*)$/);
  if (!m) return "";
  const next = String(+m[2] + 1).padStart(m[2].length, "0");
  return m[1] + next + m[3];
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86_400_000);

/**
 * Makes each draft the way that site's last invoice was made: the next invoice number in its series, the same title,
 * notes/terms and footer, and the same number of days until it's due. invoiceDate: the date on the invoices (default today).
 */
export async function createDrafts(hub: Hub, label: string, sites: string[], today = todayIn(hub), invoiceDate = today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(invoiceDate)) throw new Error("Pick the invoice date first.");
  const v = await siteInvoicesView(hub, label, today);
  if (!v.period || v.period.label !== label) throw new Error(`Couldn't find the billing period "${label}" in the sheet.`);
  if (v.sheet.error) throw new Error(v.sheet.error);
  if (!hub.wave.connected()) throw new Error("Wave isn't connected yet: double-click Connect Wave in the app's folder.");
  if (v.wave.error) throw new Error(v.wave.error);
  const productId = v.wave.productId;
  if (!productId) throw new Error("Pick which Wave product or service to bill (above the table) first.");
  const plan = v.period.rows
    .filter((r) => sites.includes(r.site) && r.amount > 0 && !v.created[r.site])
    .map((r) => ({ r, customer: v.wave.customers.find((c) => c.id === v.customerFor[r.site]) }));
  const missing = plan.filter((x) => !x.customer).map((x) => x.r.site);
  if (missing.length) throw new Error(`Pick the Wave customer for ${missing.join(", ")} first.`);
  if (!plan.length) return [];
  // Like her VA's invoices: one line per session date. If Sub Recon's sessions don't add up to the invoicing tab's
  // hours, one line for the period instead (the Yes/No card says so).
  const md = (d: string) => `${+d.slice(5, 7)}/${+d.slice(8, 10)}/${d.slice(2, 4)}`;
  const byDate = (r: CheckedRow) => r.sessions.length > 0 && Math.abs(r.sessions.reduce((t, x) => t + x.hours, 0) - r.hours) < 0.01;
  const rowsOf = (r: HoursRow) => v.check?.rows.find((c) => c.site === r.site);
  const itemsFor = (r: HoursRow) => {
    const c = rowsOf(r);
    return c && byDate(c)
      ? c.sessions.map((x) => ({ productId, description: `${md(x.date)}: ${x.hours} hr${x.hours === 1 ? "" : "s"} music therapy`, quantity: x.hours, unitPrice: r.rate }))
      : [{ productId, description: `Music therapy: ${r.hours} hours, ${label}`, quantity: r.hours, unitPrice: r.rate }];
  };
  const money = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  // Each site's last invoice in Wave, to copy its numbering and notes. If Wave won't say, Wave numbers it as usual.
  const past = new Map<string, WavePastInvoice | null>();
  for (const { customer } of plan)
    if (!past.has(customer!.id)) past.set(customer!.id, await hub.wave.lastInvoice(customer!.id).catch(() => null));
  const settings = (customerId: string) => {
    const p = past.get(customerId);
    const gap = p && p.dueDate && p.invoiceDate ? daysBetween(p.invoiceDate, p.dueDate) : -1;
    return {
      invoiceNumber: p ? nextNumber(p.number) : "",
      dueDate: gap >= 0 ? addDays(invoiceDate, gap) : "",
      title: p?.title ?? "",
      subhead: p?.subhead ?? "",
      memo: p?.memo ?? "",
      footer: p?.footer ?? "",
      from: p?.number ?? "",
    };
  };
  const lines = plan.map(({ r, customer }) => {
    const c = rowsOf(r);
    const how = c && byDate(c) ? `, one line per session: ${c.sessions.map((x) => md(x.date)).join(", ")}` : `, one line for the period (Sub Recon's sessions don't add up to ${r.hours} hrs)`;
    const st = settings(customer!.id);
    const copy = st.from
      ? `. Invoice #${st.invoiceNumber || "(Wave picks)"}, dated ${md(invoiceDate)}${st.dueDate ? `, due ${md(st.dueDate)}` : ""}; notes and terms copied from #${st.from}`
      : `. Dated ${md(invoiceDate)}; no earlier invoice found for this customer, so Wave picks the number and the notes are blank`;
    return `${customer!.name}: ${r.hours} hrs × ${money(r.rate)} = ${money(r.hours * r.rate)}${r.amount !== round2(r.hours * r.rate) ? ` (sheet says ${money(r.amount)})` : ""}${how}${copy}`;
  });
  const ok = await hub.approver.confirm(`Make ${plan.length} draft invoice${plan.length === 1 ? "" : "s"} in Wave for ${label}?`, [
    ...lines,
    "",
    "They stay drafts: nothing is sent. Your VA reviews and sends them from Wave.",
  ]);
  if (!ok) {
    hub.say("No drafts made in Wave.");
    return [];
  }
  const saved = load(hub);
  const made: { site: string; number: string; viewUrl: string }[] = [];
  for (const { r, customer } of plan) {
    try {
      const inv = await hub.wave.createDraft({
        customerId: customer!.id,
        invoiceDate,
        ...Object.fromEntries(Object.entries(settings(customer!.id)).filter(([k, x]) => k !== "from" && x)),
        items: itemsFor(r),
      });
      (saved.created[label] ??= {})[r.site] = { id: inv.id, number: inv.number, viewUrl: inv.viewUrl, at: new Date().toISOString() };
      save(hub, saved);
      made.push({ site: r.site, number: inv.number, viewUrl: inv.viewUrl });
    } catch (e) {
      hub.say(`Wave didn't make the draft for ${r.site}: ${(e as Error).message}`);
    }
  }
  hub.say(made.length ? `Made ${made.length} draft invoice${made.length === 1 ? "" : "s"} in Wave (${made.map((m) => `#${m.number}`).join(", ")}). Your VA can review and send them from Wave.` : "No drafts were made.");
  return made;
}
