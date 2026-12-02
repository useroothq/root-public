// Thumbs on a Play's leads (GET-1524): read them for the rows on screen, set one, take one back.
// The verdict is the same one the agent records over /v2/decisions/leads, so the Brain learns from it.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "@/components/logdrawer/LogsDrawer";

import { EMPTY, type LeadFeedback, type Thumb } from "@/lib/leadFeedback";
export { feedbackLine, type LeadFeedback, type LeadVerdict, type Thumb } from "@/lib/leadFeedback";

export function useLeadFeedback(playId: string | null, ids: string[]) {
  const { call, ws } = useApi();
  const qc = useQueryClient();
  const key = ["lead-feedback", ws, playId, [...ids].sort().join(",")] as const;

  const q = useQuery({
    queryKey: key,
    enabled: !!playId && !!ws && ids.length > 0,
    queryFn: () => call<LeadFeedback>(`/api/workflows/${playId}/feedback?ids=${encodeURIComponent(ids.join(","))}`),
    staleTime: 15_000,
  });

  const set = useMutation({
    mutationFn: (v: { id: string; verdict: Thumb | null; note?: string | null; row?: Record<string, unknown>; runId?: string | null }) =>
      call<Omit<LeadFeedback, "verdicts">>(`/api/workflows/${playId}/feedback`, {
        method: "PUT",
        body: JSON.stringify({ entity_id: v.id, verdict: v.verdict, note: v.note ?? null, row: v.row ?? null, run_id: v.runId ?? null }),
      }),
    // The thumb moves the moment it is clicked; a failed save puts it back.
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<LeadFeedback>(key);
      const cur = before ?? EMPTY;
      const verdicts = { ...cur.verdicts };
      if (v.verdict) verdicts[v.id] = { verdict: v.verdict, note: v.verdict === "down" ? v.note ?? verdicts[v.id]?.note ?? null : null };
      else delete verdicts[v.id];
      qc.setQueryData<LeadFeedback>(key, { ...cur, verdicts });
      return { before };
    },
    onError: (_e, _v, ctx) => { if (ctx?.before) qc.setQueryData(key, ctx.before); },
    // The counts come back from the server, which is the only place they are true.
    onSuccess: (stats) => {
      const cur = qc.getQueryData<LeadFeedback>(key) ?? EMPTY;
      qc.setQueryData<LeadFeedback>(key, { ...cur, kept: stats.kept, dropped: stats.dropped, total: stats.total, floor: stats.floor, enough: stats.enough });
    },
  });

  return { data: q.data ?? EMPTY, loading: q.isLoading, set: set.mutate, saving: set.isPending, failed: set.isError };
}
