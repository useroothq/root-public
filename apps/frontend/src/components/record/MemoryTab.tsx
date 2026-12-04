// Memory (GET-1152): every time this person or company came up, newest first: what was said ABOUT
// them, apart from the Profile (what we learned from them). In the Profile's file design (GET-1170):
// sections by time, one line a mention with its source and day, opening to the quote and its status. Reads /api/memory/:entityId, which keeps someone else's personal rows out. No source tabs:
// the source shows on each line's citation.
//
// A Probably row of your own has Yes and Not them inline (POST /api/memory/:id/confirm). A row read
// from a stored document opens it. What is still to decide across records lives in the Logs drawer's
// Review tab (GET-1155), not here.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { Linked, useNameIndex } from "@/components/network/NameLinks";
import { DocSection, FileDoc, Sources, numberSources, systemOf, type DocLine, type DocSectionData } from "@/components/record/Profile";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import {
  STANDING_DOT, memoryWhen, mentionStanding, newestFirst,
  sourceTitle, type MemoryRowView,
} from "@/components/memory/memoryModel";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";

export type { MemoryRowView } from "@/components/memory/memoryModel";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

/** Yes (a record id) or Not them (null). */
type Answer = (mentionId: string, entityId: string | null) => Promise<void>;

function Status({ r, answer, busy }: { r: MemoryRowView; answer: Answer; busy: boolean }) {
  const t = useT();
  // Linked on its own from past answers (GET-1157): a small marker, and Not them to undo it.
  if (r.tier === "linked" && r.auto) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <span className="rounded-md bg-hover px-1.5 py-0.5 text-[12px] text-ink-2">{t("recordPage.memory.auto")}</span>
        {r.mine && (
          <Button size="sm" variant="ghost" className="h-6 px-2 text-[12px] text-ink-2" disabled={busy}
            onClick={(e) => { e.stopPropagation(); void answer(r.id, null); }}>{t("recordPage.memory.notThem")}</Button>
        )}
      </span>
    );
  }
  // Linked for certain (by you, or by an exact name): Unlink takes it off this record, kept as a
  // "Not them" so the same name never links here again on its own (GET-1174).
  if (r.tier === "linked") {
    if (!r.mine) return null;
    return (
      <Button size="sm" variant="ghost" className="h-6 px-2 text-[12px] text-ink-2" disabled={busy}
        onClick={(e) => { e.stopPropagation(); void answer(r.id, null); }}>{t("recordPage.memory.unlink")}</Button>
    );
  }
  if (r.tier !== "probably") return null;
  const pick = r.about_entity_id;
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="rounded-md bg-hover px-1.5 py-0.5 text-[12px] text-ink-2">{t("recordPage.memory.probably")}</span>
      {r.mine && pick && (
        <>
          <Button size="sm" variant="outline" className="h-6 px-2 text-[12px]" disabled={busy}
            onClick={(e) => { e.stopPropagation(); void answer(r.id, pick); }}>{t("common.yes")}</Button>
          <Button size="sm" variant="ghost" className="h-6 px-2 text-[12px] text-ink-2" disabled={busy}
            onClick={(e) => { e.stopPropagation(); void answer(r.id, null); }}>{t("recordPage.memory.notThem")}</Button>
        </>
      )}
    </span>
  );
}

export function MemoryTab({ entityId, title }: { entityId: string | null | undefined; title?: string | null }) {
  const tr = useT();
  const { loading, failed, sections: docSections, num, list } = useHeardElsewhere(entityId);
  return (
    <FileDoc title={title || tr("recordPage.memory.memory")}>
      {loading ? <p className="text-[13px] text-muted-foreground">{tr("common.loading")}</p>
        : !docSections.length ? (
          <p className="text-[13px] text-muted-foreground">{failed ? tr("recordPage.memory.loadError") : tr("recordPage.memory.empty")}</p>
        ) : (
          <>
            {docSections.map((s) => <DocSection key={s.key} title={s.title} lines={s.lines} num={num} shown={8} />)}
            <Sources list={list} />
          </>
        )}
    </FileDoc>
  );
}

