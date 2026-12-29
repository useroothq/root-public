// Pure helpers for Inbox Commitments (GET-1943): Linear key parsing, safe link guard,
// and ready-to-paste coding agent brief builder.
import type { TaskRecord } from "../tasks/taskModel.ts";

const LINEAR_KEY_RE = /^([A-Z][A-Z0-9]{1,9}-\d{1,7})$/i;
const LINEAR_URL_RE = /^https?:\/\/linear\.app\/(?:[a-z0-9_-]+\/)?issue\/([A-Z][A-Z0-9]{1,9}-\d{1,7})(?:\/[^?#]*)?(?:[?#].*)?$/i;

/** Parse comma/whitespace-separated Linear keys or issue URLs into canonical keys. */
export function parseLinearInput(raw: string): { keys: string[]; invalid: string[] } {
  const parts = raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const keys: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    const m = LINEAR_KEY_RE.exec(p) ?? LINEAR_URL_RE.exec(p);
    if (!m) {
      invalid.push(p);
      continue;
    }
    const key = m[1].toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return { keys, invalid };
}

export function splitTaskId(id: string): { entityId: string; property: string } | null {
  const at = id.indexOf(":");
  if (at <= 0) return null;
  return { entityId: id.slice(0, at), property: id.slice(at + 1) };
}

export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed) || (trimmed.startsWith("/") && !trimmed.startsWith("//"))) return trimmed;
  return null;
}

/** Ready-to-paste prompt for any coding agent to work on this commitment and close the loop in Root. */
export function buildAgentPrompt(t: Pick<TaskRecord, "id" | "title" | "company" | "internal" | "source_title" | "linear_issues" | "progress_note" | "quote">): string {
  const lines = [`Work on this commitment: ${t.title}`];
  if (t.company) lines.push(`Context: ${t.internal ? "Internal" : t.company}${t.source_title ? ` (${t.source_title})` : ""}`);
  else if (t.source_title) lines.push(`Source: ${t.source_title}`);
  if (t.linear_issues?.length) lines.push(`Linked Linear issues: ${t.linear_issues.join(", ")}`);
  if (t.progress_note) lines.push(`Current note: ${t.progress_note}`);
  if (t.quote) lines.push(`Quote: "${t.quote}"`);
  lines.push(
    `When you create or link Linear issues, update progress, or finish this, call Root MCP \`tasks\` with action "update", id "${t.id}", add_linear_issues / progress_note, and status "done" when shipped.`,
  );
  return lines.join("\n");
}
