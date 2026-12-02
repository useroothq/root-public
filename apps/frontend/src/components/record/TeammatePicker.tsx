// "This is me" / "This is a teammate" on a person (GET-1228): a teammate's personal address that
// landed as a contact. Picking a member keeps the address as theirs and takes the record off People,
// the graph, search and counts. Undo puts it back.
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { PropRow } from "@/components/record/RecordLayout";
import { useWorkspaceMembers } from "@/components/ui/member-avatar";

export function TeammatePicker({ contactId, meId }: { contactId: string; meId: string | null }) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const members = useWorkspaceMembers().filter((m) => m.id !== meId);
  const refresh = async () => {
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["contacts", ws] }),
      cache.invalidateQueries({ queryKey: ["contact", contactId] }),
      cache.invalidateQueries({ queryKey: ["logs-routing", ws] }),
    ]);
  };
  const undo = async () => {
    try {
      await call("/api/logs/routing/teammate", { method: "PUT", body: JSON.stringify({ contact_id: contactId, user_id: null }) });
      await refresh();
      toast("Back on People");
    } catch { toast.error("Couldn't undo."); }
  };
  const save = async (userId: string) => {
    if (!userId) return;
    try {
      await call("/api/logs/routing/teammate", { method: "PUT", body: JSON.stringify({ contact_id: contactId, user_id: userId }) });
      await refresh();
      const who = userId === "me" ? "you" : members.find((m) => m.id === userId)?.name ?? "your teammate";
      toast(`Saved as ${who}. Hidden from People.`, { action: { label: "Undo", onClick: () => void undo() } });
    } catch { toast.error("Couldn't save."); }
  };
  return (
    <PropRow label="Teammate">
      <select aria-label="Teammate" value="" onChange={(e) => void save(e.target.value)}
        className="-ml-1 h-7 max-w-full rounded-md bg-transparent px-1 text-[13px] text-foreground hover:bg-hover focus:outline-none">
        <option value="">Not a teammate</option>
        <option value="me">This is me</option>
        {members.map((m) => <option key={m.id} value={m.id}>{`This is ${m.name}`}</option>)}
      </select>
    </PropRow>
  );
}
