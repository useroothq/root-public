// Who sees this person (GET-1346): only you, or your team. Work contacts are shared, people from
// gmail.com and the like are only yours until they turn out to be business. Either can be changed
// here; Keep private sticks, even for a work contact.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useApi } from "@/components/logdrawer/LogsDrawer";
import { PropRow } from "@/components/record/RecordLayout";

export function SharePicker({ contactId, shared }: { contactId: string; shared: boolean }) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const [value, setValue] = useState(shared ? "team" : "me");
  const save = async (next: string) => {
    const was = value;
    setValue(next);
    try {
      await call(`/api/contacts/${contactId}/share`, { method: "POST", body: JSON.stringify({ shared: next === "team" }) });
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["contacts", ws] }),
        cache.invalidateQueries({ queryKey: ["contact", contactId] }),
      ]);
      toast(next === "team" ? "Shared with your team" : "Only you see them");
    } catch {
      setValue(was);
      toast.error("Couldn't save.");
    }
  };
  return (
    <PropRow label="Visible to">
      <select aria-label="Visible to" value={value} onChange={(e) => void save(e.target.value)}
        className="-ml-1 h-7 max-w-full rounded-md bg-transparent px-1 text-[13px] text-foreground hover:bg-hover focus:outline-none">
        <option value="me">Only you</option>
        <option value="team">Your team</option>
      </select>
    </PropRow>
  );
}
