import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { loadConfig } from "../core/config.js";
import { GoogleGmail, openBrowser } from "../connectors/gmail/google.js";

/** Guided set-up for Gmail and Outlook: opens the right pages, takes the values, saves them to .env, tests them. */

function envPath() {
  return path.join(loadConfig().hubRoot, ".env");
}

export function setEnv(values: Record<string, string>, file = envPath()) {
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  for (const [k, v] of Object.entries(values)) {
    const i = lines.findIndex((l) => l.startsWith(`${k}=`));
    if (i >= 0) lines[i] = `${k}=${v}`;
    else lines.push(`${k}=${v}`);
  }
  writeFileSync(file, lines.join("\n").replace(/\n*$/, "\n"));
  for (const [k, v] of Object.entries(values)) process.env[k] = v;
}

async function ask(q: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(q)).trim();
  } finally {
    rl.close();
  }
}

function step(n: number, text: string) {
  console.log(`\n${n}. ${text}`);
}

/** Google's "Download JSON" for a Desktop client lands in Downloads as client_secret_<id>.json. */
function findClientJson(): { id: string; secret: string; file: string } | null {
  const dl = path.join(process.env.HOME || process.env.USERPROFILE || ".", "Downloads");
  if (!existsSync(dl)) return null;
  const files = readdirSync(dl)
    .filter((f) => /^client_secret_.*\.json$/i.test(f))
    .map((f) => path.join(dl, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const file of files) {
    try {
      const j = JSON.parse(readFileSync(file, "utf8"));
      const c = j.installed ?? j.web;
      if (c?.client_id && c?.client_secret) return { id: c.client_id, secret: c.client_secret, file };
    } catch {
      /* not one of Google's files */
    }
  }
  return null;
}

export async function connectGmail() {
  const cfg = loadConfig();
  const app = cfg.profile.appName;
  console.log(`Connecting Gmail (${cfg.gmail.address}) for ${app}'s Gmail tab: reading, drafts, archive/labels, and sending when you press Send.`);
  if (!cfg.gmail.clientId) {
    console.log(`Google needs a one-time 'app' entry for ${app}. Each page opens in your browser; sign in as ${cfg.gmail.address}.`);
    step(1, `Create a project named ${app} (Create).`);
    openBrowser("https://console.cloud.google.com/projectcreate");
    await ask("   Press Enter when it's created... ");
    step(2, `Make sure ${app} is the selected project at the top, then click Enable on the Gmail API.`);
    openBrowser("https://console.cloud.google.com/apis/library/gmail.googleapis.com");
    await ask("   Press Enter when it says API enabled... ");
    step(3, `Click Get started: app name ${app}, your email, Audience = External (a personal Gmail can't pick Internal), your email again, agree, Create.`);
    console.log(`   Then click Audience on the left, click Publish app, and Confirm. (Without this, Google signs the app out every 7 days.)`);
    openBrowser("https://console.cloud.google.com/auth/overview");
    await ask("   Press Enter when it's done... ");
    step(4, `Create client: Application type = Desktop app, name ${app}, Create. Then click Download JSON.`);
    openBrowser("https://console.cloud.google.com/auth/clients/create");
    await ask("   Press Enter once the JSON file is downloaded (or if you'd rather paste the ID and secret)... ");

    let creds = findClientJson();
    if (creds) console.log(`   Found ${path.basename(creds.file)} in Downloads.`);
    else {
      const id = await ask("   Paste the Client ID: ");
      const secret = await ask("   Paste the Client secret: ");
      if (!id || !secret) throw new Error("No client ID / secret; run Connect Gmail again when you have them.");
      creds = { id, secret, file: "" };
    }
    setEnv({ GOOGLE_CLIENT_ID: creds.id, GOOGLE_CLIENT_SECRET: creds.secret });
  }

  // Calendar, Tasks and Sheets are APIs of their own: each needs one Enable click in the same Google project.
  step(5, `Turn on the Google Calendar API, the Google Tasks API and the Google Sheets API: click Enable on each page that opens (check ${app} is the project at the top).`);
  openBrowser("https://console.cloud.google.com/apis/library/calendar-json.googleapis.com");
  openBrowser("https://console.cloud.google.com/apis/library/tasks.googleapis.com");
  openBrowser("https://console.cloud.google.com/apis/library/sheets.googleapis.com");
  await ask("   Press Enter when all three say API enabled (or Manage)... ");

  console.log(`\n   Optional: publish ${app} so Google doesn't sign you out every 7 days. On the page that opens, if it says "Testing" and Publish app is clickable, click Publish app → Confirm.`);
  console.log(`   If Publish app is greyed out, skip it for now: Google wants a home page and privacy policy link (Branding page) first. Everything still works; you'll just sign in again once a week.`);
  openBrowser("https://console.cloud.google.com/auth/audience");
  await ask("   Press Enter to go on to signing in... ");
  step(6, "Sign in to Google in the browser window that opens and click Allow (Gmail, Calendar, Tasks, and reading your Google Sheets).");
  console.log(`   If Google says "Google hasn't verified this app": that's expected for your own app. Click Advanced → Go to ${app} → Continue.`);
  const c = loadConfig();
  const gmail = new GoogleGmail({ clientId: c.gmail.clientId, clientSecret: c.gmail.clientSecret, tokenFile: c.gmail.tokenFile, address: c.gmail.address });
  await gmail.login();
  const sent = await gmail.search("in:sent", 1);
  console.log(`\nGmail is connected. Latest sent email: "${sent[0]?.subject ?? "(none)"}".`);
  const { GoogleCalendar } = await import("../connectors/calendar/index.js");
  const { GoogleTasks } = await import("../connectors/tasks/index.js");
  const { GoogleAuth } = await import("../connectors/google/auth.js");
  const auth = new GoogleAuth({ clientId: c.gmail.clientId, clientSecret: c.gmail.clientSecret, tokenFile: c.gmail.tokenFile, address: c.gmail.address });
  try {
    const cals = await new GoogleCalendar(auth).calendars();
    console.log(`Google Calendar is connected (${cals.length} calendar${cals.length === 1 ? "" : "s"}).`);
  } catch (e) {
    console.log(`Google Calendar didn't answer: ${(e as Error).message}\n  If it says the API isn't enabled, enable it (step 5) and run Connect Gmail again.`);
  }
  try {
    const lists = await new GoogleTasks(auth).lists();
    console.log(`Google Tasks is connected (${lists.map((l) => l.title).join(", ")}).`);
  } catch (e) {
    console.log(`Google Tasks didn't answer: ${(e as Error).message}\n  If it says the API isn't enabled, enable it (step 5) and run Connect Gmail again.`);
  }
  console.log(`Restart ${app} (close its window, open it again) to use it.`);
}

/**
 * Outlook (Microsoft 365), read-only: a one-time "app registration" in her own Microsoft 365, then a sign-in
 * with a short code. She's the admin of her Microsoft 365, so she can approve it herself.
 */
export async function connectOutlook() {
  const cfg = loadConfig();
  const app = cfg.profile.appName;
  console.log(`Connecting your work email (${cfg.outlook.mailboxes.join(" and ")}) to ${app}. It only READS mail: it can't send, move or delete anything.`);
  if (!cfg.outlook.clientId) {
    console.log("\nMicrosoft needs a one-time 'app registration'. Each page opens in your browser; sign in with your Microsoft 365 admin account.");
    step(1, `Click "+ New registration". Name: ${app}. Supported account types: "Single tenant only - <your organization>" (older screens call it "Accounts in this organizational directory only"). Leave Redirect URI empty. Click Register.`);
    openBrowser("https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade");
    await ask("   Press Enter when it's registered... ");
    const id = await ask('2. On the page that opened, copy the "Application (client) ID" and paste it here: ');
    const tenant = await ask('3. Copy the "Directory (tenant) ID" and paste it here: ');
    if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(tenant)) throw new Error("Those don't look like Microsoft IDs (they look like 1a2b3c4d-....). Run Connect Outlook again and copy them once more.");
    step(4, 'In the left menu under Manage, click "Authentication" (maybe "Authentication (Preview)"). Newer page: open the "Settings" tab and turn on "Allow public client flows". Older page: at the bottom, under "Advanced settings", set "Enable the following mobile and desktop flows" to Yes. Click Save. (Not there? Left menu "Manifest": set "allowPublicClient": true, Save.)');
    await ask("   Press Enter when saved... ");
    step(5, 'Click "API permissions" > "+ Add a permission" > Microsoft Graph > Delegated permissions. Tick Mail.Read, Mail.Read.Shared and Calendars.Read, then "Add permissions". Then click "Grant admin consent for ..." and Yes.');
    await ask("   Press Enter when the permissions show a green tick... ");
    setEnv({ MS_CLIENT_ID: id, MS_TENANT: tenant });
  } else {
    console.log("\nYour app registration is already there. One check first (your Outlook calendar needs it):");
    step(1, `In ${app}'s page (opening now): "API permissions" > "+ Add a permission" > Microsoft Graph > Delegated permissions. Make sure Mail.Read, Mail.Read.Shared and Calendars.Read are all listed (add any that aren't), then click "Grant admin consent for ..." and Yes.`);
    openBrowser(`https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/CallAnApi/appId/${cfg.outlook.clientId}`);
    await ask("   Press Enter when all three show a green tick... ");
  }
  const c = loadConfig({ ...process.env, MS_CLIENT_ID: cfg.outlook.clientId || loadEnvValue("MS_CLIENT_ID"), MS_TENANT: loadEnvValue("MS_TENANT") || cfg.outlook.tenant, HUB_MODE: "live" });
  const { GraphMail } = await import("../connectors/outlook/index.js");
  const g = new GraphMail({ clientId: c.outlook.clientId, tenant: c.outlook.tenant, tokenFile: c.outlook.tokenFile, mailboxes: c.outlook.mailboxes });
  await g.login((code, url) => {
    console.log(`\n6. Sign in: on the page that opens, type this code: ${code}\n   Then sign in as ${c.outlook.mailboxes[0]} and click Accept.`);
    openBrowser(url);
  });
  for (const mb of c.outlook.mailboxes) {
    try {
      const l = await g.list({ mailbox: mb, max: 1 });
      console.log(`${mb}: connected. Newest email: "${l[0]?.subject ?? "(empty inbox)"}".`);
    } catch (e) {
      console.log(`${mb}: ${(e as Error).message}`);
    }
  }
  console.log(`\nRestart ${app} (close its window, open it again) to use it.`);
}

