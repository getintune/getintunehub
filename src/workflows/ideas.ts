import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Hub } from "../hub.js";

/**
 * Ideas and brain dump (her pick, 2026-12-02): type or speak anything on her mind. "Save idea" keeps it here; "Sort it"
 * splits a brain dump into separate items she can send to My five, Motion, or keep as ideas. Sorting happens on her Mac
 * (no Gemini: a brain dump can mention clients). "Sort in Claude" hands it to her own Claude app instead.
 */
export interface Idea {
  id: string;
  text: string;
  at: string;
}
const file = (hub: Hub) => path.join(hub.cfg.stateDir, "ideas.json");

export function readIdeas(hub: Hub): Idea[] {
  try {
    return existsSync(file(hub)) ? JSON.parse(readFileSync(file(hub), "utf8")) : [];
  } catch {
    return [];
  }
}
function save(hub: Hub, ideas: Idea[]) {
  mkdirSync(hub.cfg.stateDir, { recursive: true });
  writeFileSync(file(hub), JSON.stringify(ideas, null, 2));
}
export function addIdea(hub: Hub, text: string, now = new Date()): Idea[] {
  const t = text.trim().slice(0, 2000);
  if (!t) throw new Error("Type or say your idea first.");
  const ideas = [{ id: randomBytes(4).toString("hex"), text: t, at: now.toISOString() }, ...readIdeas(hub)];
  save(hub, ideas);
  return ideas;
}
export function removeIdea(hub: Hub, id: string): Idea[] {
  const ideas = readIdeas(hub).filter((i) => i.id !== id);
  save(hub, ideas);
  return ideas;
}

/** A brain dump, one item per line, bullet, or sentence ("call Jess. send invoice; book dentist" -> 3 items). */
export function splitDump(text: string, max = 30): string[] {
  return text
    .split(/\n+|;\s*|(?<=[.!?])\s+(?=[A-Z0-9])|\s+(?:and then|also)\s+/i)
    .map((s) => s.replace(/^\s*(?:[-*•·]|\d+[.)])\s*/, "").replace(/[.;,\s]+$/, "").trim())
    .filter((s) => s.length > 2)
    .slice(0, max);
}
