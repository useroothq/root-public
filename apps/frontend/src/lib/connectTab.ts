// Connecting a tool from /welcome in a new tab (GET-1350), not a pop-up window over an in-app dialog.
// The tab opens on the click itself (a tab opened after an await is blocked), then goes to the
// consent screen once the API answers. Gmail and Calendar run through Composio: the tab ends on our
// own /connected.html, and this page polls Composio's status, which also saves the connection.
// Wispr signs in with our own OAuth: its callback page tells this page and closes the tab.

/** Where a Composio consent sends the tab when it is done. Pure. */
export function connectedPageUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}/connected.html`;
}

/** Where each notetaker keeps the API key it asks for, or null where it lives in its desktop app. Pure. */
export const KEY_PAGE: Record<string, string | null> = {
  fireflies: "https://app.fireflies.ai/settings",
  fathom: "https://fathom.video/customize",
  granola: null,
};

/** How each notetaker connects: an API key pasted here, or a sign-in in a new tab. Pure. */
export function noteConnectKind(id: string): "key" | "signin" {
  return id === "wispr" ? "signin" : "key";
}

/** A blank tab, opened on the click. Null when the browser blocked it. */
export function openBlankTab(): Window | null {
  const tab = window.open("about:blank", "_blank");
  if (tab) try { tab.document.title = "Connecting…"; } catch { /* another origin already */ }
  return tab;
}

type Fetch = (path: string, init?: RequestInit) => Promise<Response>;

/**
 * Gmail or Calendar through Composio, in a new tab. Resolves once the account is saved ("connected"),
 * refused ("failed"), or after ten minutes with no answer ("timeout"). `stop` ends the wait early.
 */
export function connectComposioInTab({ call, workspaceId, provider, origin, onStarted }: {
  call: Fetch; workspaceId: string; provider: string; origin: string; onStarted?: () => void;
}): { done: Promise<"connected" | "failed" | "timeout" | "error">; stop: () => void } {
  const tab = openBlankTab();
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const stop = () => { stopped = true; if (timer) clearInterval(timer); };
  const done = (async () => {
    const res = await call(`/api/connect/composio/start?workspace_id=${workspaceId}`, {
      method: "POST", body: JSON.stringify({ provider, callback_url: connectedPageUrl(origin) }),
    }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (!res?.ok || !data.redirect_url) { tab?.close(); return "error" as const; }
    if (tab) tab.location.href = data.redirect_url; else window.open(data.redirect_url, "_blank");
    onStarted?.();
    const started = Date.now();
    return await new Promise<"connected" | "failed" | "timeout">((resolve) => {
      timer = setInterval(async () => {
        if (stopped) return;
        if (Date.now() - started > 10 * 60_000) { stop(); resolve("timeout"); return; }
        try {
          const s = await call(`/api/connect/composio/status?workspace_id=${workspaceId}&provider=${encodeURIComponent(provider)}&connection_request_id=${encodeURIComponent(data.connection_request_id)}`);
          const sd = await s.json().catch(() => ({}));
          if (sd.status === "connected") { stop(); resolve("connected"); }
          else if (sd.status === "failed") { stop(); resolve("failed"); }
        } catch { /* keep polling */ }
      }, 2000);
    });
  })();
  return { done, stop };
}

/** A tool that signs in with our own OAuth (Wispr), in a new tab. Its callback page closes the tab. */
export async function connectOAuthInTab({ call, workspaceId, provider, name }: {
  call: Fetch; workspaceId: string; provider: string; name: string;
}): Promise<boolean> {
  const tab = openBlankTab();
  const res = await call(`/api/workflow-providers/${provider}/oauth/authorize?workspace_id=${workspaceId}&connectionName=${encodeURIComponent(name)}`).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => ({})) : {};
  const url = data.authUrl || data.authorization_url;
  if (!url) { tab?.close(); return false; }
  if (tab) tab.location.href = url; else window.open(url, "_blank");
  return true;
}

/** An API key: checked first, then saved. Returns null when saved, else what went wrong. */
export async function saveNoteKey({ call, workspaceId, provider, name, apiKey }: {
  call: Fetch; workspaceId: string; provider: string; name: string; apiKey: string;
}): Promise<string | null> {
  const test = await call(`/api/workflow-providers/${provider}/test`, { method: "POST", body: JSON.stringify({ api_key: apiKey }) }).catch(() => null);
  const t = test ? await test.json().catch(() => ({})) : {};
  if (!t.verified) return t.message || "That key didn't work.";
  const save = await call(`/api/workflow-providers/${provider}/connect`, { method: "POST", body: JSON.stringify({ workspace_id: workspaceId, name, api_key: apiKey }) }).catch(() => null);
  if (!save?.ok) { const e = save ? await save.json().catch(() => ({})) : {}; return e.error || "Couldn't save it."; }
  return null;
}
