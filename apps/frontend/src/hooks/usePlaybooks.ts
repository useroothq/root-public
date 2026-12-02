// The gallery's cards (GET-1376): each playbook's title, its short prompt and what it produces. The
// in-depth playbook under each card is for the user's agent (the workflows MCP tool), not shown here.
import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { automationsFetch } from "@/lib/automations";

export type PlaybookCard = { slug: string; title: string; prompt: string; outputs: string[]; sources?: string[] };

export function usePlaybooks() {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const [cards, setCards] = useState<PlaybookCard[] | null>(null);
  useEffect(() => {
    if (!token || !workspaceId) return;
    let alive = true;
    automationsFetch(`/playbooks?workspaceId=${workspaceId}`, token)
      .then(r => (r.ok ? r.json() : { playbooks: [] }))
      .then(b => { if (alive) setCards(Array.isArray(b.playbooks) ? b.playbooks : []); })
      .catch(() => { if (alive) setCards([]); });
    return () => { alive = false; };
  }, [token, workspaceId]);
  return cards;
}
