import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { Home, Building2, CheckSquare, Upload, Globe, Pipette, RotateCcw, Wand2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useTheme } from "@/contexts/ThemeContext";
import { useT } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  SettingsGroup, SettingsRow, SettingsSegmented, SettingsSwatches, SettingsImage, SettingsSelect, fieldCls, headingButtonCls,
} from "@/components/settings/SettingsKit";
import { activeTeam } from "@/lib/activeTeam";
import { faviconUrl } from "@/lib/externalImages";
import { cleanDomain } from "@/lib/firstRun";
import { cn } from "@/lib/utils";
import { normalizeHex, textOn, tooLightOnWhite } from "@/lib/branding/color";
import {
  ACCENT_PRESETS, DEFAULT_TOKENS, FONTS, FONT_CHOICES, brandingVars, fontHref, logoFor, normalizeBranding,
  type Branding, type CornerStyle, type FontChoice, type SidebarStyle,
} from "@/lib/branding/tokens";
import { colorFromImage } from "@/lib/branding/fromLogo";
import { brandingMeta, fillUnset } from "@/lib/branding/auto";
import { accentFromLogo, toDataUrl, websiteLogo } from "@/lib/branding/autoRun";
import { applyBranding, cacheBranding } from "@/lib/branding/apply";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const MAX_CHARS = 200_000;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/gif", "image/x-icon", "image/vnd.microsoft.icon"];

type ImageKey = "logo_light" | "logo_dark" | "icon";

/**
 * Settings › Workspace › General › Branding (GET-1231). Owners and admins set the workspace's look;
 * it applies app-wide when saved. The preview follows every change before that, in the person's own
 * light or dark mode.
 */
