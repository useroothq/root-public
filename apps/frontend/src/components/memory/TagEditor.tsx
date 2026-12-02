// A point's tags, changeable by hand (GET-1304): the model's guess is a start, not the last word.
// Up to two kinds; the change is saved at once.
import { useState } from "react";
import { Check, Plus } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { TagChips } from "./PulseTags";
import { PULSE_TAGS, tagDotClass } from "./pulseTagList";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

export function TagEditor({ pointId, tags: initial, className }: { pointId: string; tags?: string[] | null; className?: string }) {
  const { session, userData } = useAuth();
  const workspaceId = (userData as { workspace?: { id?: string } })?.workspace?.id ?? "";
  const [tags, setTags] = useState<string[]>(initial ?? []);
  const [busy, setBusy] = useState(false);

  const save = async (next: string[]) => {
    const before = tags;
    setTags(next);
    setBusy(true);
    try {
      const token = (await freshAccessToken()) ?? session?.access_token;
      const r = await fetch(`${apiUrl}/api/memory-topics/point/${pointId}/tags`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId, tags: next }),
      });
      if (!r.ok) throw new Error(String(r.status));
      const body = await r.json();
      setTags(body.tags ?? next);
    } catch {
      setTags(before);
      toast.error("Could not save the tags.");
    } finally {
      setBusy(false);
    }
  };
  const toggle = (k: string) => {
    if (tags.includes(k)) return save(tags.filter((t) => t !== k));
    if (tags.length >= 2) { toast.message("A point holds two tags at most. Remove one first."); return; }
    return save([...tags, k]);
  };

  return (
    <span className={cn("inline-flex items-center gap-1 align-middle", className)} onClick={(e) => e.stopPropagation()}>
      <TagChips tags={tags} />
      <Popover>
        <PopoverTrigger asChild>
          <button type="button" aria-label="Edit tags" disabled={busy}
            className="inline-flex size-4 items-center justify-center rounded border border-dashed border-border/80 text-muted-foreground/70 opacity-60 hover:text-foreground hover:opacity-100 disabled:opacity-30">
            <Plus className="size-2.5" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="max-h-[60vh] w-52 overflow-y-auto p-1.5">
          {(["them", "us"] as const).map((side) => (
            <div key={side} className="pb-1">
              <p className="px-2 pb-0.5 pt-1 text-[11px] font-medium text-muted-foreground">{side === "them" ? "What they said" : "Ours"}</p>
              {PULSE_TAGS.filter((t) => t.side === side).map((t) => {
                const on = tags.includes(t.key);
                return (
                  <button key={t.key} type="button" onClick={() => toggle(t.key)}
                    className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[12.5px] hover:bg-hover">
                    <span className={cn("flex size-3.5 items-center justify-center rounded border", on ? "border-foreground bg-foreground text-background" : "border-border")}>{on && <Check className="size-2.5" />}</span>
                    <span className={cn("size-1.5 shrink-0 rounded-full", tagDotClass(t.key))} aria-hidden />
                    <span className="text-foreground">{t.label}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </PopoverContent>
      </Popover>
    </span>
  );
}
