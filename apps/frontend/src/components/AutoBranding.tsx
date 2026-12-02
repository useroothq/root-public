import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useT } from "@/i18n";
import { Button } from "@/components/ui/button";
import { activeTeam } from "@/lib/activeTeam";
import { faviconUrl } from "@/lib/externalImages";
import { cleanDomain } from "@/lib/firstRun";
import { AUTO_FLAG, autoBranding, keepAuto, showAutoNotice, undoAuto, type StoredBranding } from "@/lib/branding/auto";
import { accentFromLogo, putBranding, websiteLogo } from "@/lib/branding/autoRun";
import { applyBranding, cacheBranding } from "@/lib/branding/apply";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

/**
 * A new workspace brands itself from its logo (GET-1232). Welcome leaves AUTO_FLAG when the first
 * run ends; on the admin's next load this reads the website logo onboarding found, fills the icon,
 * accent and browser tab nobody has set, and saves once (`auto_at`). Workspaces that were here
 * before never get the flag, so they are untouched. Then a small notice: Keep, Change or Undo.
 */
export function AutoBranding() {
  const t = useT();
  const { pathname } = useLocation();
  const { userData, session, refreshUserData } = useAuth();
  const token = session?.access_token;
  const ws = userData?.workspace;
  const wsId: string | undefined = ws?.id;
  const stored = ws?.branding;
  const name = activeTeam(userData)?.name || ws?.name || null;
  const role = String(userData?.workspace_role ?? "").toLowerCase();
  const isAdmin = !!userData?.is_founder || ["founder", "owner", "admin"].includes(role);
  const ran = useRef(false);
  const [busy, setBusy] = useState(false);

  const save = async (next: StoredBranding) => {
    if (!token || !wsId) return false;
    const saved = await putBranding(apiUrl, token, wsId, next).catch(() => null);
    if (!saved) return false;
    applyBranding(saved, { workspaceName: name });
    cacheBranding(wsId, saved, name);
    refreshUserData();
    return true;
  };

  useEffect(() => {
    if (!wsId || !token || !isAdmin || ran.current || pathname.startsWith("/welcome")) return;
    let flagged = false;
    try { flagged = localStorage.getItem(AUTO_FLAG(wsId)) === "1"; } catch { /* private mode */ }
    if (!flagged) return;
    ran.current = true;
    const clear = () => { try { localStorage.removeItem(AUTO_FLAG(wsId)); } catch { /* private mode */ } };
    const domain = ws?.website ? cleanDomain(String(ws.website)) : null;
    const src = domain ? faviconUrl(domain, 128) : null;
    if (!src) { clear(); return; }
    void (async () => {
      try {
        const icon = await websiteLogo(apiUrl, src).catch(() => null);
        const accent = icon ? await accentFromLogo(icon).catch(() => null) : null;
        const next = autoBranding(stored, { icon, accent }, new Date().toISOString());
        if (next) await save(next);
      } finally { clear(); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wsId, token, isAdmin, pathname]);

  if (!wsId || pathname.startsWith("/welcome") || !showAutoNotice(stored, isAdmin)) return null;

  const answer = async (next: StoredBranding) => {
    setBusy(true);
    try { await save(next); } finally { setBusy(false); }
  };

  return (
    <div role="status" className="fixed bottom-4 left-4 z-50 w-[300px] rounded-xl border border-border bg-background p-3 text-[13px] shadow-lg">
      <p className="font-medium text-foreground">{t("settings.branding.autoNotice")}</p>
      <div className="mt-2.5 flex gap-1.5">
        <Button size="sm" disabled={busy} onClick={() => void answer(keepAuto(stored))}>{t("settings.branding.autoKeep")}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(undoAuto(stored))}>{t("settings.branding.autoUndo")}</Button>
      </div>
    </div>
  );
}
