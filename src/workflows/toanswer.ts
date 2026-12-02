import type { Hub } from "../hub.js";
import { isAutomated } from "./mailkind.js";
import { isGrow } from "./grow.js";

/**
 * "To answer" (her pick, 2026-12-02): unread emails from real people in the last 2 weeks, in her own work inbox
 * (marlys@, not info@, which Kristin reads) and Gmail's Primary tab. Grow Therapy email and no-reply notices are left
 * out (Grow has its own private alerts). Read-only, on her Mac.
 */
export interface ToAnswer {
  id: string;
  source: "Work email" | "Gmail";
  from: string;
  subject: string;
  at: string;
  link: string;
}

const DAYS = 14;
const looksLikeNewsletter = (s: string) => /newsletter|unsubscribe|webinar|% off|sale ends|digest/i.test(s);

export async function toAnswer(hub: Hub, now = new Date()): Promise<{ items: ToAnswer[]; errors: string[] }> {
  const since = now.getTime() - DAYS * 864e5;
  const items: ToAnswer[] = [], errors: string[] = [];
  if (hub.outlook.connected()) {
    const me = hub.cfg.profile.email.toLowerCase();
    const box = hub.outlook.mailboxes().find((m) => m.toLowerCase() === me) ?? hub.outlook.mailboxes().find((m) => !/^info@/i.test(m));
    if (box)
      try {
        for (const m of await hub.outlook.list({ mailbox: box, max: 50 })) {
          if (!m.unread || Date.parse(m.receivedAt) < since || isGrow(m)) continue;
          if (m.from.address.toLowerCase() === me || isAutomated(m.from.address, m.from.name, m.subject) || looksLikeNewsletter(`${m.subject} ${m.preview}`)) continue;
          items.push({ id: m.id, source: "Work email", from: m.from.name || m.from.address, subject: m.subject || "(no subject)", at: m.receivedAt, link: m.webLink });
        }
      } catch (e) {
        errors.push(`Work email: ${(e as Error).message}`);
      }
  }
  if (hub.gmail.kind === "google")
    try {
      for (const t of await hub.gmail.search(`in:inbox is:unread category:primary newer_than:${DAYS}d`, 25)) {
        const name = t.from.replace(/<[^>]*>/, "").replace(/"/g, "").trim();
        const addr = t.from.match(/<([^>]+)>/)?.[1] ?? t.from;
        if (isAutomated(addr, name, t.subject) || /growtherapy/i.test(addr) || /chat-noreply@google\.com/i.test(addr) || looksLikeNewsletter(`${t.subject} ${t.snippet}`)) continue;
        items.push({ id: t.id, source: "Gmail", from: name || addr, subject: t.subject || "(no subject)", at: t.date, link: `https://mail.google.com/mail/u/0/#inbox/${t.id}` });
      }
    } catch (e) {
      const { friendlyGoogleError } = await import("../connectors/google/auth.js");
      errors.push(`Gmail: ${friendlyGoogleError((e as Error).message)}`);
    }
  return { items: items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), errors };
}
