import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { requestAllowed } from "../src/server/guard.js";
import { cookieToken, hashPin, isFunnel, isRemote, PhoneSessions, PinLock, pinMatches, sessionCookie, validPin } from "../src/server/phone.js";
import { findTailscale, tailscaleHost } from "../src/cli/connect.js";

const MAC = "marlys-mac.tail1234.ts.net";
const req = (method: string, headers: Record<string, string>) => ({ method, headers });

describe("iPhone access", () => {
  it("lets in the Mac's Tailscale address only when iPhone access is on", () => {
    expect(requestAllowed(req("GET", { host: MAC }), 4317, MAC).ok).toBe(true);
    expect(requestAllowed(req("POST", { host: MAC, origin: `https://${MAC}`, "content-type": "application/json" }), 4317, MAC).ok).toBe(true);
    expect(requestAllowed(req("GET", { host: MAC }), 4317).ok).toBe(false);
    expect(requestAllowed(req("POST", { host: MAC, origin: `http://${MAC}`, "content-type": "application/json" }), 4317, MAC).ok).toBe(false);
    expect(requestAllowed(req("POST", { host: "127.0.0.1:4317", origin: "https://evil.ts.net", "content-type": "application/json" }), 4317, MAC).ok).toBe(false);
    expect(requestAllowed(req("GET", { host: "other-mac.tail1234.ts.net" }), 4317, MAC).ok).toBe(false);
  });

  it("treats anything that came through Tailscale (or any proxy) as the phone, so it needs the PIN", () => {
    expect(isRemote({ headers: { host: "127.0.0.1:4317" } })).toBe(false);
    expect(isRemote({ headers: { host: MAC } })).toBe(true);
    expect(isRemote({ headers: { host: "127.0.0.1:4317", "x-forwarded-for": "100.101.102.103" } })).toBe(true);
    expect(isRemote({ headers: { host: "127.0.0.1:4317", "tailscale-user-login": "someone@example.com" } })).toBe(true);
    expect(isFunnel({ headers: { "tailscale-funnel-request": "?1" } })).toBe(true);
  });

  it("checks the PIN against a salted hash, and locks after 5 wrong tries", () => {
    const h = hashPin("246810");
    expect(h).not.toContain("246810");
    expect(pinMatches("246810", h)).toBe(true);
    expect(pinMatches("246811", h)).toBe(false);
    expect(validPin("1234")).toBe(false);
    expect(validPin("123456")).toBe(true);
    let t = 0;
    const lock = new PinLock(() => t);
    for (let i = 0; i < 4; i++) lock.failed();
    expect(lock.locked()).toBe(0);
    lock.failed();
    expect(lock.locked()).toBe(15);
    t += 16 * 60000;
    expect(lock.locked()).toBe(0);
  });

  it("keeps a phone signed in for 30 days with a private cookie, and signs everyone out when the PIN changes", () => {
    let t = 0;
    const s = new PhoneSessions(path.join(mkdtempSync(path.join(tmpdir(), "hub-phone-")), "s.json"), () => t);
    const token = s.create();
    const cookie = sessionCookie(token);
    expect(cookie).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    expect(cookieToken({ headers: { cookie: `other=1; ${cookie.split(";")[0]}` } })).toBe(token);
    expect(s.valid(token)).toBe(true);
    expect(s.valid("f".repeat(64))).toBe(false);
    t += 31 * 864e5;
    expect(s.valid(token)).toBe(false);
    const again = s.create();
    s.clear();
    expect(s.valid(again)).toBe(false);
  });

  it("reads the Mac's Tailscale name and finds the tailscale command", () => {
    expect(tailscaleHost(JSON.stringify({ BackendState: "Running", Self: { DNSName: "Marlys-Mac.tail1234.ts.net." } }))).toBe(MAC);
    expect(tailscaleHost(JSON.stringify({ BackendState: "NeedsLogin", Self: { DNSName: "x.ts.net." } }))).toBe("");
    expect(tailscaleHost("not json")).toBe("");
    expect(findTailscale((f) => f === "/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/bin")).toBe("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
    expect(findTailscale(() => false, "/usr/bin")).toBeNull();
  });
});