export function BrandingSettings() {
  const t = useT();
  const { userData, session, refreshUserData } = useAuth();
  const { theme } = useTheme();
  const token = session?.access_token;
  const ws = userData?.workspace;
  const wsId: string | undefined = ws?.id;
  const wsName = activeTeam(userData)?.name || ws?.name || "";
  const saved = useMemo(() => normalizeBranding(ws?.branding), [ws?.branding]);
  const [draft, setDraft] = useState<Branding>(saved);
  const [hex, setHex] = useState(saved.accent ?? "");
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  useEffect(() => { setDraft(saved); setHex(saved.accent ?? ""); }, [saved]);

  const dirty = JSON.stringify(normalizeBranding(draft)) !== JSON.stringify(saved);
  const set = (patch: Partial<Branding>) => setDraft((d) => ({ ...d, ...patch }));
  const setAccent = (v: string | undefined) => { set({ accent: v }); setHex(v ?? ""); };

  // The preview loads the chosen font too, so it shows the real thing before Save.
  useEffect(() => {
    const href = fontHref(draft.font);
    if (!href || document.querySelector(`link[href="${href}"]`)) return;
    const l = document.createElement("link");
    l.rel = "stylesheet"; l.href = href; l.dataset.brandingPreview = "";
    document.head.appendChild(l);
  }, [draft.font]);

  const domain = ws?.website ? cleanDomain(ws.website) : "";
  const siteLogo = domain ? faviconUrl(domain, 128) : null;

  const upload = (key: ImageKey) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMAGE_TYPES.join(",");
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (!IMAGE_TYPES.includes(file.type)) { toast.error(t("settings.branding.badImage")); return; }
      try {
        const data = await toDataUrl(file, key === "icon" ? 256 : 512);
        if (data.length > MAX_CHARS) { toast.error(t("settings.branding.tooBig")); return; }
        set({ [key]: data });
      } catch { toast.error(t("settings.branding.badImage")); }
    };
    input.click();
  };

  // Today's logo fetch (the website's favicon), copied in as a data URL through the API's image
  // proxy, so it is stored with the workspace and "From logo" can read its colours.
  const fromWebsite = async (key: ImageKey) => {
    if (!siteLogo) return;
    try {
      const data = await websiteLogo(apiUrl, siteLogo, key === "icon" ? 256 : 512, MAX_CHARS);
      if (!data) throw new Error();
      set({ [key]: data });
    } catch { toast.error(t("settings.branding.websiteFailed")); }
  };

  const fromLogo = async () => {
    const src = draft.logo_light ?? draft.icon ?? draft.logo_dark;
    if (!src) { toast(t("settings.branding.noLogo")); return; }
    setPicking(true);
    try {
      const c = await colorFromImage(src);
      if (c) setAccent(c); else toast(t("settings.branding.noLogoColor"));
    } catch { toast(t("settings.branding.noLogoColor")); }
    finally { setPicking(false); }
  };

  // "Brand from logo" (GET-1232): what a new workspace gets on its own, on demand, into the draft.
  // Fills only what is unset: the icon from the website logo, its colour, and the browser tab.
  const [branding, setBranding] = useState(false);
  const brandFromLogo = async () => {
    if (!siteLogo) { toast(t("settings.branding.noWebsite")); return; }
    setBranding(true);
    try {
      const icon = await websiteLogo(apiUrl, siteLogo).catch(() => null);
      if (!icon) { toast.error(t("settings.branding.websiteFailed")); return; }
      const accent = await accentFromLogo(icon).catch(() => null);
      const next = fillUnset(draft, { icon, accent });
      setDraft(next); setHex(next.accent ?? "");
      if (!accent && !draft.accent) toast(t("settings.branding.noLogoColor"));
    } finally { setBranding(false); }
  };

  const save = async () => {
    if (!token || !wsId) return;
    setSaving(true);
    try {
      const res = await fetch(`${apiUrl}/api/workspaces/${wsId}/branding`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        // The auto-branding marks (GET-1232) ride along, so it never runs again after a reset.
        body: JSON.stringify({ branding: { ...normalizeBranding(draft), ...brandingMeta(ws?.branding) } }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(body?.error === "branding_unavailable" ? t("settings.branding.unavailable") : t("settings.branding.saveFailed"));
        return;
      }
      // Apply now; /me then confirms it (BrandingSync).
      applyBranding(body.branding, { workspaceName: wsName });
      cacheBranding(wsId, body.branding, wsName);
      toast.success(t("settings.branding.saved"));
      refreshUserData();
    } catch { toast.error(t("settings.branding.saveFailed")); }
    finally { setSaving(false); }
  };

  const imageRow = (key: ImageKey, label: string, square = false) => {
    const src = draft[key] ?? null;
    return (
      <SettingsRow label={label}>
        {/* The dark logo sits on a dark tile, so you see it the way dark mode will. */}
        <SettingsImage src={src} square={square} dark={key === "logo_dark"}
          fallback={<span className="text-[12px] text-muted-foreground/60">{square ? (wsName || "?").charAt(0).toUpperCase() : ""}</span>} />
        <button type="button" className={headingButtonCls} onClick={() => upload(key)}><Upload />{t("settings.branding.upload")}</button>
        {siteLogo && <button type="button" className={headingButtonCls} onClick={() => void fromWebsite(key)}><Globe />{t("settings.branding.fromWebsite")}</button>}
        {src && <button type="button" className={headingButtonCls} onClick={() => set({ [key]: undefined })}>{t("settings.branding.remove")}</button>}
      </SettingsRow>
    );
  };

  const accent = normalizeHex(draft.accent);
  const pale = accent ? tooLightOnWhite(accent) : false;

  return (
    <>
      <SettingsGroup title={t("settings.branding.preview")} bodyClassName="bg-transparent">
        <BrandingPreview branding={draft} mode={theme} name={wsName} />
      </SettingsGroup>

      <SettingsGroup title={t("settings.branding.identity")}>
        {imageRow("logo_light", t("settings.branding.logoLight"))}
        {imageRow("logo_dark", t("settings.branding.logoDark"))}
        {imageRow("icon", t("settings.branding.appIcon"), true)}
      </SettingsGroup>

      <SettingsGroup title={t("settings.branding.look")}>
        <SettingsRow label={t("settings.branding.accent")} hint={pale ? t("settings.branding.lowContrast") : undefined}>
          <SettingsSwatches label={t("settings.branding.accent")} colors={ACCENT_PRESETS} value={accent} onChange={setAccent} onColor={textOn} />
          <input
            aria-label={t("settings.branding.hexLabel")} value={hex} placeholder="#ff5e00" spellCheck={false}
            onChange={(e) => { setHex(e.target.value); const h = normalizeHex(e.target.value); if (h) set({ accent: h }); else if (!e.target.value.trim()) set({ accent: undefined }); }}
            onBlur={() => { if (hex.trim() && !normalizeHex(hex)) toast.error(t("settings.branding.invalidHex")); }}
            className={cn(fieldCls, "w-[104px] font-mono sm:w-[104px]")}
          />
          <button type="button" className={headingButtonCls} onClick={() => void fromLogo()} disabled={picking}><Pipette />{t("settings.branding.fromLogo")}</button>
        </SettingsRow>
        <SettingsRow label={t("settings.branding.sidebar")}>
          <SettingsSegmented<SidebarStyle> label={t("settings.branding.sidebar")} value={draft.sidebar ?? "light"} onChange={(v) => set({ sidebar: v })}
            options={[
              { value: "light", label: t("settings.branding.sidebarLight") },
              { value: "tinted", label: t("settings.branding.sidebarTinted") },
              { value: "dark", label: t("settings.branding.sidebarDark") },
            ]} />
        </SettingsRow>
        <SettingsRow label={t("settings.branding.corners")}>
          <SettingsSegmented<CornerStyle> label={t("settings.branding.corners")} value={draft.corners ?? "default"} onChange={(v) => set({ corners: v })}
            options={[
              { value: "sharp", label: t("settings.branding.cornersSharp") },
              { value: "default", label: t("settings.branding.cornersDefault") },
              { value: "round", label: t("settings.branding.cornersRound") },
            ]} />
        </SettingsRow>
        <SettingsRow label={t("settings.branding.font")}>
          <div className="w-[200px]">
            <SettingsSelect<FontChoice> label={t("settings.branding.font")} value={draft.font ?? "default"} onChange={(v) => set({ font: v })}
              options={FONT_CHOICES.map((f) => ({
                value: f,
                label: f === "default" ? t("settings.branding.fontDefault") : f === "system" ? t("settings.branding.fontSystem") : FONTS[f].label,
              }))} />
          </div>
        </SettingsRow>
        <SettingsRow label={t("settings.branding.browserTab")}>
          <Switch checked={!!draft.browser_tab} onCheckedChange={(v) => set({ browser_tab: v })} aria-label={t("settings.branding.browserTab")} />
        </SettingsRow>
      </SettingsGroup>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1">
          <Button variant="ghost" onClick={() => void brandFromLogo()} disabled={branding || !siteLogo}>
            <Wand2 />{t("settings.branding.brandFromLogo")}
          </Button>
          <Button variant="ghost" onClick={() => { setDraft({}); setHex(""); }} disabled={!Object.keys(normalizeBranding(draft)).length}>
            <RotateCcw />{t("settings.branding.reset")}
          </Button>
        </div>
        {dirty && (
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => { setDraft(saved); setHex(saved.accent ?? ""); }}>{t("settings.general.discard")}</Button>
            <Button onClick={() => void save()} disabled={saving}>{saving ? t("common.saving") : t("common.save")}</Button>
          </div>
        )}
      </div>
    </>
  );
}