/**
 * What was said ABOUT them in other conversations (GET-1775: the Brief's "Heard elsewhere", once the
 * Memory tab): every mention, newest first, in sections by stretch of time, each line opening to the
 * words, who said them, and Yes / Not them where it is yours to answer.
 */
export function useHeardElsewhere(entityId: string | null | undefined) {
  const { session } = useAuth();
  const token = session?.access_token;
  const tr = useT();
  const [rows, setRows] = useState<MemoryRowView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Bumped after an answer, so the table reads again.
  const [version, setVersion] = useState(0);

  // Every source at once, newest first.
  useEffect(() => {
    if (!token || !entityId) return;
    let live = true;
    setFailed(false);
    fetch(`${apiUrl}/api/memory/${entityId}?filter=all`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d) => { if (live) setRows(Array.isArray(d?.rows) ? newestFirst(d.rows) : []); })
      .catch(() => { if (live) { setFailed(true); setRows([]); } });
    return () => { live = false; };
  }, [token, entityId, version]);

  const answer = useCallback<Answer>(async (mentionId, pick) => {
    if (!token) return;
    setBusy(true);
    try {
      const r = await fetch(`${apiUrl}/api/memory/${mentionId}/confirm`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(pick ? { entityId: pick } : { entityId: null, verdict: "not_this" }),
      });
      if (!r.ok) throw new Error(String(r.status));
      toast(pick ? tr("recordPage.memory.linked") : tr("recordPage.memory.unlinked"));
      setVersion((v) => v + 1);
    } catch {
      toast(tr("common.couldNotSave"));
    } finally {
      setBusy(false);
    }
  }, [token, tr]);

  const shown = rows ?? [];

  // The Profile's file design (GET-1170): a section per stretch of time, newest first, each mention
  // one short line with its source and day; it opens to the words, who said them, and its status.
  const sections = useMemo(() => {
    const now = Date.now();
    const month = new Intl.DateTimeFormat(appLocale("en-US"), { month: "long", year: "numeric" });
    const groups = new Map<string, MemoryRowView[]>();
    for (const r of shown) {
      const t = r.said_at ? Date.parse(r.said_at) : NaN;
      const label = !Number.isFinite(t) ? tr("recordPage.memory.undated") : now - t < 7 * 86_400_000 ? tr("recordPage.tasks.thisWeek") : month.format(new Date(t));
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label)!.push(r);
    }
    return [...groups.entries()];
  }, [shown, tr]);

  const names = useNameIndex();
  const lineOf = (r: MemoryRowView): DocLine => {
    return {
      id: r.id,
      dot: STANDING_DOT[mentionStanding(r)],
      text: <>{r.why ? <Linked text={r.why} names={names.data} selfId={entityId} /> : <>{tr("recordPage.memory.mentionedAs")} <span className="font-medium">{r.spoken_name}</span></>}</>,
      cite: {
        key: `${r.source.kind}:${r.source.id}`, system: systemOf(r.source.id),
        title: sourceTitle(r.source), at: r.said_at, quote: r.quote,
        who: r.speaker ? (r.spoken_name ? tr("recordPage.memory.whoCalledThem", { speaker: r.speaker, name: r.spoken_name }) : r.speaker) : null,
        extra: (
          <span className="flex flex-wrap items-center gap-2">
            <Status r={r} answer={answer} busy={busy} />
          </span>
        ),
      },
    };
  };
  const docSections: DocSectionData[] = sections.map(([label, list]) => ({ key: label, title: label, lines: list.map(lineOf) }));
  const { num, list } = numberSources(docSections);
  return { loading: rows === null, failed, count: shown.length, sections: docSections, num, list };
}
