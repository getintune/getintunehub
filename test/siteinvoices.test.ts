import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HUB_ROOT } from "../src/core/config.js";
import { LiveWave, MockWave } from "../src/connectors/wave/index.js";
import { billedDates, check, createDrafts, nextNumber, parseHoursTab, parsePeriodLabel, parseReconTab, reconFor, sameName, setCustomer, siteInvoicesView } from "../src/workflows/siteinvoices.js";
import { testHub } from "./helpers.js";

const TODAY = "2026-11-30";
const fixture = JSON.parse(readFileSync(path.join(HUB_ROOT, "fixtures", "git-schedule.json"), "utf8")).tabs;
const hoursTab: string[][] = fixture["Monthly Hours by site & Invoicing"];
const reconTab: string[][] = fixture["Sub Recon"];

describe("reading the GIT Schedule sheet", () => {
  it("reads billing period labels, working out the years", () => {
    expect(parsePeriodLabel("Sept 26-oct 24", TODAY)).toEqual({ from: "2026-09-26", to: "2026-10-24" });
    expect(parsePeriodLabel("Dec 27-Jan 23", "2027-01-30")).toEqual({ from: "2026-12-27", to: "2027-01-23" });
    expect(parsePeriodLabel("June 27 – July 24", TODAY)).toEqual({ from: "2026-06-27", to: "2026-07-24" });
    expect(parsePeriodLabel("whenever", TODAY)).toBeNull();
  });

  it("splits the invoicing tab into billing periods", () => {
    const ps = parseHoursTab(hoursTab, TODAY);
    expect(ps.map((p) => p.label)).toEqual(["Oct 25-Nov 21", "Sept 26-oct 24"]);
    expect(ps[0].rows).toHaveLength(7);
    expect(ps[0].rows[0]).toMatchObject({ site: "Meadow", hours: 4, rate: 200, amount: 800, sent: false });
    expect(ps[0].rows[0].note).toContain("send on the 1st");
    expect(ps[1].rows[0]).toMatchObject({ site: "Harbor P", sent: true, dateSent: "10/26" });
  });

  it("splits Sub Recon into blocks of weekly sessions with a mark per date", () => {
    const rs = parseReconTab(reconTab, TODAY);
    expect(rs.map((r) => r.label)).toEqual(["Nov 24", "Oct 27"]);
    expect(rs[0].slots).toHaveLength(7);
    expect(rs[0]).toMatchObject({ from: "2026-10-27", to: "2026-11-20" });
    const lb = rs[0].slots.find((s) => s.site === "Harbor LB")!;
    expect(lb.marks.map((m) => m.held)).toEqual([true, true, false, true]);
    expect(lb.notes).toEqual(["11/10 site closed, no charge"]);
    expect(rs[0].slots.find((s) => s.site === "Pine Valley")!.marks[3]).toEqual({ date: "2026-11-20", held: null });
  });

  it("matches the same site or person written differently", () => {
    expect(sameName("Harbor Long Beach", "Harbor LB")).toBe(true);
    expect(sameName("Harbor - WH", "Harbor WH ")).toBe(true);
    expect(sameName("RL", "Rosa Lane")).toBe(true);
    expect(sameName("Sunrisecare", "SUN")).toBe(true);
    expect(sameName("Pine Valley (T.K.)", "t.k.")).toBe(false);
    expect(sameName("Pine Valley (Tobin)", "tobin")).toBe(true);
    expect(sameName("Harbor P", "Harbor WH")).toBe(false);
    expect(sameName("Evolve WC", "Evolve Danville")).toBe(false);
  });
});

