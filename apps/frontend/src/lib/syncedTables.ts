// The Data model's synced tables (GET-1617), as the page shows them: one row per CRM object type the
// sync keeps in the warehouse, named in words ("HubSpot deals"), with its sync line ("Synced 2h ago",
// "Last sync failed"). Pure, so tests/syncedTables.test.ts pins the wording. The data comes from
// GET /api/data-model/synced (apps/api/src/routes/api/dataModel.mjs).
import { t } from "../i18n/i18n.ts";
import { when } from "./format.ts";

export interface SyncedTableIn {
  provider: string;
  object_type: string;
  rows: number;
  fields: number;
  keys?: string[];
  last_fetched_at: string | null;
}
export interface SyncRunIn { status: string; started_at: string | null; finished_at: string | null }
export interface SyncedTablesIn { tables: SyncedTableIn[]; runs: Record<string, SyncRunIn> }

export type SyncTone = "ok" | "warn" | "bad";
export interface SyncLine { text: string; tone: SyncTone }

export interface SyncedRow {
  /** `provider:object_type`, the page's ?object= for this table. Custom object keys never hold a colon. */
  id: string;
  provider: string;
  providerName: string;
  object_type: string;
  label: string;
  rows: number;
  fields: number;
  keys: string[];
  line: SyncLine | null;
}

const PROVIDER_NAMES: Record<string, string> = { hubspot: "HubSpot", salesforce: "Salesforce", pipedrive: "Pipedrive", attio: "Attio" };

/** The provider's own name: "HubSpot". */
export const providerName = (p: string): string => PROVIDER_NAMES[p] ?? (p ? p.charAt(0).toUpperCase() + p.slice(1) : p);

/** A synced table in words: "HubSpot deals", "HubSpot line items". The object type is the provider's word, not translated. */
export const syncedLabel = (provider: string, objectType: string): string =>
  `${providerName(provider)} ${objectType.replace(/_/g, " ").trim()}`;

/** `hubspot:deals` → its parts, or null for a custom object's key. */
export function parseSyncedId(id: string | null | undefined): { provider: string; object_type: string } | null {
  if (!id) return null;
  const at = id.indexOf(":");
  if (at <= 0 || at === id.length - 1) return null;
  return { provider: id.slice(0, at), object_type: id.slice(at + 1) };
}

/** The sync line for a provider's last finished run: "Synced 2h ago", "Synced 2h ago, partly", "Last sync failed". */
export function syncLine(run: SyncRunIn | null | undefined, now: number = Date.now()): SyncLine | null {
  if (!run) return null;
  if (run.status === "failed") return { text: t("dataModel.synced.failed"), tone: "bad" };
  const at = run.finished_at ?? run.started_at;
  const ago = at ? when(at, now) : "";
  // "Yesterday" reads mid-sentence: "Synced yesterday".
  const w = ago ? ago.charAt(0).toLowerCase() + ago.slice(1) : "";
  if (!w) return { text: t("dataModel.synced.syncedNoTime"), tone: run.status === "partial" ? "warn" : "ok" };
  if (run.status === "partial") return { text: t("dataModel.synced.partial", { when: w }), tone: "warn" };
  return { text: t("dataModel.synced.synced", { when: w }), tone: "ok" };
}

// Records first (companies, contacts, deals), then activities, then the rest by name.
const ORDER = ["companies", "contacts", "deals", "calls", "emails", "meetings", "notes", "tasks", "communications"];
const rank = (type: string) => { const i = ORDER.indexOf(type); return i < 0 ? ORDER.length : i; };

/** The page's rows, in a steady order: by provider, then records before activities before the rest. */
export function syncedRows(data: SyncedTablesIn | null | undefined, now: number = Date.now()): SyncedRow[] {
  if (!data?.tables?.length) return [];
  return [...data.tables]
    .sort((a, b) => a.provider.localeCompare(b.provider) || rank(a.object_type) - rank(b.object_type) || a.object_type.localeCompare(b.object_type))
    .map((s) => ({
      id: `${s.provider}:${s.object_type}`,
      provider: s.provider,
      providerName: providerName(s.provider),
      object_type: s.object_type,
      label: syncedLabel(s.provider, s.object_type),
      rows: s.rows,
      fields: s.fields,
      keys: s.keys ?? [],
      line: syncLine(data.runs?.[s.provider], now),
    }));
}

