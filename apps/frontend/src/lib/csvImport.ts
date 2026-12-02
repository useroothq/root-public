// A CSV becomes an object's records (GET-1186): parse the file, guess each column's type, and
// shape the rows the import route takes. Pure and alias-free so node --test can pin it.

export type ImportType = "text" | "number" | "date" | "boolean" | "url" | "email" | "phone";
export const IMPORT_TYPES: [ImportType, string][] = [
  ["text", "Text"], ["number", "Number"], ["date", "Date"], ["boolean", "Yes/no"], ["url", "Link"], ["email", "Email"], ["phone", "Phone"],
];

export const MAX_IMPORT_ROWS = 5000;
export const IMPORT_CHUNK = 200;

/** RFC 4180-ish: quoted cells, doubled quotes, commas, semicolons or tabs, CRLF. Blank lines dropped. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const count = (c: string) => firstLine.split(c).length - 1;
  const sep = [",", ";", "\t"].reduce((best, c) => (count(c) > count(best) ? c : best), ",");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
}

const NUMBER = /^-?[$€£]?\s?-?\d{1,3}(,\d{3})*(\.\d+)?$|^-?[$€£]?\s?-?\d+(\.\d+)?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
const BOOL = /^(true|false|yes|no)$/i;
// A link ends in a real domain: letters after the last dot, so 2.11.7.234 is not one.
const URL_LIKE = /^(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(:\d+)?(\/\S*)?$/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATE_HEADER = /\b(date|datum|day|when|deadline|due|birthday)\b|_at$|\bon$/i;
// Email and Phone (GET-1217). The server makes the final check; these only pick the column's type.
const EMAIL_LIKE = /^(mailto:)?[^\s@]+@([a-z0-9-]+\.)+[a-z]{2,}$/i;
const EMAIL_HEADER = /\b(e-?mail|mail)\b/i;
const PHONE_HEADER = /\b(phone|mobile|cell|tel|telephone|fax|telefon|handy|whatsapp)\b/i;
// Digits with the usual separators, an optional + or 00 in front and an extension at the end.
const PHONE_LIKE = /^(\+|00)?[\d\s()./-]+(\s*(ext\.?|x|#)\s*\d{1,6})?$/i;
const phoneDigits = (v: string) => v.replace(/(ext\.?|x|#)\s*\d+$/i, "").replace(/\D/g, "").length;
const isPhone = (v: string) => PHONE_LIKE.test(v) && phoneDigits(v) >= 7 && phoneDigits(v) <= 15;
// Without a phone header, a phone is written like one: a + in front, or spaces, dashes or brackets.
// Dots alone (2.11.7.234) say nothing.
const looksLikePhone = (v: string) => isPhone(v) && /^(\+|00)|[\s()-]/.test(v);

const iso = (y: number, m: number, d: number): string | null => {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const out = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return Number.isNaN(Date.parse(out)) || new Date(out).getUTCDate() !== d ? null : out;
};

/** A date written the common ways, as YYYY-MM-DD: ISO, 2.11.2026 (day first), 11/2/2026 (month
 *  first unless the first part is over 12), 2026/11/02, Nov 2 2026, 2 Nov 2026. `loose` (a column
 *  whose header says it is a date) also reads a leading "2.11." with no year, as this year. */
export function toIsoDate(raw: string, loose = false, year = new Date().getFullYear()): string | null {
  const v = raw.trim();
  if (ISO_DATE.test(v) && !Number.isNaN(Date.parse(v))) return v;
  let m = v.match(/^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = v.match(/^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/);
  if (m) return iso(+m[3], +m[2], +m[1]);
  m = v.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/);
  if (m) return +m[1] > 12 ? iso(+m[3], +m[2], +m[1]) : iso(+m[3], +m[1], +m[2]);
  m = v.match(/^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(st|nd|rd|th)?,?\s+(\d{4})$/i);
  if (m && MONTHS.includes(m[1].toLowerCase())) return iso(+m[4], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  m = v.match(/^(\d{1,2})(st|nd|rd|th)?\.?\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})$/i);
  if (m && MONTHS.includes(m[3].toLowerCase())) return iso(+m[4], MONTHS.indexOf(m[3].toLowerCase()) + 1, +m[1]);
  if (loose) {
    m = v.match(/^(\d{1,2})\.(\d{1,2})\.(?:(\d{4})\b)?/);
    if (m) return iso(m[3] ? +m[3] : year, +m[2], +m[1]);
  }
  return null;
}

