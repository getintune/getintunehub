import { agentEndpoint } from "./agent/env.js";
import { makeGemini, type GeminiClient } from "./connectors/gemini/index.js";
import { makeTravel, type TravelClient } from "./connectors/travel/index.js";
import path from "node:path";
import { CliApprover, type Approver } from "./core/approval.js";
import { loadConfig, type Config } from "./core/config.js";
import { makeGmail, type MailClient } from "./connectors/gmail/index.js";
import { makeCalendar, type CalendarClient } from "./connectors/calendar/index.js";
import { makeTasks, type TasksClient } from "./connectors/tasks/index.js";
import { makeLists, type ListsClient } from "./connectors/lists/index.js";
import { makeWorkMail, type WorkMailClient } from "./connectors/outlook/index.js";
import { makeMotion, type MotionClient } from "./connectors/motion/index.js";
import { makeSheets, type SheetsClient } from "./connectors/sheets/index.js";
import { makeWave, type WaveClient } from "./connectors/wave/index.js";

/** Everything a workflow or agent tool needs, in one place. Tests build one from mocks. */
export interface Hub {
  cfg: Config;
  /** Her lists: one per program (therapy, coaching, workshop, ...). */
  lists: ListsClient;
  /** Work email (Outlook / Microsoft 365), read-only. */
  outlook: WorkMailClient;
  gmail: MailClient;
  calendar: CalendarClient;
  /** Motion: her tasks (and the team's), scheduled by Motion. */
  motion: MotionClient;
  tasks: TasksClient;
  /** Google Sheets, read-only (the GIT Schedule sheet). */
  sheets: SheetsClient;
  /** Wave: draft site invoices, only after she says Yes. */
  wave: WaveClient;
  travel: TravelClient;
  /** Google Gemini, behind the app's own agent (off without GEMINI_API_KEY). */
  gemini: GeminiClient;
  approver: Approver;
  say: (msg: string) => void;
}

export function makeHub(cfg: Config = loadConfig(), approver: Approver = new CliApprover()): Hub {
  return {
    cfg,
    lists: makeLists(cfg),
    outlook: makeWorkMail(cfg),
    gmail: makeGmail(cfg),
    calendar: makeCalendar(cfg),
    motion: makeMotion(cfg),
    tasks: makeTasks(cfg),
    sheets: makeSheets(cfg),
    wave: makeWave(cfg),
    travel: makeTravel(cfg),
    gemini: makeGemini(cfg),
    approver,
    say: (m) => console.log(m),
  };
}

export function describe(hub: Hub): string[] {
  const c = hub.cfg;
  return [
    `mode        ${c.mode}`,
    `for         ${c.profile.owner}, ${c.profile.business} (${c.profile.timeZone})`,
    `lists       ${hub.lists.kind === "mock" ? "practice data" : path.join(c.dataDir, "lists.json")}`,
    `agent       ${c.geminiApiKey ? `Gemini on (${c.model}), requests go to ${agentEndpoint()}` : "off (no GEMINI_API_KEY in .env): Claude buttons open the Claude app"}`,
    `outlook     ${hub.outlook.kind === "mock" ? "practice mail" : `${hub.cfg.outlook.mailboxes.join(", ")}${hub.outlook.connected() ? "" : "  (!) not signed in: Connect Outlook"}`}`,
    `gmail       ${hub.gmail.kind}${hub.gmail.kind === "mock" ? `  (drafts go to ${path.join(c.stateDir, "outbox")})` : ` ${c.gmail.address}`}`,
    `calendar    ${hub.calendar.kind}${hub.calendar.kind === "google" && !hub.calendar.connected() ? "  (!) reconnect Google to add Calendar" : ""}`,
    `motion      ${hub.motion.kind === "mock" ? "practice tasks" : "connected"}`,
    `sheets      ${hub.sheets.kind === "mock" ? "practice GIT Schedule" : hub.sheets.connected() ? "GIT Schedule (read-only)" : "(!) reconnect Google (Connect Gmail) to read the GIT Schedule sheet"}`,
    `wave        ${hub.wave.kind === "mock" ? "practice invoices" : hub.wave.connected() ? "connected (drafts only)" : "not connected: Connect Wave"}`,
    `tasks       ${hub.tasks.kind}${hub.tasks.kind === "google" && !hub.tasks.connected() ? "  (!) reconnect Google to add Tasks" : ""}`,
  ];
}