// ── the /data page (GET-1617): every table, and a synced table's columns ─────────────────────

export type TableSource = "builtIn" | "yours" | "synced";

/** What the index reads of an object (hooks/useFields' ObjectDef). */
export interface IndexObjectIn {
  key: string; plural: string; icon?: string; standard: boolean; records: number | null;
  fields: { archived_at?: string | null }[]; archived_at?: string | null;
}

export interface IndexTable {
  /** The table's address under /data: an object's key, or `provider:object_type`. */
  key: string;
  label: string;
  /** An object icon key (components/table/fieldIcons), or "synced". */
  icon: string;
  source: TableSource;
  records: number | null;
  columns: number;
  line: SyncLine | null;
  providerName?: string;
}
export interface IndexGroup { source: TableSource; tables: IndexTable[] }

const BUILT_IN_ORDER = ["company", "person", "deal"];

/** The /data index: Built-in (Companies, People, Deals), Yours (by name, archived left out), Synced. All three, even when empty. */
export function tableIndex(objects: IndexObjectIn[] | null | undefined, synced: SyncedTablesIn | null | undefined, now: number = Date.now()): IndexGroup[] {
  const live = (objects ?? []).filter((o) => !o.archived_at);
  const asTable = (o: IndexObjectIn): IndexTable => ({
    key: o.key, label: o.plural, icon: o.icon ?? "box", source: o.standard ? "builtIn" : "yours",
    records: o.records, columns: o.fields.filter((f) => !f.archived_at).length, line: null,
  });
  const rank = (k: string) => { const i = BUILT_IN_ORDER.indexOf(k); return i < 0 ? BUILT_IN_ORDER.length : i; };
  return [
    { source: "builtIn", tables: live.filter((o) => o.standard).sort((a, b) => rank(a.key) - rank(b.key)).map(asTable) },
    { source: "yours", tables: live.filter((o) => !o.standard).sort((a, b) => a.plural.localeCompare(b.plural)).map(asTable) },
    {
      source: "synced",
      tables: syncedRows(synced, now).map((s) => ({
        key: s.id, label: s.label, icon: "synced", source: "synced" as const, records: s.rows, columns: s.fields, line: s.line, providerName: s.providerName,
      })),
    },
  ];
}

// The columns a synced grid opens with: the names a person looks for first, in this order. The rest
// sit in the Columns picker.
const PREFERRED = [
  "name", "dealname", "firstname", "lastname", "email", "domain", "company", "jobtitle",
  "hs_call_title", "hs_meeting_title", "hs_email_subject", "subject",
  "amount", "dealstage", "pipeline", "closedate", "lifecyclestage", "industry", "city", "country",
  "hs_call_direction", "hs_call_duration", "hs_call_status", "hs_meeting_start_time", "hs_meeting_outcome", "hs_timestamp",
  "createdate", "hs_lastmodifieddate",
];
export const DEFAULT_SHOWN = 6;

/** A synced table's columns: the preferred keys present first, then the rest by name; the first DEFAULT_SHOWN are shown. */
export function syncedColumns(keys: string[]): { order: string[]; shown: string[] } {
  const present = new Set(keys);
  const first = PREFERRED.filter((k) => present.has(k));
  const rest = keys.filter((k) => !first.includes(k)).sort();
  const order = [...first, ...rest];
  return { order, shown: order.slice(0, DEFAULT_SHOWN) };
}

/** One cell of a synced grid, as text: empty for no value, JSON for anything that is not plain. */
export function cellText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try { return JSON.stringify(v); } catch { return ""; }
}