/** The narrowest type every filled cell fits; text when a column is empty or mixed. The header
 *  helps: a "Date …" column is a date when its cells read as dates. */
export function guessType(values: string[], header = ""): ImportType {
  const filled = values.filter((v) => v !== "");
  if (!filled.length) return DATE_HEADER.test(header) ? "date" : PHONE_HEADER.test(header) ? "phone" : EMAIL_HEADER.test(header) ? "email" : "text";
  const dateHeader = DATE_HEADER.test(header);
  if (filled.every((v) => toIsoDate(v, dateHeader))) return "date";
  if (filled.every((v) => EMAIL_LIKE.test(v))) return "email";
  // Bare digits are a number unless the header says phone; written like a phone number, a phone.
  if (PHONE_HEADER.test(header) && filled.every(isPhone)) return "phone";
  if (filled.every((v) => NUMBER.test(v))) return "number";
  if (filled.every(looksLikePhone)) return "phone";
  if (filled.every((v) => BOOL.test(v))) return "boolean";
  if (filled.every((v) => URL_LIKE.test(v))) return "url";
  return "text";
}

/** A cell as the import sends it: dates as YYYY-MM-DD, everything else as written. */
export function cellValue(raw: string, type: ImportType | string | undefined, header = ""): string {
  if (type !== "date") return raw;
  return toIsoDate(raw, true) ?? toIsoDate(raw, DATE_HEADER.test(header)) ?? raw;
}

export interface CsvColumn { index: number; label: string; type: ImportType }

/** The header row as columns, each with its guessed type. Blank or repeated headers get a name. */
export function csvColumns(rows: string[][]): CsvColumn[] {
  const [head = [], ...body] = rows;
  const width = Math.max(head.length, ...body.map((r) => r.length));
  const seen = new Map<string, number>();
  return Array.from({ length: width }, (_, index) => {
    let label = (head[index] ?? "").slice(0, 60) || `Column ${index + 1}`;
    const n = (seen.get(label.toLowerCase()) ?? 0) + 1;
    seen.set(label.toLowerCase(), n);
    if (n > 1) label = `${label} ${n}`;
    return { index, label, type: guessType(body.map((r) => r[index] ?? ""), head[index] ?? "") };
  });
}

/** The header column most likely to be each record's name. */
export function nameColumn(columns: CsvColumn[]): number {
  const hit = columns.find((c) => /^(name|title|company|full name|account)$/i.test(c.label));
  return (hit ?? columns.find((c) => c.type === "text") ?? columns[0])?.index ?? 0;
}

/** "products-2026.csv" → "Products 2026". */
export function objectNameOf(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return (base.charAt(0).toUpperCase() + base.slice(1)).slice(0, 40) || "Imported";
}

/** The body rows as records: name from the name column, values by field key. Rows with no name are left out. */
export function importRows(rows: string[][], nameIndex: number, keyOf: Map<number, string>, typeOf: Map<number, string> = new Map()): { name: string; values: Record<string, string> }[] {
  return rows.slice(1).flatMap((r) => {
    const name = (r[nameIndex] ?? "").trim();
    if (!name) return [];
    const values: Record<string, string> = {};
    for (const [i, key] of keyOf) if ((r[i] ?? "") !== "") values[key] = cellValue(r[i], typeOf.get(i), rows[0]?.[i]);
    return [{ name, values }];
  });
}
