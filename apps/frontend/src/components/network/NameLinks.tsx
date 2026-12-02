// Names in text as links (GET-1174): "Considers giving Claire 5%…" with Claire a link to her record,
// like Obsidian's backlinks. The names come from the network's index (/api/network/names): a full
// name, a first name only one person has, an account's name or domain, a confirmed alias. A name two
// records share links to neither.
import { Fragment, useMemo, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "@/components/logdrawer/LogsDrawer";

export interface NameEntry { key: string; id: string; kind: "person" | "company"; name: string }

export function useNameIndex() {
  const { ws, call } = useApi();
  return useQuery({ queryKey: ["network-names", ws], enabled: !!ws, staleTime: 120_000,
    queryFn: () => call<{ names: NameEntry[] }>("/api/network/names").then((r) => r.names) });
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `text` with every known name a link, except the record the text is on. */
export function Linked({ text, names, selfId }: { text: string; names: NameEntry[] | undefined; selfId?: string | null }) {
  const navigate = useNavigate();
  const parts = useMemo<ReactNode[]>(() => {
    const list = (names ?? []).filter((n) => n.id !== selfId && n.key.length >= 3);
    if (!list.length || !text) return [text];
    // Longest names first, whole words only ("Claire's" still matches Claire).
    const re = new RegExp(`(?<![\\p{L}\\p{N}])(${list.map((n) => esc(n.key)).join("|")})(?![\\p{L}\\p{N}])`, "giu");
    const byKey = new Map(list.map((n) => [n.key.toLowerCase(), n]));
    const out: ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const n = byKey.get(m[1].toLowerCase());
      if (!n) continue;
      if (m.index > last) out.push(text.slice(last, m.index));
      out.push(
        <button key={`${m.index}:${n.id}`} type="button" title={`Open ${n.name}`}
          onClick={(e) => { e.stopPropagation(); navigate(n.kind === "company" ? `/companies/${n.id}` : `/contacts/${n.id}`); }}
          className="text-foreground underline decoration-foreground/25 decoration-dotted underline-offset-[3px] hover:decoration-foreground">
          {m[1]}
        </button>,
      );
      last = m.index + m[1].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }, [text, names, selfId, navigate]);
  return <>{parts.map((p, i) => <Fragment key={i}>{p}</Fragment>)}</>;
}
