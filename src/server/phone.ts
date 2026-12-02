import { randomBytes, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";

/**
 * Opening the app on her iPhone (Marlys chose this on 2026-12-02): Tailscale gives her phone a private, encrypted link
 * to her Mac, and `tailscale serve` passes https://<her-mac>.<tailnet>.ts.net to the app at 127.0.0.1:4317. The app
 * itself still only listens on this Mac. Anything that comes in through that link (or any proxy) is "from the phone"
 * and needs her PIN first; the page on the Mac itself doesn't.
 */
export interface PhoneConfig {
  /** Her Mac's Tailscale name, e.g. marlys-mac.tail1234.ts.net ("" = iPhone access is off). */
  host: string;
  /** scrypt.<salt hex>.<hash hex> of her PIN. */
  pinHash: string;
}

const LOOPBACK = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

/** True when the request didn't come straight from a browser on this Mac (another name, or signs of a proxy). */
export function isRemote(req: Pick<IncomingMessage, "headers">): boolean {
  const h = req.headers;
  if (!LOOPBACK.test(String(h.host ?? "").toLowerCase())) return true;
  return !!(h["x-forwarded-for"] || h["x-forwarded-host"] || h["forwarded"] || h["tailscale-user-login"] || h["tailscale-funnel-request"]);
}

/** Tailscale Funnel would put the app on the open internet: never allowed. */
export const isFunnel = (req: Pick<IncomingMessage, "headers">) => !!req.headers["tailscale-funnel-request"];

export function hashPin(pin: string, salt = randomBytes(16).toString("hex")): string {
  return `scrypt.${salt}.${scryptSync(pin, salt, 32).toString("hex")}`;
}
export function pinMatches(pin: string, stored: string): boolean {
  const [kind, salt, hash] = stored.split(".");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const a = scryptSync(pin, salt, 32), b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
export const validPin = (pin: string) => /^\d{6,8}$/.test(pin);

/** Wrong PINs: 5 tries, then a 15-minute wait. */
export class PinLock {
  private fails = 0;
  private until = 0;
  constructor(private now = () => Date.now()) {}
  locked(): number {
    return Math.max(0, Math.ceil((this.until - this.now()) / 60000));
  }
  failed() {
    if (++this.fails >= 5) {
      this.until = this.now() + 15 * 60000;
      this.fails = 0;
    }
  }
  passed() {
    this.fails = 0;
  }
}

/** Signed-in phones: a random token in a cookie, kept here only as a hash, good for 30 days. */
export class PhoneSessions {
  constructor(private file: string, private now = () => Date.now()) {}
  private load(): Record<string, number> {
    try {
      return existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : {};
    } catch {
      return {};
    }
  }
  private save(s: Record<string, number>) {
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(s), { mode: 0o600 });
  }
  static readonly DAYS = 30;
  create(): string {
    const token = randomBytes(32).toString("hex");
    const s = Object.fromEntries(Object.entries(this.load()).filter(([, exp]) => exp > this.now()));
    s[sha(token)] = this.now() + PhoneSessions.DAYS * 864e5;
    this.save(s);
    return token;
  }
  valid(token: string | undefined): boolean {
    if (!token || !/^[0-9a-f]{64}$/.test(token)) return false;
    const exp = this.load()[sha(token)];
    return !!exp && exp > this.now();
  }
  /** Signs every phone out (used when the PIN changes). */
  clear() {
    this.save({});
  }
}
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

export const COOKIE = "hub_phone";
export function cookieToken(req: Pick<IncomingMessage, "headers">): string | undefined {
  const m = String(req.headers.cookie ?? "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})`));
  return m?.[1];
}
export const sessionCookie = (token: string) => `${COOKIE}=${token}; Path=/; Max-Age=${PhoneSessions.DAYS * 86400}; HttpOnly; Secure; SameSite=Strict`;

/** The PIN screen (plain page, no app data in it). */
export function pinPage(appName: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="${esc(appName)}"><link rel="apple-touch-icon" href="/favicon.png">
<title>${esc(appName)}</title><style>
:root{--bg:#f6f3fb;--ink:#2d2a4a;--brand:#4b3f9e;--muted:#6b6790;--bad:#b3261e}
@media (prefers-color-scheme:dark){:root{--bg:#1c1a2b;--ink:#eeeaf8;--brand:#a99cf0;--muted:#a7a3c4;--bad:#ff8a80}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:17px/1.4 -apple-system,system-ui,sans-serif}
form{width:min(320px,100% - 32px);text-align:center}img{width:180px;margin-bottom:12px}
input{width:100%;box-sizing:border-box;font-size:28px;letter-spacing:8px;text-align:center;padding:12px;border:1px solid var(--muted);border-radius:12px;background:transparent;color:var(--ink)}
button{margin-top:14px;width:100%;padding:14px;font-size:17px;border:0;border-radius:12px;background:var(--brand);color:#fff}
p{color:var(--muted)}#err{color:var(--bad);min-height:1.4em}</style></head><body>
<form id="f"><img src="/logo.png" alt="${esc(appName)}"><p>Enter your PIN</p>
<input id="pin" type="password" inputmode="numeric" autocomplete="current-password" pattern="[0-9]*" autofocus>
<div id="err"></div><button>Open</button></form>
<script>document.getElementById("f").addEventListener("submit",async(e)=>{e.preventDefault();const r=await fetch("/phone/pin",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({pin:document.getElementById("pin").value})});const j=await r.json().catch(()=>({}));if(r.ok)location.replace("/");else{document.getElementById("err").textContent=j.error||"That PIN didn't work.";document.getElementById("pin").value="";}});</script>
</body></html>`;
}
