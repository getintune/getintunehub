import path from "node:path";
import { describe, expect, it } from "vitest";
import { HUB_ROOT } from "../src/core/config.js";
import { MockWorkMail, type WorkMailClient } from "../src/connectors/outlook/index.js";
import { checkSubInvoices, readInvoice, samePerson } from "../src/workflows/subinvoices.js";
import { pdfLines } from "../src/core/pdftext.js";
import { makePdf } from "./pdf.js";
import { testHub } from "./helpers.js";

const TODAY = "2026-11-30";
const PERIOD = { from: "2026-10-25", to: "2026-11-21" };

function hubWithMail() {
  const t = testHub(true);
  t.hub.outlook = new MockWorkMail(path.join(HUB_ROOT, "fixtures", "outlook.json"), t.hub.cfg.outlook.mailboxes, new Date("2026-11-30T12:00:00Z"));
  return t;
}

describe("reading a sub's invoice", () => {
  it("finds the total, hours and session dates, not the invoice's own dates", () => {
    const r = readInvoice(["Invoice date: 11/23/2026", "Service period: Oct 25 - Nov 21", "10/27/2026  Harbor P  3 hrs  $270.00", "Nov 3  Harbor P  3 hours  270.00", "Subtotal 540.00", "Amount due $540.00"], PERIOD);
    expect(r).toEqual({ total: 540, hours: 6, dates: ["2026-10-27", "2026-11-03"] });
  });
  it("prefers a stated total of hours, and reads a plain TOTAL line", () => {
    expect(readInvoice(["10/28  Q.R.  0.75 hrs  $56.25", "Total hours: 6", "TOTAL  $450.00"], PERIOD)).toMatchObject({ total: 450, hours: 6 });
  });
  it("puts a December–January period's dates in the right years", () => {
    expect(readInvoice(["12/29  Site  1 hr  $75.00", "1/5  Site  1 hr  $75.00"], { from: "2026-12-27", to: "2027-01-23" }).dates).toEqual(["2026-12-29", "2027-01-05"]);
  });
  it("reads a real PDF's text on this computer", async () => {
    const lines = await pdfLines(makePdf(["Invoice #12", "10/27/2026  Harbor P  3 hrs  $270.00", "Total Due: $270.00"]));
    expect(lines).toEqual(["Invoice #12", "10/27/2026 Harbor P 3 hrs $270.00", "Total Due: $270.00"]);
    expect(readInvoice(lines, PERIOD)).toEqual({ total: 270, hours: 3, dates: ["2026-10-27"] });
  });
  it("knows a sub by their name or email", () => {
    expect(samePerson("Rosa Lane", "Rosa Lane MT-BC")).toBe(true);
    expect(samePerson("Sam Ito", "", "sam.ito@example.com")).toBe(true);
    expect(samePerson("RL", "Rosa Lane")).toBe(true);
    expect(samePerson("Sam Ito", "Grow Therapy", "notifications@growtherapy.com")).toBe(false);
  });
});

describe("checking the subs' invoices for a billing period", () => {
  it("matches, flags extra sessions and wrong totals, and opens only the subs' emails", async () => {
    const { hub } = hubWithMail();
    const opened: string[] = [];
    const mail = hub.outlook as WorkMailClient;
    const pdfs = mail.pdfs.bind(mail);
    mail.pdfs = async (box, id) => (opened.push(id), pdfs(box, id));
    const r = await checkSubInvoices(hub, "Oct 25-Nov 21", TODAY);
    expect(r.mailbox).toBe("info@getintunemusictherapy.com");
    const by = Object.fromEntries(r.subs.map((s) => [s.who, s]));
    expect(by["Rosa Lane"].problems).toEqual([]);
    expect(by["Rosa Lane"].invoice).toMatchObject({ total: 2565, hours: 28.5, file: "Rosa Lane invoice Nov.pdf" });
    expect(by["Sam Ito"].problems).toEqual([]);
    expect(by["Dev Okafor"].problems).toEqual(["Invoice total $675.00, Sub Recon works out $600.00.", "Invoice has 9 hours, Sub Recon 8", "Bills 11/18, not ticked TRUE (or charged) in Sub Recon"]);
    expect(opened.sort()).toEqual(["si1", "si2", "si3"]);
  });

  it("says when a sub's invoice hasn't come in", async () => {
    const { hub } = hubWithMail();
    const mail = hub.outlook as WorkMailClient;
    const all = mail.withAttachments.bind(mail);
    mail.withAttachments = async (...a) => (await all(...a)).filter((m) => m.id !== "si2");
    const r = await checkSubInvoices(hub, "Oct 25-Nov 21", TODAY);
    expect(r.subs.find((s) => s.who === "Dev Okafor")!.problems).toEqual(["No PDF invoice from Dev Okafor in info@getintunemusictherapy.com yet"]);
  });
});