describe("checking a billing period", () => {
  const period = parseHoursTab(hoursTab, TODAY)[0];
  const recon = reconFor(period, parseReconTab(reconTab, TODAY));
  const c = check(period, recon, TODAY);
  const row = (site: string) => c.rows.find((r) => r.site === site)!;

  it("uses the Sub Recon block that covers the period", () => {
    expect(recon?.label).toBe("Nov 24");
  });

  it("prefers the newest block (top of the tab) over an old year's block with the same dates, and copes with short rows", () => {
    // Made-up: an old year's block below, with the same month/day dates and a row that has a name but no site.
    const old = [[], ["Old Nov", "PAY", "Hours", "MT", "Site"], ["TUESDAYS", "", "", "", "", "", "", "", "10/27", "11/3", "11/10", "11/17"], ["", "90", "3", "Rosa Lane"]];
    const all = parseReconTab([...reconTab, ...old], TODAY);
    expect(all[all.length - 1].slots[0]).toMatchObject({ who: "Rosa Lane", site: "" });
    expect(reconFor(period, all)?.label).toBe("Nov 24");
    expect(() => check(period, all[all.length - 1], TODAY)).not.toThrow();
  });

  it("agrees where the ticked hours match", () => {
    for (const s of ["Meadow", "Harbor P", "Harbor WH", "Harbor Long Beach", "Sunrise"]) expect(row(s).problems, s).toEqual([]);
    expect(row("Harbor Long Beach").reconHours).toBe(4.5);
  });

  it("flags hours that differ, sessions not ticked and bad math; counts a dated charged cancellation as billed", () => {
    expect(row("Pine Valley").reconHours).toBe(3);
    expect(row("Pine Valley").problems.join(" ")).toMatch(/3 hours ticked, the invoicing tab 4/);
    expect(row("Pine Valley").problems.join(" ")).toMatch(/1 past session not ticked/);
    expect(row("Q.R.").reconHours).toBe(3);
    expect(row("Q.R.").charged).toEqual(["2026-11-04"]);
    expect(row("Q.R.").problems).toEqual(["Amount isn't hours × rate (3 × 200 = 600)"]);
  });

  it("works out each sub's pay, leaves Marlys out, and points out charged cancellations", () => {
    const by = Object.fromEntries(c.subs.map((s) => [s.who, s]));
    expect(Object.keys(by).sort()).toEqual(["Dev Okafor", "Rosa Lane", "Sam Ito"]);
    expect(by["Rosa Lane"]).toMatchObject({ sessions: 11, hours: 28.5, pay: 2565 });
    expect(by["Dev Okafor"].pay).toBe(600);
    expect(by["Sam Ito"]).toMatchObject({ sessions: 7, hours: 6, pay: 450 });
    expect(by["Sam Ito"].notes[0]).toMatch(/late cancel, charge.*counted as paid/);
    expect(c.extra).toEqual([]);
  });
});

describe("charged cancellations (as the VA notes them)", () => {
  it("bills a FALSE session whose note gives its date and says charge, but not 'no charge'", () => {
    const slot = { day: "THURSDAYS", who: "Sub", site: "Client Z", pay: 75, hours: 1, notes: ["10/1 no show, charge", "10/15 cancelled, no charge"],
      marks: [{ date: "2026-10-01", held: false }, { date: "2026-10-08", held: true }, { date: "2026-10-15", held: false }, { date: "2026-10-22", held: null }] };
    expect(billedDates(slot)).toEqual(["2026-10-01", "2026-10-08"]);
  });
});

