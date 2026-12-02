// Who someone is to you, set on their page (GET-1174): the same choice as Logs → Routing, where you
// already are when you notice it is wrong. "Auto" goes back to what the calls say. Setting it
// re-reads nothing; it changes how their record and its signals are shown from now on.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { PropRow } from "@/components/record/RecordLayout";
import { useT } from "@/i18n";

type Group = { key: string; label: string; team?: boolean; archived_at?: string | null };

export function RelationshipPicker({ contactId, current }: { contactId: string; current?: { group: string; label: string; set?: boolean } | null }) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const t = useT();
  const groups = useQuery({ queryKey: ["extraction-groups", ws], enabled: !!ws, staleTime: 5 * 60_000,
    queryFn: () => call<{ groups: Group[] }>("/api/extraction") });
  const list = (groups.data?.groups ?? []).filter(g => !g.archived_at);
  const value = current?.set ? current.group : "";
  const save = async (group: string) => {
    try {
      await call("/api/logs/routing/person", { method: "PUT", body: JSON.stringify({ contact_id: contactId, group: group || null }) });
      await cache.invalidateQueries({ queryKey: ["contact", contactId] });
      await cache.invalidateQueries({ queryKey: ["logs-routing", ws] });
      toast(t("common.saved"));
    } catch { toast.error(t("recordPage.object.couldNotSave")); }
  };
  return (
    <PropRow label={t("recordPage.object.relationship")}>
      <select aria-label={t("recordPage.object.relationship")} value={value} onChange={(e) => void save(e.target.value)}
        className="-ml-1 h-7 max-w-full rounded-md bg-transparent px-1 text-[13px] text-foreground hover:bg-hover focus:outline-none">
        <option value="">{current && !current.set ? `${t("recordPage.memory.auto")} · ${current.label}` : t("recordPage.memory.auto")}</option>
        {list.map(g => <option key={g.key} value={g.key}>{g.label}</option>)}
      </select>
    </PropRow>
  );
}
