// The table a Play's run saved, as the Play page shows it (GET-1538): which columns, in what order,
// what each cell reads, which cells are links, and the selected rows as CSV. Pure and alias-free so
// node --test can pin it; components/PlayOutputTable.tsx only draws it.

export type PlayField = { key: string; label: string };
export type PlayRow = { id: string; name: string; values?: Record<string, unknown> | null };
/** `first` / `last` split the record's name; `name` is the record's name whole; `field` reads values[key]. */
export type PlayColumn = { key: string; label: string; kind: "first" | "last" | "name" | "field" };

const NAME_FIELD = /^(name|full_name)$/;
const FIRST_FIELD = /^first_?name$/;
const LAST_FIELD = /^(last_?name|surname)$/;
const PERSON_FIELD = /^(title|job_title|role|position|headline|seniority)$|linkedin/;
const EMAIL_FIELD = /e_?mail/;
const LINKEDIN_FIELD = /linkedin/;
const DOMAIN_FIELD = /^(company_)?(domain|website)$/;

/** A table of people, not companies: it carries a title or a LinkedIn profile, or split names. Pure. */
export function isPersonTable(fields: PlayField[]): boolean {
  return fields.some(f => PERSON_FIELD.test(f.key) || FIRST_FIELD.test(f.key) || LAST_FIELD.test(f.key));
}

/**
 * The columns in the order the table shows them: the name first (First name and Last name for
 * people, one Name for anything else), then Email, then the rest as the table has them, and the
 * LinkedIn profile and the domain last. The record's own `name` field is the name column, never a
 * second one. Pure.
 */
export function playColumns(fields: PlayField[]): PlayColumn[] {
  const person = isPersonTable(fields);
  const rest = fields.filter(f => !NAME_FIELD.test(f.key) && !(person && (FIRST_FIELD.test(f.key) || LAST_FIELD.test(f.key))));
  const email = rest.filter(f => EMAIL_FIELD.test(f.key));
  const linkedin = rest.filter(f => !EMAIL_FIELD.test(f.key) && LINKEDIN_FIELD.test(f.key));
  const domain = rest.filter(f => !EMAIL_FIELD.test(f.key) && !LINKEDIN_FIELD.test(f.key) && DOMAIN_FIELD.test(f.key));
  const tail = new Set([...email, ...linkedin, ...domain]);
  const asField = (f: PlayField): PlayColumn => ({ key: f.key, label: f.label, kind: "field" });
  return [
    ...(person
      ? [{ key: "__first", label: "First name", kind: "first" as const }, { key: "__last", label: "Last name", kind: "last" as const }]
      : [{ key: "__name", label: "Name", kind: "name" as const }]),
    ...email.map(asField),
    ...rest.filter(f => !tail.has(f)).map(asField),
    ...linkedin.map(asField),
    ...domain.map(asField),
  ];
}

/** "Ada Lovelace King" -> { first: "Ada", last: "Lovelace King" }: split on the first space. Pure. */
export function splitName(full: string | null | undefined): { first: string; last: string } {
  const s = String(full ?? "").replace(/\s+/g, " ").trim();
  const at = s.indexOf(" ");
  return at < 0 ? { first: s, last: "" } : { first: s.slice(0, at), last: s.slice(at + 1) };
}

const text = (v: unknown): string =>
  v == null ? "" : Array.isArray(v) ? v.map(text).filter(Boolean).join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);

/** What a cell reads, as text. A row's own first/last name fields win over splitting its name. Pure. */
export function cellText(row: PlayRow, col: PlayColumn): string {
  const values = row.values ?? {};
  const own = (re: RegExp) => text(Object.entries(values).find(([k]) => re.test(k))?.[1]).trim();
  if (col.kind === "name") return row.name ?? "";
  if (col.kind === "first") return own(FIRST_FIELD) || splitName(row.name).first;
  if (col.kind === "last") return own(LAST_FIELD) || (own(FIRST_FIELD) ? "" : splitName(row.name).last);
  return text(values[col.key]);
}

// A host whose last label starts with a letter, so "3.5" is a number, not a site.
const BARE_HOST = /^([a-z0-9-]+\.)+[a-z][a-z0-9-]*(:\d+)?([/?#]\S*)?$/i;

/** A value as a link to open, or null: an http(s) url as it is, a bare domain with https://. Pure. */
export function linkHref(value: string): string | null {
  const v = value.trim();
  if (!v || /\s/.test(v)) return null;
  if (/^https?:\/\/[^/\s]+\.[^/\s]+/i.test(v)) return v;
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[a-z0-9-]+\.[a-z]/i.test(v)) return null;   // mailto:, javascript:, ...
  if (v.includes("@")) return null;   // an email, not a site
  return BARE_HOST.test(v) ? `https://${v}` : null;
}

/** A link the cell shows compactly: "linkedin.com/in/ada-lovelace", or a domain's host alone. Pure. */
export function linkText(href: string, { hostOnly = false } = {}): string {
  const bare = href.replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  if (hostOnly) return bare.replace(/[/?#].*$/, "");
  return bare.replace(/[?#].*$/, "").replace(/\/+$/, "");
}

/** The link a cell is, with the short text it shows, or null when it is plain text. Pure. */
export function cellLink(col: PlayColumn, value: string): { href: string; text: string } | null {
  if (col.kind !== "field") return null;
  const href = linkHref(value);
  if (!href) return null;
  return { href, text: linkText(href, { hostOnly: DOMAIN_FIELD.test(col.key) }) };
}

/**
 * One CSV cell: quoted when it holds a comma, a quote, a line break or edge spaces, quotes doubled.
 * A cell a spreadsheet would read as a formula (=, @, or + / - before a non-number) starts with ' so
 * a scraped name can never run as one. Pure.
 */
export function csvCell(v: string): string {
  let s = String(v ?? "");
  if (/^[=@\t\r]/.test(s) || /^[+-](?![\d\s.]*$)/.test(s)) s = `'${s}`;
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The rows as CSV, the columns as shown and in the order shown, the header first. Pure. */
export function toCsv(columns: PlayColumn[], rows: PlayRow[]): string {
  return [columns.map(c => csvCell(c.label)), ...rows.map(r => columns.map(c => csvCell(cellText(r, c))))]
    .map(line => line.join(","))
    .join("\r\n");
}

/** "ICP buyers" -> "icp-buyers.csv". Pure. */
export function csvFileName(label: string | null | undefined): string {
  const slug = String(label ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || "rows"}.csv`;
}