/**
 * The live preview: a mini sidebar, a button, a selected row and a tag, drawn with the draft's
 * tokens for the person's current mode. The tokens are set as inline custom properties on the
 * panel, so nothing outside it changes until Save.
 */
function BrandingPreview({ branding, mode, name }: { branding: Branding; mode: "light" | "dark"; name: string }) {
  const t = useT();
  const vars = brandingVars(branding);
  // From index.css's values up, so the preview shows the draft, not whatever the app has saved.
  const panelVars: Record<string, string> = { ...DEFAULT_TOKENS[mode], ...(mode === "dark" ? vars.dark : vars.light) };
  // Corners and font are written to light only (they hold in both modes).
  const shared: Record<string, string> = {};
  if (vars.light["--radius"]) shared["--radius"] = vars.light["--radius"];
  if (vars.light["--font-app"]) shared["--font-app"] = vars.light["--font-app"];
  const railVars = mode === "light" ? vars.railLight : {};
  const logo = logoFor(branding, mode);
  const fontFamily = shared["--font-app"] ? "var(--font-app)" : undefined;

  return (
    <div style={{ ...panelVars, ...shared, fontFamily } as CSSProperties}
      className="flex h-[200px] overflow-hidden rounded-xl border border-border/70 bg-rail text-foreground">
      {/* Mini sidebar */}
      <div style={railVars as CSSProperties} className="flex w-[150px] shrink-0 flex-col gap-0.5 bg-rail p-2 text-foreground">
        <div className="mb-2 flex items-center gap-2 px-1.5 py-1">
          {branding.icon
            ? <img src={branding.icon} alt="" className="h-5 w-5 rounded-md object-cover" />
            : logo
              ? <span className={cn("flex h-5 w-5 items-center justify-center overflow-hidden rounded-md", logo.plate && "bg-white")}><img src={logo.src} alt="" className="max-h-4 max-w-4 object-contain" /></span>
              : <span className="flex h-5 w-5 items-center justify-center rounded-md bg-brand text-[10.5px] font-medium text-brand-foreground">{(name || "O").charAt(0).toUpperCase()}</span>}
          <span className="truncate text-[12.5px] font-medium">{name}</span>
        </div>
        {[
          { icon: Home, label: t("settings.branding.previewHome"), active: true },
          { icon: Building2, label: t("settings.branding.previewAccounts") },
          { icon: CheckSquare, label: t("settings.branding.previewTasks") },
        ].map((r) => (
          <div key={r.label} className={cn("flex items-center gap-2 rounded-lg px-2 py-[5px] text-[12.5px]", r.active ? "bg-[var(--rail-active)] text-foreground" : "text-foreground/85")}>
            <r.icon className="h-[14px] w-[14px] text-muted-foreground/80" strokeWidth={1.75} />
            {r.label}
          </div>
        ))}
      </div>
      {/* Mini content panel */}
      <div className="m-2 ml-0 flex min-w-0 flex-1 flex-col gap-3 rounded-lg border border-border bg-background p-3">
        <div className="flex items-center justify-between gap-2">
          {logo
            ? <span className={cn("flex h-6 items-center rounded px-1", logo.plate && "bg-white")}><img src={logo.src} alt="" className="max-h-5 max-w-[110px] object-contain" /></span>
            : <span className="text-[13px] font-semibold">{t("settings.branding.previewAccounts")}</span>}
          <span className="inline-flex h-7 items-center rounded-lg bg-primary px-2.5 text-[12px] font-medium text-primary-foreground">{t("settings.branding.previewButton")}</span>
        </div>
        <div className="overflow-hidden rounded-lg border border-border/70 text-[12.5px]">
          <div className="flex items-center justify-between bg-selected px-2.5 py-1.5">
            <span className="font-medium">{t("settings.branding.previewRowA")}</span>
            <span className="rounded-md bg-brand/15 px-1.5 py-0.5 text-[11px] font-medium text-brand-ink">{t("settings.branding.previewTag")}</span>
          </div>
          <div className="flex items-center justify-between border-t border-border/60 bg-hover px-2.5 py-1.5">
            <span className="text-ink-2">{t("settings.branding.previewRowB")}</span>
            <span className="text-[11.5px] text-brand-ink underline underline-offset-2">example.com</span>
          </div>
        </div>
      </div>
    </div>
  );
}
