// Send to Linear on a Pulse point (GET-1299): a Feature ask, Bug or Friction becomes a Linear issue with
// who asked and their words. A second send opens the issue the first one filed.
import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { toast } from "@/components/ui/sonner";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

export function SendToLinear({ pointId }: { pointId: string }) {
  const { session, userData } = useAuth();
  const workspaceId = (userData as { workspace?: { id?: string } })?.workspace?.id ?? "";
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<{ identifier: string; url: string } | null>(null);
  if (issue) {
    return (
      <a href={issue.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-[11.5px] text-muted-foreground hover:text-foreground">
        {issue.identifier}<ArrowUpRight className="size-3" />
      </a>
    );
  }
  const send = async (e: React.MouseEvent) => {
    e.stopPropagation();
    setBusy(true);
    try {
      const token = (await freshAccessToken()) ?? session?.access_token;
      const r = await fetch(`${apiUrl}/api/memory-topics/point/${pointId}/linear`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      const body = await r.json().catch(() => ({}));
      if (r.ok && body.issue) {
        setIssue(body.issue);
        toast.success(body.created ? `Filed ${body.issue.identifier} in Linear` : `Already in Linear as ${body.issue.identifier}`);
      } else toast.error(body.message ?? "Could not send to Linear.");
    } catch {
      toast.error("Could not send to Linear.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" onClick={send} disabled={busy}
      className="text-[11.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline disabled:opacity-50">
      {busy ? "Sending…" : "Send to Linear"}
    </button>
  );
}
