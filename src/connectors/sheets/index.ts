import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { google } from "googleapis";
import type { Config } from "../../core/config.js";
import { friendlyGoogleError, GoogleAuth, SCOPES } from "../google/auth.js";

/**
 * Google Sheets, read-only: the GIT Schedule sheet her VA keeps (Sub Recon, Monthly Hours by site & Invoicing).
 * Uses the app's one Google sign-in (Connect Gmail), which asks for read-only Sheets access.
 */
export interface SheetsClient {
  readonly kind: "mock" | "google";
  connected(): boolean;
  /** Cell values of one tab (as shown in the sheet), row by row. */
  values(spreadsheetId: string, tab: string): Promise<string[][]>;
}

export class GoogleSheets implements SheetsClient {
  readonly kind = "google" as const;
  constructor(private auth: GoogleAuth) {}
  connected() {
    return this.auth.connected() && this.auth.hasScope(SCOPES.sheets);
  }
  async values(spreadsheetId: string, tab: string) {
    if (!this.auth.connected()) throw new Error("Google isn't connected yet. Double-click Connect Gmail in the app's folder.");
    if (!this.auth.hasScope(SCOPES.sheets))
      throw new Error("The app can't read Google Sheets yet. In the Get In Tune Hub folder, right-click Connect Gmail → Open and sign in again (it adds Sheets).");
    const sheets = google.sheets({ version: "v4", auth: this.auth.client() });
    try {
      const r = await sheets.spreadsheets.values.get({ spreadsheetId, range: `'${tab.replace(/'/g, "''")}'`, valueRenderOption: "FORMATTED_VALUE" });
      return (r.data.values ?? []).map((row) => row.map((c) => String(c ?? "")));
    } catch (e) {
      const msg = friendlyGoogleError((e as Error).message);
      if (/has not been used|is disabled/i.test(msg)) {
        // Google's message names the app's own project and links to its Sheets API page: give her that exact link.
        const link = msg.match(/https:\/\/console\.(?:developers|cloud)\.google\.com\/apis\/api\/sheets\.googleapis\.com\/overview\?project=[\w-]+/)?.[0];
        throw new Error(
          link
            ? `Google Sheets isn't turned on in the app's Google project yet. Open this link (signed in as your Gmail), click Enable, wait 2 minutes, then press Refresh from the sheet: ${link}`
            : "Google Sheets isn't turned on for the app yet. Run Connect Gmail again: step 5 turns it on (check Get In Tune Hub is the project at the top of that page).",
        );
      }
      if (/Unable to parse range/i.test(msg)) throw new Error(`The GIT Schedule sheet has no tab named "${tab}". If it was renamed, tell Claude the new name.`);
      throw new Error(msg);
    }
  }
}

/** Practice sheet (fixtures/git-schedule.json): made-up sites, subs and hours in the same layout as hers. */
export class MockSheets implements SheetsClient {
  readonly kind = "mock" as const;
  constructor(private fixture: string) {}
  connected() {
    return true;
  }
  async values(_id: string, tab: string) {
    const j = existsSync(this.fixture) ? JSON.parse(readFileSync(this.fixture, "utf8")) : {};
    const rows = j.tabs?.[tab];
    if (!rows) throw new Error(`The practice sheet has no tab named "${tab}".`);
    return rows as string[][];
  }
}

export function makeSheets(cfg: Config): SheetsClient {
  if (cfg.gmail.driver === "google")
    return new GoogleSheets(new GoogleAuth({ clientId: cfg.gmail.clientId, clientSecret: cfg.gmail.clientSecret, tokenFile: cfg.gmail.tokenFile, address: cfg.gmail.address }));
  return new MockSheets(path.join(cfg.hubRoot, "fixtures", "git-schedule.json"));
}
