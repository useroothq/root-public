import { useEffect, useState } from "react";
import { Check, Loader2, MessageSquare, Trash2 } from "lucide-react";
import { useApi } from "@/lib/useApi";

interface BuzzStatus {
  connected: boolean;
  webhookUrl: string | null;
  defaultChannel: string | null;
  hasToken: boolean;
}

export function BuzzConnectionCard({ workspaceId, canManage }: { workspaceId: string; canManage: boolean }) {
  const { call } = useApi();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<BuzzStatus>({
    connected: false,
    webhookUrl: null,
    defaultChannel: null,
    hasToken: false,
  });
  const [webhookUrl, setWebhookUrl] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [defaultChannel, setDefaultChannel] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    void call<BuzzStatus>(`/api/voice/buzz?workspaceId=${encodeURIComponent(workspaceId)}`)
      .then((res) => {
        if (!alive) return;
        const next: BuzzStatus = {
          connected: Boolean(res?.connected),
          webhookUrl: res?.webhookUrl ?? null,
          defaultChannel: res?.defaultChannel ?? null,
          hasToken: Boolean(res?.hasToken),
        };
        setStatus(next);
        setWebhookUrl(next.webhookUrl ?? "");
        setDefaultChannel(next.defaultChannel ?? "");
      })
      .catch(() => {
        if (alive) setMsg("Could not load Buzz settings");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [call, workspaceId]);

  const handleSave = () => {
    setSaving(true);
    setMsg(null);
    void call<BuzzStatus>("/api/voice/buzz", {
      method: "PUT",
      body: JSON.stringify({
        workspaceId,
        webhookUrl: webhookUrl.trim(),
        apiToken: apiToken.trim(),
        defaultChannel: defaultChannel.trim(),
      }),
    })
      .then((res) => {
        setStatus({
          connected: Boolean(res?.connected),
          webhookUrl: res?.webhookUrl ?? null,
          defaultChannel: res?.defaultChannel ?? null,
          hasToken: Boolean(res?.hasToken),
        });
        setApiToken("");
        setMsg("Saved");
      })
      .catch((err) => setMsg(err?.message || "Could not save Buzz config"))
      .finally(() => setSaving(false));
  };

  const handleDisconnect = () => {
    setSaving(true);
    setMsg(null);
    void call(`/api/voice/buzz?workspaceId=${encodeURIComponent(workspaceId)}`, { method: "DELETE" })
      .then(() => {
        setStatus({ connected: false, webhookUrl: null, defaultChannel: null, hasToken: false });
        setWebhookUrl("");
        setApiToken("");
        setDefaultChannel("");
        setMsg("Disconnected");
      })
      .catch(() => setMsg("Could not disconnect"))
      .finally(() => setSaving(false));
  };

  return (
    <div className="mt-4 rounded-xl border border-border/60 bg-background p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex size-8 items-center justify-center rounded-lg border border-hairline bg-muted/40">
            <img src="/provider-logos/buzz.svg" alt="Buzz" className="size-4 object-contain" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[13.5px] font-medium text-foreground">Buzz</span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  status.connected ? "bg-emerald-500/10 text-emerald-700" : "bg-muted text-muted-foreground"
                }`}
              >
                {status.connected ? "Connected" : "Not connected"}
              </span>
            </div>
            <p className="text-[12px] text-muted-foreground">
              Send Voice insights directly to a Buzz channel via webhook or API token.
            </p>
          </div>
        </div>
        {status.connected && canManage && (
          <button
            type="button"
            disabled={saving}
            onClick={handleDisconnect}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-hairline px-2.5 text-[12px] text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-50"
          >
            <Trash2 className="size-3.5" />
            Disconnect
          </button>
        )}
      </div>

      {loading ? (
        <div className="mt-3 flex items-center gap-2 text-[12px] text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          Loading Buzz settings…
        </div>
      ) : canManage ? (
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="text-[11.5px] font-medium text-muted-foreground">Webhook URL</label>
            <input
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://buzz.example.com/webhooks/root"
              className="mt-1 h-9 w-full rounded-lg border border-hairline bg-background px-2.5 text-[13px] text-foreground placeholder:text-muted-foreground"
            />
          </div>
          <div>
            <label className="text-[11.5px] font-medium text-muted-foreground">
              API token {status.hasToken ? "(saved — leave blank to keep)" : "(optional)"}
            </label>
            <input
              type="password"
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              placeholder={status.hasToken ? "••••••••" : "Bearer token"}
              className="mt-1 h-9 w-full rounded-lg border border-hairline bg-background px-2.5 text-[13px] text-foreground placeholder:text-muted-foreground"
            />
          </div>
          <div>
            <label className="text-[11.5px] font-medium text-muted-foreground">Default channel (optional)</label>
            <input
              type="text"
              value={defaultChannel}
              onChange={(e) => setDefaultChannel(e.target.value)}
              placeholder="#product-insights"
              className="mt-1 h-9 w-full rounded-lg border border-hairline bg-background px-2.5 text-[13px] text-foreground placeholder:text-muted-foreground"
            />
          </div>
          <div className="flex items-center justify-between gap-2 pt-1 sm:col-span-2">
            <span className="inline-flex items-center gap-1 text-[12px] text-muted-foreground">
              {msg === "Saved" && <Check className="size-3.5 text-emerald-600" />}
              {msg || ""}
            </span>
            <button
              type="button"
              disabled={saving || !webhookUrl.trim()}
              onClick={handleSave}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-foreground px-3.5 text-[12.5px] font-medium text-background disabled:opacity-50"
            >
              {saving && <Loader2 className="size-3.5 animate-spin" />}
              Save Buzz
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