describe("Wave drafts", () => {
  it("makes drafts for the chosen sites after one Yes, and never twice", async () => {
    const { hub, approver } = testHub(true);
    const wave = hub.wave as MockWave;
    const made = await createDrafts(hub, "Oct 25-Nov 21", ["Harbor P", "Sunrise"], TODAY);
    expect(made.map((m) => m.site)).toEqual(["Harbor P", "Sunrise"]);
    expect(approver.asked).toHaveLength(1);
    expect(approver.asked[0].action).toBe("Make 2 draft invoices in Wave for Oct 25-Nov 21?");
    expect(approver.asked[0].details[0]).toBe(
      "Harbor P: 12 hrs × $175.00 = $2,100.00, one line per session: 10/27/26, 11/3/26, 11/10/26, 11/17/26. Dated 11/30/26; no earlier invoice found for this customer, so Wave picks the number and the notes are blank",
    );
    // One line per session date, like her VA's invoices.
    expect(wave.drafts[0]).toMatchObject({ customerId: "c2", invoiceDate: TODAY });
    expect(wave.drafts[0].items).toEqual(["10/27/26", "11/3/26", "11/10/26", "11/17/26"].map((d) => ({ productId: "p1", description: `${d}: 3 hrs music therapy`, quantity: 3, unitPrice: 175 })));
    expect(await createDrafts(hub, "Oct 25-Nov 21", ["Harbor P"], TODAY)).toEqual([]);
    expect(wave.drafts).toHaveLength(2);
    const v = await siteInvoicesView(hub, "Oct 25-Nov 21", TODAY);
    expect(v.created["Harbor P"].number).toBe("1001");
  });

  it("asks for a Wave customer it can't match, and remembers the one picked", async () => {
    const { hub } = testHub(true);
    await expect(createDrafts(hub, "Oct 25-Nov 21", ["Q.R."], TODAY)).rejects.toThrow(/Pick the Wave customer for Q\.R\./);
    setCustomer(hub, "Q.R.", "c1");
    const made = await createDrafts(hub, "Oct 25-Nov 21", ["Q.R."], TODAY);
    expect(made).toHaveLength(1);
    expect((hub.wave as MockWave).drafts[0].customerId).toBe("c1");
  });

  it("falls back to one line for the period when Sub Recon's sessions don't add up to the invoiced hours", async () => {
    const { hub, approver } = testHub(true);
    await createDrafts(hub, "Oct 25-Nov 21", ["Pine Valley"], TODAY);
    expect(approver.asked[0].details[0]).toMatch(/one line for the period/);
    expect((hub.wave as MockWave).drafts[0].items).toHaveLength(1);
    expect((hub.wave as MockWave).drafts[0].items[0].description).toBe("Music therapy: 4 hours, Oct 25-Nov 21");
  });

  it("counts on from the last invoice number, keeping its letters and zeros", () => {
    expect(nextNumber("CP27")).toBe("CP28");
    expect(nextNumber("0045")).toBe("0046");
    expect(nextNumber("1001")).toBe("1002");
    expect(nextNumber("AO-09")).toBe("AO-10");
    expect(nextNumber("none")).toBe("");
  });

  it("makes each draft like that customer's last invoice: next number, notes, footer, due days; on the date picked", async () => {
    const { hub, approver } = testHub(true);
    const past = { c2: { number: "HP41", invoiceDate: "2026-10-26", dueDate: "2026-11-25", title: "Invoice", subhead: "Music therapy groups", memo: "Thank you for your business (made up).", footer: "Made-up footer" } };
    (hub as any).wave = new MockWave(undefined, undefined, past);
    await createDrafts(hub, "Oct 25-Nov 21", ["Harbor P"], TODAY, "2026-11-28");
    expect(approver.asked[0].details[0]).toMatch(/Invoice #HP42, dated 11\/28\/26, due 12\/28\/26; notes and terms copied from #HP41$/);
    expect((hub.wave as MockWave).drafts[0]).toMatchObject({ invoiceNumber: "HP42", invoiceDate: "2026-11-28", dueDate: "2026-12-28", title: "Invoice", subhead: "Music therapy groups", memo: "Thank you for your business (made up).", footer: "Made-up footer" });
  });

  it("forgets a draft that's no longer in Wave, so the site can be made again", async () => {
    const { hub } = testHub(true);
    const wave = hub.wave as MockWave;
    await createDrafts(hub, "Oct 25-Nov 21", ["Harbor P"], TODAY);
    expect((await siteInvoicesView(hub, "Oct 25-Nov 21", TODAY)).created["Harbor P"]).toBeTruthy();
    wave.drafts = [];
    expect((await siteInvoicesView(hub, "Oct 25-Nov 21", TODAY)).created["Harbor P"]).toBeUndefined();
    expect(await createDrafts(hub, "Oct 25-Nov 21", ["Harbor P"], TODAY)).toHaveLength(1);
  });

  it("makes nothing when she says No", async () => {
    const { hub, said } = testHub(false);
    expect(await createDrafts(hub, "Oct 25-Nov 21", ["Harbor P"], TODAY)).toEqual([]);
    expect((hub.wave as MockWave).drafts).toHaveLength(0);
    expect(said).toContain("No drafts made in Wave.");
  });

  it("asks Wave for a DRAFT and explains a refusal", async () => {
    const calls: any[] = [];
    const fake = (async (_url: string, init: any) => {
      calls.push({ auth: init.headers.Authorization, body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ data: { invoiceCreate: { didSucceed: false, inputErrors: [{ message: "Customer not found" }] } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const w = new LiveWave({ token: "t0k", businessId: "B1" }, fake);
    await expect(w.createDraft({ customerId: "C9", invoiceDate: TODAY, items: [{ productId: "P", description: "x", quantity: 2, unitPrice: 175 }] })).rejects.toThrow(/Customer not found/);
    expect(calls[0].auth).toBe("Bearer t0k");
    expect(calls[0].body.variables.input).toMatchObject({ businessId: "B1", customerId: "C9", status: "DRAFT", items: [{ quantity: "2", unitPrice: "175" }] });
  });
});

describe("Wave items for Bill as", () => {
  it("lists named items first and the old date items after them", async () => {
    const { hub } = testHub(true);
    (hub as any).wave = new MockWave(undefined, [{ id: "d1", name: "11/8/26" }, { id: "d2", name: "10/27/26" }, { id: "g", name: "Music therapy groups" }]);
    const v = await siteInvoicesView(hub, "Oct 25-Nov 21", TODAY);
    expect(v.wave.products.map((x) => x.name)).toEqual(["Music therapy groups", "10/27/26", "11/8/26"]);
  });

  it("reads a customer's newest invoice that isn't a draft", async () => {
    let sent: any;
    const node = (status: string, n: string) => ({ node: { status, invoiceNumber: n, invoiceDate: "2026-11-30", dueDate: "2026-12-30", title: null, subhead: null, memo: "Made-up note", footer: null } });
    const fake = (async (_u: string, init: any) => ((sent = JSON.parse(init.body)), { ok: true, json: async () => ({ data: { business: { invoices: { edges: [node("DRAFT", "X9"), node("SENT", "X8")] } } } }) })) as any;
    const w = new LiveWave({ token: "t", businessId: "B" }, fake);
    expect(await w.lastInvoice("C1")).toEqual({ number: "X8", invoiceDate: "2026-11-30", dueDate: "2026-12-30", title: "", subhead: "", memo: "Made-up note", footer: "" });
    expect(sent.variables).toEqual({ b: "B", c: "C1" });
  });

  it("Refresh gets an item just made in Wave, instead of the remembered list", async () => {
    let names = ["11/8/26"];
    const fake = (async () => ({ ok: true, json: async () => ({ data: { business: { products: { pageInfo: { totalPages: 1 }, edges: names.map((n, i) => ({ node: { id: String(i), name: n, isArchived: false, isSold: true } })) } } } }) })) as any;
    const w = new LiveWave({ token: "t", businessId: "B" }, fake);
    expect((await w.products()).map((p) => p.name)).toEqual(["11/8/26"]);
    names = ["11/8/26", "Music therapy groups"];
    expect(await w.products()).toHaveLength(1);
    w.refresh();
    expect((await w.products()).map((p) => p.name)).toEqual(["11/8/26", "Music therapy groups"]);
  });
});

describe("when Google Sheets is switched off", () => {
  it("gives her the link to the app's own Google project", async () => {
    const { GoogleSheets } = await import("../src/connectors/sheets/index.js");
    const fakeAuth: any = { connected: () => true, hasScope: () => true, client: () => ({}) };
    const s = new GoogleSheets(fakeAuth);
    const googleapis = await import("googleapis");
    const orig = googleapis.google.sheets;
    (googleapis.google as any).sheets = () => ({ spreadsheets: { values: { get: async () => { throw new Error("Google Sheets API has not been used in project 123456789 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=123456789 then retry."); } } } });
    try {
      await expect(s.values("x", "Sub Recon")).rejects.toThrow("https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=123456789");
    } finally {
      (googleapis.google as any).sheets = orig;
    }
  });
});
