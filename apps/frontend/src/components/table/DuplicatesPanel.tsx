import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlignLeft, Gauge, Users } from "lucide-react";
import { useApi } from "@/lib/useApi";
import { Chip, Grid, td } from "@/components/logdrawer/table";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

export type DuplicateRow = {
  entity_ids: string[];
  names: (string | null)[];
  who: string | null;
  why: string | null;
  confidence: string | null;
};

const DISMISS_KEY = "root.logs.identity.notsame";
const loadDismissed = (): Set<string> => {
  try {
    return new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) ?? "[]"));
  } catch {
    return new Set();
  }
};
const saveDismissed = (s: Set<string>) => {
  try {
    localStorage.setItem(DISMISS_KEY, JSON.stringify([...s]));
  } catch {
    /* private window */
  }
};

export function useDuplicateCount() {
  const { ws, call } = useApi();
  const q = useQuery({
    queryKey: ["logs-identity", ws],
    enabled: !!ws,
    staleTime: 60_000,
    queryFn: () => call<{ rows?: DuplicateRow[] }>("/api/logs/identity").catch(() => ({ rows: [] })),
  });
  const dismissed = loadDismissed();
  const count = (q.data?.rows ?? []).filter(
    (r) => !dismissed.has([...r.entity_ids].sort().join(",")),
  ).length;
  return count;
}

/** Duplicate person/company merge table hosted directly inside People (replaces legacy Events -> Identity). */
export function DuplicatesPanel() {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const t = useT();
  const q = useQuery({
    queryKey: ["logs-identity", ws],
    enabled: !!ws,
    queryFn: () => call<{ rows: DuplicateRow[] }>("/api/logs/identity"),
  });
  const [dismissed, setDismissed] = useState<Set<string>>(loadDismissed);
  const [merged, setMerged] = useState<Map<string, string[]>>(new Map());
  const [error, setError] = useState("");

  const keyOf = (r: DuplicateRow) => [...r.entity_ids].sort().join(",");
  const notSame = (r: DuplicateRow) => {
    const next = new Set(dismissed).add(keyOf(r));
    setDismissed(next);
    saveDismissed(next);
  };
  const merge = async (r: DuplicateRow) => {
    setError("");
    const [keep, ...drop] = r.entity_ids;
    try {
      await call("/api/logs/identity/merge", { method: "POST", body: JSON.stringify({ keep, drop }) });
      setMerged(new Map(merged).set(keyOf(r), drop));
      await cache.invalidateQueries({ queryKey: ["contacts"] });
      await cache.invalidateQueries({ queryKey: ["companies-list", ws] });
    } catch {
      setError(t("logs.identity.couldNotMerge"));
    }
  };
  const undo = async (r: DuplicateRow) => {
    setError("");
    try {
      for (const d of merged.get(keyOf(r)) ?? []) {
        await call("/api/logs/identity/unmerge", { method: "POST", body: JSON.stringify({ drop_id: d }) });
      }
      const next = new Map(merged);
      next.delete(keyOf(r));
      setMerged(next);
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["logs-identity", ws] }),
        cache.invalidateQueries({ queryKey: ["contacts"] }),
        cache.invalidateQueries({ queryKey: ["companies-list", ws] }),
      ]);
    } catch {
      setError(t("logs.identity.couldNotUndo"));
    }
  };

  const rows = (q.data?.rows ?? []).filter((r) => !dismissed.has(keyOf(r)));

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {error && <p role="alert" className="px-4 pt-2 text-[12px] text-destructive">{error}</p>}
      <Grid
        cols={[
          { label: t("logs.cols.samePerson"), icon: Users, w: 320 },
          { label: t("logs.cols.reason"), icon: AlignLeft },
          { label: t("logs.cols.confidence"), icon: Gauge, w: 120 },
          { label: "", w: 180 },
        ]}
        loading={q.isLoading}
        empty="No duplicate records to review."
      >
        {rows.map((r) => {
          const done = merged.has(keyOf(r));
          return (
            <tr key={keyOf(r)} className="hover:bg-hover">
              <td className={td}>
                {r.entity_ids.map((e, i) => (
                  <span key={e}>
                    {i > 0 && <span className="text-muted-foreground/60"> · </span>}
                    <Link to={`/people/${e}`} className="font-medium hover:underline">
                      {r.names[i] ?? t("logs.identity.unnamed")}
                    </Link>
                  </span>
                ))}
              </td>
              <td className={cn(td, "text-muted-foreground/80")} title={r.why ?? undefined}>
                {r.why ?? ""}
              </td>
              <td className={td}>
                {r.confidence && (
                  <Chip tone={r.confidence === "certain" ? "ok" : "warn"}>
                    {r.confidence === "certain" ? t("logs.identity.certain") : t("logs.identity.probably")}
                  </Chip>
                )}
              </td>
              <td className={cn(td, "text-right")}>
                {done ? (
                  <button
                    type="button"
                    onClick={() => void undo(r)}
                    className="h-7 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover"
                  >
                    {t("logs.identity.undoMerge")}
                  </button>
                ) : (
                  <span className="inline-flex gap-1">
                    <button
                      type="button"
                      onClick={() => notSame(r)}
                      className="h-7 rounded-md px-2 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground"
                    >
                      {t("logs.identity.notTheSame")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void merge(r)}
                      className="h-7 rounded-md border border-border/70 px-2 text-[12px] hover:bg-hover"
                    >
                      {t("logs.identity.merge")}
                    </button>
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </Grid>
    </div>
  );
}