function loadEnvValue(k: string): string {
  try {
    return readFileSync(envPath(), "utf8").match(new RegExp(`^${k}=(.*)$`, "m"))?.[1]?.trim() ?? "";
  } catch {
    return "";
  }
}

/** Motion: paste the API key from Motion's settings; it's tested, then saved to .env on this Mac only. */
export async function connectMotion() {
  const app = loadConfig().profile.appName;
  console.log(`Connecting Motion to ${app}. The app shows what Motion scheduled and adds tasks only when you say Yes. It never moves, edits or deletes Motion tasks.`);
  step(1, 'In Motion (signed in), open Settings, find "API" (it may be under "API & Integrations"), and click "Create API key". Name it ' + app + ", then copy the key.");
  openBrowser("https://app.usemotion.com/web/settings/api");
  const key = await ask("\n2. Paste the key here and press Enter: ");
  if (!key) throw new Error("No key; double-click Connect Motion again when you have it.");
  const { LiveMotion } = await import("../connectors/motion/index.js");
  const tasks = await new LiveMotion({ apiKey: key, workspaceId: "" }).tasks();
  setEnv({ MOTION_API_KEY: key });
  console.log(`\nMotion is connected: you have ${tasks.length} open task${tasks.length === 1 ? "" : "s"}.`);
  console.log(`Restart ${app} (close its window, open it again) to use it.`);
}

