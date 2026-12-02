// "This changed" (GET-1359): tell memory something changed. The note becomes a fact you said today,
// and the topic's points update the normal way.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

export function ThisChanged({ topicId, entityId, className }: { topicId?: string; entityId?: string; className?: string }) {
  const { session, userData } = useAuth();
  const workspaceId = (userData as { workspace?: { id?: string } })?.workspace?.id ?? "";
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    try {
      const token = (await freshAccessToken()) ?? session?.access_token;
      const r = await fetch(`${apiUrl}/api/memory-topics/changed`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, text: t, ...(topicId ? { topicId } : { entityId }) }),
      });
      if (!r.ok) throw new Error(String(r.status));
      setText("");
      setOpen(false);
      toast.success("Noted. Memory is updating.");
      qc.invalidateQueries({ queryKey: ["graph", workspaceId] });
    } catch {
      toast.error("Could not save that.");
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)}
        className={cn("inline-flex h-7 items-center rounded-lg border border-border bg-card px-2.5 text-[12.5px] text-muted-foreground hover:text-foreground", className)}>
        This changed
      </button>
    );
  }
  return (
    <form className={cn("flex w-full max-w-[620px] items-center gap-2", className)} onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <input autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} placeholder="What changed?" aria-label="What changed"
        onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
        className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-card px-2.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground focus:border-foreground/30" />
      <button type="submit" disabled={busy || !text.trim()}
        className="h-8 rounded-lg bg-foreground px-3 text-[12.5px] text-background disabled:opacity-40">Save</button>
      <button type="button" onClick={() => setOpen(false)} className="h-8 px-1.5 text-[12.5px] text-muted-foreground hover:text-foreground">Cancel</button>
    </form>
  );
}
