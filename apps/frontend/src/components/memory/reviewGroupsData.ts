// What Review reads (GET-1152): the item shape GET /api/memory/review/groups returns and how a
// descriptor reads. Review itself is a tab of the Logs drawer (GET-1155), which imports these.
//
// An item is one real decision: one name's Probably mentions (type "mention", its id the newest
// mention's; GET-1157 one question per name) or a group of mentions that proposes a record (type "group"). Both are answered with
// POST /api/memory/review/groups/:id { verdict: "accept" | "reject" }.

export const apiUrl = import.meta.env.VITE_API_URL ?? "";

export interface ReviewGroupView {
  id: string;
  type?: "group" | "mention";
  kind: "person" | "company";
  descriptors: string[];
  names: string[];
  /** Samples. `from_title`: heard only in the source's title, never a quote (GET-1157). */
  mentions: { id: string; spoken_name: string; quote: string | null; from_title?: boolean; said_at: string | null; source: { id: string; title: string | null; channel: string; kind?: string; document_id?: string | null } }[];
  /** Every mention the answer settles: one name's Probably mentions are one question (GET-1157). */
  mention_ids?: string[];
  /** How many mentions the answer settles. */
  mention_count?: number;
  /** The newest quote, for a one-line Quote column. */
  quote?: string | null;
  sources: number;
  candidate: { id: string; kind: "person" | "company"; name: string; profile: string; domain?: string | null } | null;
  created_at?: string;
}

/** "place:london" → "London"; "term:pe" → "PE"; "role:cro" → "CRO". */
export function descriptorLabel(tag: string): string {
  const i = tag.indexOf(":");
  const kind = tag.slice(0, i);
  const v = tag.slice(i + 1);
  if (kind === "term" || (kind === "role" && v.length <= 4 && !["head", "vp", "md"].includes(v))) return v.toUpperCase();
  if (kind === "role" && v === "vp") return "VP";
  if (kind === "role" && v === "md") return "MD";
  return v.replace(/\b\w/g, (c) => c.toUpperCase());
}