/**
 * Wave (site invoices): an access token from Wave's developer portal, tested, then saved to .env with the business it's
 * for. The app only ever makes DRAFT invoices in Wave, after she says Yes.
 */
export async function connectWave() {
  const app = loadConfig().profile.appName;
  console.log(`Connecting Wave to ${app}. It makes DRAFT site invoices only, after you say Yes; your VA reviews and sends them from Wave. It never sends, changes or deletes anything in Wave.`);
  step(1, `On the page that opens, sign in with your Wave login. Open "Manage Applications", create an application named ${app}, then on its page create a Full Access Token and copy it.`);
  console.log("   If you can't find it, take a screenshot of the page and send it to Claude.");
  openBrowser("https://developer.waveapps.com/");
  const token = await ask("\n2. Paste the token here and press Enter: ");
  if (!token) throw new Error("No token; double-click Connect Wave again when you have it.");
  const { LiveWave } = await import("../connectors/wave/index.js");
  const all = await new LiveWave({ token, businessId: "" }).businesses();
  if (!all.length) throw new Error("Wave accepted the token but shows no business for it.");
  let biz = all[0];
  if (all.length > 1) {
    console.log("\n3. Which business are the site invoices for?");
    all.forEach((b, i) => console.log(`   ${i + 1}. ${b.name}`));
    biz = all[Math.max(0, Math.min(all.length - 1, Number(await ask("   Type its number and press Enter: ")) - 1))] ?? all[0];
  }
  const w = new LiveWave({ token, businessId: biz.id });
  const [customers, products] = await Promise.all([w.customers(), w.products()]);
  setEnv({ WAVE_ACCESS_TOKEN: token, WAVE_BUSINESS_ID: biz.id });
  console.log(`\nWave is connected: ${biz.name}, ${customers.length} customer${customers.length === 1 ? "" : "s"}, ${products.length} product${products.length === 1 ? "" : "s"} or service${products.length === 1 ? "" : "s"}.`);
  console.log(`Restart ${app} (close its window, open it again), then open Site invoices.`);
}

