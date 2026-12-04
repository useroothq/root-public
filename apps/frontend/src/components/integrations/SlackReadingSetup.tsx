import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { watchOAuthPopup } from "@/lib/oauthPopup";
import { usePlan } from "@/hooks/usePlan";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
type Source = { id: string; slack_channel_id: string; enabled: boolean; channel_visibility?: string };
type Channel = { id: string; name: string; joined: boolean; private?: boolean; missingScopes?: string[] };
const messages: Record<string, string> = {
  admin_required: "Only workspace owners and admins can configure channel reading.",
  feature_not_in_plan: "Channel reading is not on your plan.",
  slack_not_connected: "Reconnect Slack to restore the bot connection.",
  slack_reconnect_required: "Reconnect Slack to grant this channel's reading permissions.",
  slack_missing_scope: "Reconnect Slack to grant the required permissions. The app owner may need to update its Slack settings first.",
  slack_ratelimited: "Slack is limiting requests. Wait a moment, then refresh.",
  channel_membership_required: "Invite @Root to this channel in Slack, then refresh.",
};

export function SlackReadingSetup({ provider, token, workspaceId, canManage }: {
  provider: string; token: string; workspaceId: string; canManage: boolean;
}) {
  const { plan } = usePlan();
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<Source[] | null>(null);
  const [channels, setChannels] = useState<Channel[]>([]);
  const [cursor, setCursor] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [privateMissing, setPrivateMissing] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const tokenRef = useRef(token); tokenRef.current = token;
  const request = useCallback(async (path: string, init?: RequestInit) => {
    const r = await fetch(`${apiUrl}/api/slack/channels/ingestion${path}`, {
      ...init, headers: { Authorization: `Bearer ${tokenRef.current}`, "Content-Type": "application/json", ...init?.headers },
    });
    const d = await r.json();
    if (!r.ok) throw new Error(messages[d.error] || "Couldn't update Slack channel reading. Refresh and try again.");
    return d;
  }, []);
  const refreshSources = useCallback(async () => {
    const d = await request(`?workspaceId=${encodeURIComponent(workspaceId)}`); setSources(d.sources);
  }, [request, workspaceId]);
  useEffect(() => {
    if (provider !== "slack" || !canManage || !workspaceId) return;
    setSources(null); setChannels([]);
    refreshSources().catch(e => setError(e.message));
  }, [provider, canManage, workspaceId, refreshSources]);
  const loadChannels = async (next = "") => {
    const d = await request(`/setup?${new URLSearchParams({ workspaceId, cursor: next })}`);
    setMissing(d.missingScopes || []); setPrivateMissing(d.privateMissingScopes || []);
    setChannels(prev => next ? Array.from(new Map([...prev, ...(d.channels || [])].map(c => [c.id, c])).values()) : d.channels || []);
    setCursor(d.nextCursor || "");
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "Slack request failed."); }
    finally { setBusy(false); }
  };
  const toggle = async (channel: Channel, enabled: boolean) => {
    await run(async () => {
      const source = sources?.find(s => s.slack_channel_id === channel.id);
      if (enabled) await request('', { method: 'PUT', body: JSON.stringify({ workspaceId,
        channelId: channel.id, identityMode: 'auto', shareWithWorkspace: true }) });
      else if (source) await request(`/${source.id}?${new URLSearchParams({ workspaceId })}`, { method: 'DELETE' });
      await refreshSources();
    });
  };
  // Channel reading is Custom; the API tier has the bot for delivery (GET-1087). Raw plan: product shape.
  if (provider !== "slack" || !plan?.features?.slackReading) return null;
  if (!canManage) return <p className="text-xs text-muted-foreground">Ask a workspace admin to configure channels to read.</p>;
  const count = sources?.filter(s => s.enabled).length;
  const visibleChannels: Channel[] = [...channels, ...(sources || []).filter(s => s.enabled && !channels.some(c => c.id === s.slack_channel_id))
    .map(s => ({ id: s.slack_channel_id, name: s.slack_channel_id, joined: false, private: s.channel_visibility === 'private' }))];
  return <div className="space-y-2 text-xs">
    <div className="flex items-center justify-between gap-2">
      <span className="text-muted-foreground">{count === undefined ? "Reading status unavailable" : count ? `${count} channel${count === 1 ? "" : "s"} enabled for reading` : "No channels enabled for reading"}</span>
      <Button size="sm" variant="outline" onClick={() => { setOpen(true); run(async () => { await refreshSources(); await loadChannels(); }); }}>Channels to read</Button>
    </div>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader><DialogTitle>Slack · Channels to read</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">Select your channels.</p>
        <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">Selected channels and their findings are shared with your Root workspace, including private channels. Reading starts when selected; earlier history is not imported.</p>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <div className="flex gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => { await refreshSources(); await loadChannels(); })}>Refresh</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(async () => {
            const r = await fetch(`${apiUrl}/api/oauth/slack/authorize?${new URLSearchParams({ workspaceId, connectionName: "Slack" })}`, { headers: { Authorization: `Bearer ${tokenRef.current}` } });
            const d = await r.json(); if (!r.ok || !d.authUrl) throw new Error("Couldn't start reconnection.");
            const popup = window.open(d.authUrl, "slack_oauth", "width=600,height=760");
            if (!popup) throw new Error("Allow popups to reconnect Slack.");
            watchOAuthPopup({ onClose: () => { run(async () => { await refreshSources(); await loadChannels(); }); } });
          })}>Reconnect Slack</Button>
        </div>
        {missing.length > 0 && <p role="status" className="text-sm text-muted-foreground">Reconnect to grant: {missing.join(", ")}. The app owner may need to update the live Slack app first.</p>}
        {privateMissing.length > 0 && <p role="status" className="text-sm text-muted-foreground">Private-channel reading needs {privateMissing.join(", ")}. Add these bot scopes and message.groups under <a href="https://api.slack.com/apps" target="_blank" rel="noreferrer" className="underline">Slack app settings</a>, then reconnect Slack.</p>}
        <div className="space-y-2" aria-label="Channels">
          {!busy && visibleChannels.length === 0 && <p className="text-sm text-muted-foreground">No channels available yet. Invite @Root in Slack, then refresh.</p>}
          {visibleChannels.map(channel => {
            const enabled = !!sources?.some(s => s.slack_channel_id === channel.id && s.enabled);
            const blocked = !enabled && (!channel.joined || !!channel.missingScopes?.length || !!missing.length);
            return <label key={channel.id} className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3 text-sm">
              <input type="checkbox" aria-label={`Read #${channel.name}`} checked={enabled} disabled={busy || sources === null || blocked}
                onChange={e => toggle(channel, e.target.checked)} />
              <span className="min-w-0 flex-1 truncate">#{channel.name}{channel.private && <span className="ml-2 text-xs text-muted-foreground">Private</span>}</span>
              <span className="text-xs text-muted-foreground">{enabled ? "Reading" : !channel.joined ? "Invite @Root first" : channel.missingScopes?.length ? "Reconnect required" : ""}</span>
            </label>;
          })}
        </div>
        {cursor && <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => loadChannels(cursor))}>Load more channels</Button>}
      </DialogContent>
    </Dialog>
  </div>;
}