/** Gemini (the app's own agent, free tier): paste the key from Google AI Studio; it's tested, then saved to .env. */
export async function connectGemini() {
  const cfg = loadConfig();
  console.log(`Connecting Google Gemini to ${cfg.profile.appName} (free tier), so Ask and Plan my day run inside the app.`);
  console.log("Note: on Gemini's free tier Google may use what's sent to improve its products. Grow Therapy email and therapy clients' notes are never sent, and background features start off.");
  step(1, 'In the page that opens (sign in with your Google account), click "Create API key", then copy it.');
  openBrowser("https://aistudio.google.com/apikey");
  const key = await ask("\n2. Paste the key here and press Enter: ");
  if (!key) throw new Error("No key; double-click Connect Gemini again when you have it.");
  const { LiveGemini } = await import("../connectors/gemini/index.js");
  const r = await new LiveGemini(key).generate({ model: cfg.fastModel, system: "Reply with one word.", contents: [{ role: "user", parts: [{ text: "Say ready." }] }] }).catch((e) => {
    throw new Error(`${(e as Error).message}\nCopy this message to Claude.`);
  });
  // Also replace any old Claude model names in .env (from before the switch) with the Gemini ones.
  // Check the main model too, and save the ones that answered (Google retires models; the app switches on its own).
  const gm = new LiveGemini(key);
  const fast = (await gm.generate({ model: cfg.fastModel, system: "Reply with one word.", contents: [{ role: "user", parts: [{ text: "Say ready." }] }] })).model ?? cfg.fastModel;
  const main = (await gm.generate({ model: cfg.model, system: "Reply with one word.", contents: [{ role: "user", parts: [{ text: "Say ready." }] }] })).model ?? cfg.model;
  setEnv({ GEMINI_API_KEY: key, HUB_MODEL: main, HUB_FAST_MODEL: fast });
  console.log(`Using ${main} (Ask, Plan my day) and ${fast} (routine work).`);
  console.log(`\nGemini is connected (it said: "${r.text.trim().slice(0, 40)}").`);
  console.log(`Restart ${cfg.profile.appName} (close its window, open it again) to use it.`);
}

/** Her Mac's Tailscale name from `tailscale status --json` ("" when Tailscale isn't signed in and running). */
export function tailscaleHost(statusJson: string): string {
  try {
    const s = JSON.parse(statusJson);
    if (s.BackendState !== "Running") return "";
    return String(s.Self?.DNSName ?? "").toLowerCase().replace(/\.$/, "");
  } catch {
    return "";
  }
}

/** Where the tailscale command is on a Mac (the App Store and standalone apps both carry it inside the app). */
export function findTailscale(exists = existsSync, envPath = process.env.PATH ?? ""): string | null {
  for (const dir of envPath.split(":")) if (dir && exists(path.join(dir, "tailscale"))) return path.join(dir, "tailscale");
  const app = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
  return exists(app) ? app : null;
}

/**
 * iPhone access (Option 1, chosen 2026-12-02): Tailscale links her iPhone and Mac privately; `tailscale serve` passes
 * https://<her-mac>.ts.net to the app on this Mac (only devices signed in to her Tailscale can reach it, never the
 * open internet), and the app asks for her PIN.
 */
export async function connectPhone() {
  const { spawnSync } = await import("node:child_process");
  const cfg = loadConfig();
  const app = cfg.profile.appName;
  const port = Number(process.env.HUB_PORT || 4317);
  console.log(`Turning on iPhone access for ${app}. Tailscale (free) makes a private link between your Mac and your iPhone; nobody else can reach the app.`);

  let ts = findTailscale();
  if (!ts) {
    step(1, "Install Tailscale on this Mac: on the page that opens, download it for macOS and install it. Open it, click Log in, and sign in (Google is fine).");
    openBrowser("https://tailscale.com/download/mac");
    await ask("   Press Enter when Tailscale is installed and signed in... ");
    ts = findTailscale();
    if (!ts) throw new Error("I can't find Tailscale yet. Make sure it's in Applications, open it once, then open Turn On iPhone Access again.");
  }
  let host = tailscaleHost(spawnSync(ts, ["status", "--json"], { encoding: "utf8" }).stdout ?? "");
  while (!host) {
    await ask("\n   Tailscale isn't signed in yet. Click the Tailscale icon at the top of your screen, Log in, then press Enter here... ");
    host = tailscaleHost(spawnSync(ts, ["status", "--json"], { encoding: "utf8" }).stdout ?? "");
  }
  console.log(`   Your Mac's private address: https://${host}`);

  step(2, `Connecting that address to ${app}. If it shows a link to turn on HTTPS or Serve, open the link, click Enable, and come back.`);
  const serve = spawnSync(ts, ["serve", "--bg", String(port)], { stdio: "inherit" });
  if (serve.status !== 0) throw new Error("Tailscale couldn't connect the address. Copy what it said above to Claude.");

  step(3, "Choose a PIN (6 to 8 numbers) for opening the app on your phone. Your Mac doesn't ask for it, only your phone.");
  const { hashPin, validPin, PhoneSessions } = await import("../server/phone.js");
  let pin = "";
  while (!validPin(pin)) {
    pin = await ask("   PIN: ");
    if (!validPin(pin)) console.log("   Use 6 to 8 numbers.");
    else if ((await ask("   Type it again: ")) !== pin) {
      console.log("   Those didn't match. Let's try again.");
      pin = "";
    }
  }
  setEnv({ HUB_PHONE_HOST: host, HUB_PHONE_PIN_HASH: hashPin(pin) });
  new PhoneSessions(path.join(cfg.stateDir, "phone-sessions.json")).clear();
  console.clear();
  console.log(`iPhone access is on. On your iPhone:
  1. Install Tailscale from the App Store and sign in with the same account as on this Mac.
  2. In Safari, go to:  https://${host}
  3. Type your PIN. Then tap Share → Add to Home Screen, for an icon like an app.

Your Mac needs to be on, awake and running ${app} for your phone to reach it.
Restart ${app} now (close its window, open it again) to use it.`);
}
