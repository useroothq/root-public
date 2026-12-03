import { useState, useEffect, useMemo, Suspense, type ReactNode } from "react";
import { useNavigate, useSearchParams, useLocation, Link, Navigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  Trash2, Copy, Check, Upload, ChevronDown, MoreHorizontal, Lock, Globe, Sparkles, Shuffle,
} from "lucide-react";
import { CharacterFace, UserAvatar } from "@/components/ui/character-avatar";
import { MemberAvatar } from "@/components/ui/member-avatar";
import {
  COLORS, COLOR_NAMES, FACES, characterLabel, colorLabel, faceName, formatCharacter, isCharacterValue, resolveAvatar,
  shuffleCharacter, type Character,
} from "@/lib/characterAvatar";
import { AccountSecurity } from "@/contexts/auth/select";
import { useAuth } from "@/contexts/AuthContext";
import { usePlan } from "@/hooks/usePlan";
import { InstanceSetup } from "@/components/settings/InstanceSetup";
import { InferenceLogs } from "@/components/settings/InferenceLogs";
import { AiSettings } from "@/components/settings/AiSettings";
import { PREVIEW } from "@/lib/preview";
import { useTheme } from "@/contexts/ThemeContext";
import { toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import { type SettingsTab } from "@/components/mind/shared";
import {
  AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogFooter,
  AlertDialogTitle, AlertDialogDescription, AlertDialogAction, AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import ApiKeys from "@/pages/ApiKeys";
import KeyDetail from "@/pages/KeyDetail";
import Integrations from "@/pages/Integrations";
import Webhooks from "@/pages/Webhooks";
import { RepositoriesPane } from "@/components/settings/RepoPane";
import { TeamMember } from "@/components/settings/TeamMember";
import { ApiActivity } from "@/components/settings/ApiActivity";
import { activeTeam } from "@/lib/activeTeam";
import { cloud } from "@/lib/cloud";
import { cn } from "@/lib/utils";
import { suggestedDomain } from "@/lib/ownDomain";
import { PageTopBar } from "@/components/ui/page-top-bar";
import { SettingsPage, SettingsGroup, SettingsRow, SettingsField, SettingsSelect, SettingsEmpty, fieldCls, wideFieldCls, smallSwitchCls, settingsTableCls, settingsThCls, settingsTdCls, settingsTrCls } from "@/components/settings/SettingsKit";
import { SecurityPreview } from "@/components/settings/SettingsSecurity";
import {
  effectiveNotifPrefs, notifRowsFor, isOn as isNotifOn,
  setOn as setNotifOn, type NotifPrefs,
} from "@/components/settings/notificationPrefs";
import { Button } from "@/components/ui/button";
import { PersonAvatar } from "@/components/ui/owner-filter";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuCheckboxItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { when } from "@/lib/format";
import { SettingsNavList, SettingsTabs } from "@/components/settings/SettingsRail";
import { AppSidebar } from "@/components/AppSidebar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { settingsNav, resolveSection, railIdOf, tabsOf, type SettingsGroup as NavGroup, type SettingsNavItem } from "@/components/settings/settingsNav";
import { faviconUrl } from "@/lib/externalImages";
import { lazyOr, SectionLoadFailed } from "@/lib/lazyChunk";
import { SelfPage } from "@/components/settings/SelfPage";
import { BrandingSettings } from "@/components/settings/BrandingSettings";
import { BRANDING_ENABLED } from "@/lib/branding/apply";
import { PermissionsSettings, MyMailSettings } from "@/components/settings/PermissionsSettings";
import { CompetitorPages } from "@/components/settings/CompetitorPages";
import { APP_LANGUAGES, LANGUAGE_NAMES, applyLanguage, getAppLanguage, resolveLanguage, useT, type AppLanguage, type TFn, type TKey } from "@/i18n";
import { Trans } from "react-i18next";
import { appLocale } from "@/i18n/languages";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

// The jobs a member can tell their agent they do. Values must stay in lockstep
// with JOB_ROLES in apps/api/src/routes/api/me.mjs — the API rejects anything
// it doesn't recognise, and the agent turns the value into a brief.
const JOB_ROLE_OPTIONS: { value: string; label: string }[] = [
  { value: "",                  label: "Not set" },
  // One role that means every lens — the champion who bought this and is standing it up, who
  // needs the SDR's view and the CS read and the leadership roll-up without holding nine
  // separate roles that go stale the moment a tenth is added.
  { value: "ambassador",        label: "Ambassador (all views)" },
  { value: "founder",           label: "Founder" },
  { value: "sales",             label: "Sales" },
  { value: "account_executive", label: "Account executive" },
  { value: "sdr",               label: "SDR" },
  { value: "revops",            label: "RevOps" },
  { value: "marketing",         label: "Marketing" },
  { value: "customer_success",  label: "Customer success" },
  { value: "agency",            label: "Agency / consultant" },
  { value: "engineer",          label: "Engineer" },
  { value: "other",             label: "Other" },
];

// A job role in the reader's language (GET-1216); the stored value never changes.
const roleName = (t: TFn, value: string) =>
  JOB_ROLE_OPTIONS.some((o) => o.value === value) ? t(`settings.roles.${value || "none"}` as TKey) : value;

// The rail and its tabs in the reader's language: the nav data stays English (pinned by tests),
// each row is named by its id at render.
const navLabel = (t: TFn, id: string, fallback: string) => t(`settings.nav.${id}` as TKey, { defaultValue: fallback });
function translateNav<T extends { id: string; label: string; tabLabel?: string }>(t: TFn, items: T[]): T[] {
  return items.map((i) => ({
    ...i,
    label: navLabel(t, i.id, i.label),
    ...(i.tabLabel ? { tabLabel: t(`settings.navTab.${i.id}` as TKey, { defaultValue: i.tabLabel }) } : {}),
  }));
}

// A small segmented control for the agent's formatting preferences.
function Seg({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: { v: string; l: string }[] }) {
  return (
    <div className="inline-flex rounded-lg border border-border/70 p-0.5">
      {options.map(o => (
        <button
          key={o.v}
          type="button"
          onClick={() => onChange(o.v)}
          className={"rounded-md px-3 py-1 text-[12.5px] transition-colors " + (value === o.v ? "bg-foreground font-medium text-background" : "text-muted-foreground hover:text-foreground")}
        >
          {o.l}
        </button>
      ))}
    </div>
  );
}

// ── shared styles (work in both light + dark) ───────────────────────────────
// The invite row's fields: the 32px field of the boards, sized by the row rather than fixed.
const inviteFieldCls =
  "h-8 min-w-0 rounded-lg border border-input bg-card px-2.5 text-[13px] text-foreground outline-none " +
  "transition-colors duration-fast placeholder:text-muted-foreground/70 focus:border-foreground/30";
// The select fields of the rows: the shared Select (the menu every popup uses), at the 32px field
// size. Radix reserves "" for "no value", so an empty choice rides on NONE.
const selectCls =
  "h-8 rounded-lg bg-card px-2.5 text-[13px] focus:ring-0 focus:ring-offset-0 focus:border-foreground/30 data-[placeholder]:text-muted-foreground";
const NONE = "__none";
// A value you can change in place: reads as text, opens a menu.
const ghostSelectCls =
  "inline-flex h-[26px] max-w-[200px] items-center gap-1 rounded-[7px] px-2 text-[12.5px] text-foreground " +
  "transition-colors duration-fast hover:bg-hover";

// A small picture of the app in each theme, for Preferences › Appearance (GET-1158). System is
// split down the middle. Fixed colours on purpose: each swatch shows its theme whatever is on.
function ThemeSwatch({ kind, on }: { kind: "light" | "system" | "dark"; on: boolean }) {
  const pane = (dark: boolean) => (
    <div className={cn("flex h-full w-full gap-1.5 p-2", dark ? "bg-[#1b1b1d]" : "bg-[#f6f6f4]")}>
      <div className={cn("w-[28%] rounded-[5px]", dark ? "bg-[#26262a]" : "bg-[#e9e9e6]")} />
      <div className={cn("flex flex-1 flex-col gap-1.5 rounded-[5px] p-1.5", dark ? "bg-[#232326]" : "bg-white")}>
        <div className={cn("h-1.5 w-3/5 rounded-full", dark ? "bg-[#3a3a3f]" : "bg-[#dcdcd8]")} />
        <div className={cn("h-1.5 w-2/5 rounded-full", dark ? "bg-[#33333a]" : "bg-[#e8e8e4]")} />
      </div>
    </div>
  );
  return (
    <div className={cn(
      "relative aspect-[16/10] w-full overflow-hidden rounded-xl border transition-shadow duration-fast",
      on ? "border-foreground/70 shadow-[0_0_0_1px_hsl(var(--foreground)/0.7)]" : "border-border/70 group-hover:border-foreground/25",
    )}>
      {kind === "system"
        ? <div className="flex h-full"><div className="w-1/2 overflow-hidden">{pane(false)}</div><div className="w-1/2 overflow-hidden">{pane(true)}</div></div>
        : pane(kind === "dark")}
    </div>
  );
}

// A section is wrapped in this shell: the settings page kit (GET-625) — a
// centered ~680px column (the top bar names it). `wide` is for the app pages embedded here (integrations,
// webhooks, keys), which bring their own lists and need the room.
function SectionShell({ title, description, children, wide }: {
  title?: string; description?: string; children: ReactNode; wide?: boolean;
}) {
  return <SettingsPage title={title} description={description} wide={wide}>{children}</SettingsPage>;
}

// The GTM roles a founder can assign to a teammate (excludes "Not set" and "Other").
const ASSIGNABLE_ROLES = JOB_ROLE_OPTIONS.filter((o) => o.value && o.value !== "other");

// A multi-select of a member's role(s). The founder picks any combination; each becomes a
// tab on that person's Reporting page, and SDR/BDR unlock Coaching.
function MemberRoleEditor({ roles, onChange, disabled }: { roles: string[]; onChange: (r: string[]) => void; disabled?: boolean }) {
  const t = useT();
  const toggle = (v: string) => onChange(roles.includes(v) ? roles.filter((r) => r !== v) : [...roles, v]);
  const label = roles.length === 0 ? t("settings.roles.setRoles") : roles.map((r) => roleName(t, r)).join(", ");
  if (disabled) {
    return <span className="block max-w-[200px] truncate text-[12.5px] text-muted-foreground">{roles.length ? label : "—"}</span>;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={ghostSelectCls + (roles.length ? "" : " text-muted-foreground")}>
          <span className="truncate">{label}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 w-52 overflow-y-auto">
        {ASSIGNABLE_ROLES.map((o) => (
          <DropdownMenuCheckboxItem
            key={o.value}
            checked={roles.includes(o.value)}
            onCheckedChange={() => toggle(o.value)}
            onSelect={(e) => e.preventDefault()}
          >
            {roleName(t, o.value)}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Settings › Data model (GET-1113): the schema editor, open source since GET-1617. Lazy, so the
// diagram and its layout library stay out of the Settings chunk.
const DataModelSettings = lazyOr<{ workspaceId: string }>(
  () => import("@/components/dataModel/DataModel").then((m) => ({ default: m.DataModel })),
  SectionLoadFailed,
);

// Running the workspace lives here, under Workspace (GET-430). It spent a while as the space's
// Admin group, which made the sidebar carry two kinds of thing: where the company's knowledge
// is, and where the company is administered. The sidebar is for the first; this is the second.
// `embedded` + `forceSection` stay so another surface can still mount a single panel.
export default function Settings({ embedded = false, forceSection }: { embedded?: boolean; forceSection?: SettingsTab } = {}) {
  const { userData, session, refreshUserData, signOut } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // The operator account. Cloud's Admin row and section (cloud/settings) are for it alone; which
  // account that is, the Workspace layer decides (GET-761). Server-side, the /admin/* routes and
  // APIs are still gated on is_admin (ADMIN_EMAILS). An open-source build has no operator.
  const isOwner = cloud.settings?.isOwner?.(userData?.user?.email ?? "") ?? false;
  // Workspace admin = the founder or anyone with an owner/admin role in the workspace.
  // /me already reports both, so this is known on first paint (no fetch, no flash).
  const myWsRole = String(userData?.workspace_role ?? "").toLowerCase();
  const isWorkspaceAdmin = !!userData?.is_founder || ["founder", "owner", "admin"].includes(myWsRole);
  const { mode, setMode, theme } = useTheme();
  const t = useT();
  const token = session?.access_token;
  const teamId = activeTeam(userData)?.id;
  const workspaceId = userData?.workspace?.id ?? "";

  // ── The rail (GET-625). The registry and its rules live in settingsNav.ts so they can be
  // tested without React: admin gating, self-host, the hidden sections staying hidden.
  const { selfHosted, can: canForNav } = usePlan();
  const SECTIONS = useMemo(
    () => translateNav(t, settingsNav({ isWorkspaceAdmin, isOwner, selfHosted, can: canForNav }, cloud.settings?.navRows)),
    [t, isWorkspaceAdmin, isOwner, selfHosted, canForNav],
  );

  // Two surfaces, one component. `/connect` shows the PERSONAL groups; `/settings` shows
  // everything. (`/connect` now redirects to /settings, so the personal scope only remains for
  // a caller that mounts this under that path.)
  const location = useLocation();
  const scope: "personal" | "workspace" = !embedded && location.pathname.startsWith("/connect") ? "personal" : "workspace";
  const PERSONAL_GROUPS: NavGroup[] = ["Account", "Agent"];
  const inScope = scope === "personal" ? SECTIONS.filter(s => PERSONAL_GROUPS.includes(s.group)) : SECTIONS;
  const fallback: SettingsTab = "profile";
  const basePath = scope === "personal" ? "/connect" : "/settings";

  // Resolve the active section from `?section=`, honouring the legacy aliases (team → general,
  // usage → billing, privacy → profile, brains/market → general) so old deep links keep working.
  // Anything unknown or out of the rail falls back to Account.
  const resolved: SettingsTab = forceSection ?? (resolveSection(searchParams.get("section"), inScope, fallback) as SettingsTab);
  // A page this viewer may not open (admins only) or that is not built yet (GET-1154) draws a
  // one-line notice instead of its panel, and loads nothing.
  const resolvedItem = inScope.find(s => s.id === resolved);
  const blocked: "admins" | "soon" | null = resolvedItem?.soon ? "soon" : resolvedItem?.adminOnly && !isWorkspaceAdmin ? "admins" : null;
  const section: SettingsTab = blocked ? ("__blocked" as SettingsTab) : resolved;
  // The Workspace layer's sections (GET-754); "billing" is its Billing for the workspace plans.
  const CloudSection = cloud.settings?.sections?.[section];
  const goto = (id: SettingsTab) => navigate(`${basePath}?section=${id}`);
  const activeItem = resolvedItem;
  // The rail row it lights and the page's tabs (GET-1154): a tab lights its page.
  const railId = railIdOf(resolved, inScope);
  const railItem = inScope.find(s => s.id === railId) ?? activeItem;
  const tabs = tabsOf(resolved, inScope);
  const person = isWorkspaceAdmin ? searchParams.get("person") : null;

  // A row that is its own page (integrations, webhooks, keys, billing — on every plan since
  // GET-660) is never rendered here: an old /settings?section=… link goes to that page with its
  // query intact, because the pages read it (?connect= on Integrations; ?plan / ?interval / ?code
  // on the Usage page, from the backfill pill and the drip email's annual-checkout link).
  const pageHref = activeItem?.href;
  useEffect(() => {
    if (embedded || forceSection || !pageHref) return;
    navigate(`${pageHref}${location.search}`, { replace: true });
  }, [embedded, forceSection, pageHref, location.search, navigate]);
  // A connect link for a tool that lives on the other Sources page: go there and connect it
  // there, so the new connection appears in the list you are looking at.
  const forwardSource = (side: "personal" | "company", slug: string) =>
    navigate(`${basePath}?section=${side === "company" ? "company-sources" : "integrations"}&connect=${encodeURIComponent(slug)}`, { replace: true });

  // (ICP model moved to the company surface — components/IcpModel.tsx — its single home.)

  // Profile
  const [name, setName] = useState(userData?.user?.name ?? "");
  const [nameSaving, setNameSaving] = useState(false);

  // ── Agent personalization (this member, this workspace) ──
  const [jobRole, setJobRole] = useState("");
  const [agentPrefs, setAgentPrefs] = useState<{ format?: string; length?: string }>({});
  const [agentSaving, setAgentSaving] = useState(false);
  const [agentLoaded, setAgentLoaded] = useState(false);

  // ── Notifications (this member, this workspace) ──
  // What the member stored (null until loaded / never set). The shown prefs merge it over the
  // role's defaults on every render, so a role that resolves after the load still counts.
  const [notifStored, setNotif] = useState<Partial<NotifPrefs> | null>(null);
  const notif = useMemo(() => effectiveNotifPrefs(notifStored, isWorkspaceAdmin), [notifStored, isWorkspaceAdmin]);
  const [notifLoaded, setNotifLoaded] = useState(false);
  const [notifSaving, setNotifSaving] = useState(false);

  // Team. The plan decides HOW a member is onboarded: on the API plan the TEAM layer
  // is off, so members are headless — they self-provision over the CLI (`root join`) and
  // work through their own agent, never as an in-app seat. So we hide the email invite and
  // lead with the CLI link. On the Growth-family plans (inAppAgent on) members are real
  // in-app collaborators, so the email invite leads and the CLI link is a secondary path.
  // `can` treats the pre-load state as open, so we default to showing the email invite
  // until the plan resolves (never hide it from a Growth admin mid-load).
  const { can: canFeature, loading: planLoading } = usePlan();
  const memberIsInApp = planLoading || canFeature("inAppAgent");
  const [members, setMembers] = useState<any[]>([]);
  const [memberRoles, setMemberRoles] = useState<Record<string, string[]>>({});
  const [invitations, setInvitations] = useState<any[]>([]);
  const [teamLoading, setTeamLoading] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteName, setInviteName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState("member");   // workspace role: member | admin
  const [inviteGtmRole, setInviteGtmRole] = useState("");   // GTM role (AE/SDR/…), pre-assigned
  const [inviting, setInviting] = useState(false);
  const [joinCmd, setJoinCmd] = useState<string | null>(null);
  const [joinGenerating, setJoinGenerating] = useState(false);
  const [joinCopied, setJoinCopied] = useState(false);
  const [workspaceName, setWorkspaceName] = useState(activeTeam(userData)?.name ?? "");
  const [wsNameSaving, setWsNameSaving] = useState(false);

  // Company name + website are stored on the workspace row so they round-trip
  // cleanly between onboarding (which writes them) and Settings (which edits).
  const [companyName, setCompanyName] = useState(userData?.workspace?.name ?? "");
  const [companyUrl, setCompanyUrl] = useState(userData?.workspace?.website ?? "");
  const [companyTimezone, setCompanyTimezone] = useState(userData?.workspace?.timezone ?? "");
  const [companySaving, setCompanySaving] = useState(false);
  // The fields follow what is saved (GET-1087). They were seeded once, from whatever /me said when the
  // page first drew: a page opened before /me answered, or before a save elsewhere came back, kept
  // showing the old name, and saving General again wrote that old name back over the new one.
  const savedTeamName = activeTeam(userData)?.name ?? "";
  useEffect(() => { setWorkspaceName(savedTeamName); }, [savedTeamName]);
  useEffect(() => { setCompanyName(userData?.workspace?.name ?? ""); }, [userData?.workspace?.name]);
  useEffect(() => { setCompanyUrl(userData?.workspace?.website ?? ""); }, [userData?.workspace?.website]);
  // No website yet: offer the work domain the connected tools sign in on (GET-1087).
  const [domainOffer, setDomainOffer] = useState<string | null>(null);
  useEffect(() => {
    if (!token || !workspaceId || String(userData?.workspace?.website ?? "").trim()) return;
    fetch(`${apiUrl}/api/workflow-providers/connections?workspace_id=${workspaceId}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null)).then((d) => setDomainOffer(suggestedDomain(d?.connections ?? []))).catch(() => {});
  }, [token, workspaceId, userData?.workspace?.website]);
  const adoptDomainOffer = async () => {
    if (!domainOffer || !token) return;
    const website = `https://${domainOffer}`;
    const res = await fetch(`${apiUrl}/api/workspaces/${workspaceId}`, {
      method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify({ website }),
    }).catch(() => null);
    if (!res?.ok) { toast.error(t("settings.general.websiteFailed")); return; }
    setCompanyUrl(website);
    setDomainOffer(null);
    toast.success(t("settings.general.websiteSaved"));
  };

  // ── Privacy & data (GDPR export + self-service erasure) ──
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState("");
  const [deleting, setDeleting] = useState(false);
  const myEmail = userData?.user?.email ?? "";

  const exportMyData = async () => {
    try {
      const res = await fetch(`${apiUrl}/api/users/me/export`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "root-export.json"; a.click();
      URL.revokeObjectURL(url);
      toast.success(t("settings.profile.exportDone"));
    } catch { toast.error(t("settings.profile.exportFailed")); }
  };

  const deleteAccount = async () => {
    setDeleting(true);
    try {
      const res = await fetch(`${apiUrl}/api/users/me`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ confirm: true }),
      });
      if (!res.ok) throw new Error();
      toast.success(t("settings.profile.deleted"));
      setTimeout(() => signOut(), 800);
    } catch { toast.error(t("settings.profile.deleteFailed")); setDeleting(false); }
  };
  const saveCompany = async () => {
    if (!token || !workspaceId) {
      toast.error(t("settings.general.notReady"));
      return;
    }
    setCompanySaving(true);
    try {
      // Only send timezone when it actually changed — an unconditional send
      // turns EVERY name/website save into a 500 on a deployment whose DB
      // hasn't run the timezone migration yet (PostgREST rejects the column).
      const savedTz = String(userData?.workspace?.timezone ?? "").trim();
      const body: Record<string, unknown> = {
        name: companyName.trim() || undefined,
        website: companyUrl.trim(),
      };
      if (companyTimezone.trim() !== savedTz) body.timezone = companyTimezone.trim() || null;
      const res = await fetch(`${apiUrl}/api/workspaces/${workspaceId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error || `HTTP ${res.status}`);
      }
      toast.success(t("settings.general.companySaved"));
      refreshUserData();
    } catch (err: any) {
      console.error("saveCompany failed:", err);
      toast.error(err?.message || t("common.couldNotSaveNow"));
    } finally {
      setCompanySaving(false);
    }
  };

  useEffect(() => {
    setName(userData?.user?.name ?? "");
    setWorkspaceName(activeTeam(userData)?.name ?? "");
    setCompanyName(userData?.workspace?.name ?? "");
    setCompanyUrl(userData?.workspace?.website ?? "");
    setCompanyTimezone(userData?.workspace?.timezone ?? "");
  }, [userData]);

  const [accessLog, setAccessLog] = useState<any[]>([]);
  const [accessLogLoading, setAccessLogLoading] = useState(false);
  const [openVisibility, setOpenVisibility] = useState(true);
  const [isWsAdmin, setIsWsAdmin] = useState(false);
  const [govEstate, setGovEstate] = useState<any>(null);
  const [govSources, setGovSources] = useState<any[]>([]);
  const [govMembers, setGovMembers] = useState<any[]>([]);
  // Model access policy — which models may run in this workspace — lives on the Model
  // providers page under the space's Admin root, where a vendor toggle writes the allowlist.
  // It was half-here before: the state and the save existed, nothing rendered them.
  const loadAccessLog = async () => {
    if (!workspaceId || !token) return;
    setAccessLogLoading(true);
    try {
      // no-store: the visibility toggle must reflect the live saved value, never a
      // heuristically-cached older response.
      const opts = { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" as RequestCache };
      const [logRes, setRes, memRes, govRes] = await Promise.all([
        fetch(`${apiUrl}/api/workspaces/${workspaceId}/access-log`, opts),
        fetch(`${apiUrl}/api/workspaces/${workspaceId}/settings`, opts),
        fetch(`${apiUrl}/api/workspaces/${workspaceId}/members`, opts),
        fetch(`${apiUrl}/api/workspaces/${workspaceId}/governance`, opts),
      ]);
      if (logRes.ok) setAccessLog((await logRes.json()).log ?? []);
      if (setRes.ok) {
        const s = await setRes.json();
        setOpenVisibility(s.open_account_visibility !== false);
      }
      if (memRes.ok) {
        const ms = (await memRes.json()).members ?? [];
        const me = ms.find((m: any) => (m.user_id ?? m.users?.id) === userData?.user?.id);
        setIsWsAdmin(me ? ["owner", "admin"].includes(me.role) : false);
      }
      if (govRes.ok) {
        const g = await govRes.json();
        setGovEstate(g.estate ?? null);
        setGovSources(g.sources ?? []);
        setGovMembers(g.members ?? []);
      }
    } finally { setAccessLogLoading(false); }
  };
  const [confirmVisOpen, setConfirmVisOpen] = useState(false);
  const [pendingVis, setPendingVis] = useState(true);
  const requestToggle = (next: boolean) => {
    if (!isWsAdmin) return;
    setPendingVis(next);
    setConfirmVisOpen(true);
  };
  const applyVisibility = async () => {
    const next = pendingVis;
    setConfirmVisOpen(false);
    setOpenVisibility(next);
    try {
      const res = await fetch(`${apiUrl}/api/workspaces/${workspaceId}/visibility`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ open: next }),
      });
      if (!res.ok) setOpenVisibility(!next);
    } catch { setOpenVisibility(!next); }
  };

  // Export the audit log as CSV — the sovereignty receipt: who did what, when.
  const exportAuditLog = () => {
    if (!accessLog.length) return;
    const esc = (v: any) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = accessLog.map((e) => [
      new Date(e.at).toISOString(),
      e.action,
      e.actor_name ?? "",
      e.member_name ?? "",
      e.account_name ?? e.meta_label ?? "",
      e.via ?? "",
    ].map(esc).join(","));
    const csv = ["timestamp,action,actor,member,target,via", ...rows].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = `root-audit-log-${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const [teamActivity, setTeamActivity] = useState<Record<string, { last_active_at: string | null; calls_7d: number; agents: { name: string; last_at: string }[] }>>({});
  const [teamSkills, setTeamSkills] = useState<Record<string, number>>({});
  const [skillTitle, setSkillTitle] = useState("");
  const loadTeam = async () => {
    if (!teamId || !token) return;
    setTeamLoading(true);
    try {
      const h = { Authorization: `Bearer ${token}` };
      const [mRes, iRes] = await Promise.all([
        fetch(`${apiUrl}/api/teams/${teamId}/members`, { headers: h }),
        fetch(`${apiUrl}/api/teams/${teamId}/invitations`, { headers: h }),
      ]);
      if (mRes.ok) setMembers((await mRes.json()).members ?? []);
      // Each person's agents and last activity (GET-1120): admins only, and the table reads fine without it.
      if (workspaceId && isWorkspaceAdmin) {
        const aRes = await fetch(`${apiUrl}/api/usage/team?workspaceId=${workspaceId}`, { headers: h });
        if (aRes.ok) { const a = await aRes.json(); setTeamActivity(a.members ?? {}); setTeamSkills(a.skills ?? {}); }
      }
      if (iRes.ok) setInvitations((await iRes.json()).invitations ?? []);
      // Each member's assigned role(s) — the founder edits these below.
      if (workspaceId) {
        const rRes = await fetch(`${apiUrl}/api/workspaces/${workspaceId}/member-roles`, { headers: h });
        if (rRes.ok) setMemberRoles((await rRes.json()).roles ?? {});
      }
    } finally { setTeamLoading(false); }
  };

  // The founder assigns a member's role(s) — drives their Reporting tabs + the Coaching gate.
  const saveMemberRoles = async (uid: string, roles: string[]) => {
    setMemberRoles((prev) => ({ ...prev, [uid]: roles }));
    if (!workspaceId || !token) return;
    try {
      await fetch(`${apiUrl}/api/workspaces/${workspaceId}/members/${uid}/roles`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ roles }),
      });
    } catch { /* optimistic */ }
  };

  useEffect(() => {
    if (section === "members") loadTeam();
    if (section === "governance") loadAccessLog();
    // Keyed on workspaceId/teamId AND whether a token exists — token and userData
    // populate on independent async paths, so on a hard reload the token can arrive
    // AFTER workspaceId. The loaders guard on both; without a token dependency they'd
    // bail once and never retry, leaving the visibility toggle stuck on its default.
    // We key on `!!token` (a boolean), NOT `token` itself: it flips false→true once
    // and stays true across the ~30s rotations, so this never re-fires on rotation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, workspaceId, teamId, !!token]);

  const personRow = person ? members.find((x) => (x.user_id ?? x.id) === person) : undefined;
  const personName: string = personRow?.name ?? personRow?.users?.name ?? personRow?.user?.name ?? "";

  const queryClient = useQueryClient();
  const [avatarSaving, setAvatarSaving] = useState(false);

  // The picked character shows at once; the saved value catches up on refreshUserData (GET-1206).
  const [draftAvatar, setDraftAvatar] = useState<string | null | undefined>(undefined);
  const storedAvatar = draftAvatar !== undefined ? draftAvatar : (userData?.user?.profile_picture_url ?? null);
  const avatarSeed = userData?.user?.id || userData?.user?.email || "";
  const shownAvatar = resolveAvatar(storedAvatar, avatarSeed);
  const shownCharacter: Character | null = shownAvatar.kind === "character" ? { face: shownAvatar.face, color: shownAvatar.color } : null;

  const saveAvatar = async (value: string | null) => {
    if (!token) return;
    const character = isCharacterValue(value);
    setDraftAvatar(value);
    setAvatarSaving(true);
    try {
      const res = await fetch(`${apiUrl}/api/users/me`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ profile_picture_url: value }),
      });
      if (res.ok) {
        // A character pick is quiet: you see it change. A photo or a removal says so.
        if (!character) toast.success(value ? t("settings.profile.photoUpdated") : t("settings.profile.photoRemoved"));
        await refreshUserData();
        // Owner columns read faces from the members list; let them see the new one now (GET-1209).
        void queryClient.invalidateQueries({ queryKey: ["workspace-members"] });
      } else {
        const e = await res.json().catch(() => ({}));
        toast.error(e.error || t("settings.profile.pictureFailed"));
      }
    } finally { setDraftAvatar(undefined); setAvatarSaving(false); }
  };
  const pickCharacter = (c: Character) => void saveAvatar(formatCharacter(c));

  // The app's language (GET-1216): applied at once, saved to the profile so it follows the person.
  // If the save fails, the app goes back to what the profile says.
  const language = getAppLanguage();
  const [languageSaving, setLanguageSaving] = useState(false);
  const saveLanguage = async (next: AppLanguage) => {
    if (next === language) return;
    const before = resolveLanguage(userData?.user?.language);
    applyLanguage(next);
    if (!token || PREVIEW) return;
    setLanguageSaving(true);
    try {
      const res = await fetch(`${apiUrl}/api/users/me`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ language: next }),
      });
      if (res.ok) { toast.success(t("preferences.languageSaved")); refreshUserData(); return; }
      const e = await res.json().catch(() => ({}));
      applyLanguage(before);
      toast.error(e.error === "language_not_available" ? t("preferences.languageNotAvailable") : t("common.couldNotSave"));
    } catch {
      applyLanguage(before);
      toast.error(t("common.couldNotSave"));
    } finally { setLanguageSaving(false); }
  };

  const saveName = async () => {
    if (!token) return;
    setNameSaving(true);
    try {
      const res = await fetch(`${apiUrl}/api/users/me`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: name.trim() }),
      });
      if (res.ok) { toast.success(t("settings.profile.nameUpdated")); refreshUserData(); }
      else { const e = await res.json().catch(() => ({})); toast.error(e.error || t("settings.profile.nameFailed")); }
    } finally { setNameSaving(false); }
  };

  // The member's own role, as the founder set it on the Members page. Read-only here: it
  // decides how the agent works for them (an SDR and an AE get different briefs), so seeing
  // it on their Account page is how they find out what the agent thinks they do.
  const [myRoles, setMyRoles] = useState<string[]>([]);
  useEffect(() => {
    if (!token || !workspaceId) return;
    fetch(`${apiUrl}/api/me/agent-profile?workspaceId=${workspaceId}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (d) setMyRoles(Array.isArray(d.member_roles) ? d.member_roles : []); })
      .catch(() => {});
  }, [token, workspaceId]);

  // Load this member's agent profile once the Your-agent section is open.
  useEffect(() => {
    if (section !== "agent" || !token || !workspaceId || agentLoaded) return;
    fetch(`${apiUrl}/api/me/agent-profile?workspaceId=${workspaceId}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (!d) return;
        setJobRole(d.job_role ?? "");
        // agent_instructions / agent_name / agent_rules are no longer read — the Behaviour
        // surface is gone and personalisation is learned. agent_prefs stays for memory consent.
        setAgentPrefs(d.agent_prefs ?? {});
      })
      .catch(() => { /* falls back to empty — the agent just stays generic */ })
      .finally(() => setAgentLoaded(true));
  }, [section, token, workspaceId, agentLoaded]);

  const saveAgentProfile = async () => {
    if (!token || !workspaceId) return;
    setAgentSaving(true);
    try {
      const res = await fetch(`${apiUrl}/api/me/agent-profile`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          workspaceId,
          job_role: jobRole || null,
          agent_prefs: agentPrefs,
        }),
      });
      if (res.ok) toast.success(t("settings.agent.updated"));
      else { const e = await res.json().catch(() => ({})); toast.error(e.error || t("settings.agent.failed")); }
    } catch { toast.error(t("settings.agent.failed")); }
    finally { setAgentSaving(false); }
  };

  // Load notification prefs once the Notifications section is open. A member who
  // never set them reads as the all-on defaults.
  useEffect(() => {
    if (section !== "notifications" || !token || !workspaceId || notifLoaded) return;
    fetch(`${apiUrl}/api/me/notification-prefs?workspaceId=${workspaceId}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (d?.notification_prefs) setNotif(d.notification_prefs);
      })
      .catch(() => { /* keep the defaults */ })
      .finally(() => setNotifLoaded(true));
  }, [section, token, workspaceId, notifLoaded]);

  const saveNotifPrefs = async (next: NotifPrefs) => {
    setNotif(next); // optimistic
    if (!token || !workspaceId) return;
    setNotifSaving(true);
    try {
      const res = await fetch(`${apiUrl}/api/me/notification-prefs`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ workspaceId, notification_prefs: next }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); toast.error(e.error || t("common.couldNotSave")); }
    } catch { toast.error(t("common.couldNotSave")); }
    finally { setNotifSaving(false); }
  };
  const setDigest = (v: boolean) => saveNotifPrefs({ ...notif, daily_digest: v });

  // GET-1235: never fail quietly. A missing session or team, a refusal and a network error each
  // say so, in the reader's language.
  const saveWsName = async () => {
    if (!token || !teamId) { toast.error(t("settings.general.notReady")); return; }
    const next = workspaceName.trim();
    setWsNameSaving(true);
    try {
      const res = await fetch(`${apiUrl}/api/teams/${teamId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: next }),
      });
      if (res.ok) {
        toast.success(t("settings.general.wsNameUpdated"));
        // /me reads the team fresh, so the rail, the switcher and the tab follow on this reload.
        refreshUserData();
      } else {
        const e = await res.json().catch(() => ({}));
        toast.error(e.error === "not_workspace_admin" ? t("settings.general.wsNameNotAllowed") : t("settings.general.wsNameFailed"));
      }
    } catch {
      toast.error(t("settings.general.wsNameFailed"));
    } finally { setWsNameSaving(false); }
  };

  const handleInvite = async () => {
    if (!inviteEmail.trim() || !teamId || !token) return;
    setInviting(true);
    try {
      const res = await fetch(`${apiUrl}/api/teams/${teamId}/invitations`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (data.emailSent) {
          toast.success(t("settings.members.inviteEmailSent", { email: inviteEmail }));
        } else if (data.inviteLink) {
          // Email isn't configured (or the provider rejected it) — hand the
          // owner the link so the invite still works.
          await navigator.clipboard?.writeText(data.inviteLink).catch(() => {});
          toast.success(t("settings.members.inviteLinkFallback", { email: inviteEmail }), { duration: 9000 });
        } else {
          toast.success(t("settings.members.inviteCreatedFor", { email: inviteEmail }));
        }
        setInviteEmail(""); setShowInvite(false); await loadTeam();
      } else {
        // seat_limit_reached (402, Starter) and other errors carry a human message.
        toast.error(data.message || data.error || t("settings.members.inviteFailed"));
      }
    } finally { setInviting(false); }
  };

  // Mint a reusable join token and surface the `npx @useroothq/cli join …` command a
  // teammate runs to self-provision a member-scoped workspace inside their own agent.
  const generateJoinCommand = async () => {
    if (!teamId || !token) return;
    setJoinGenerating(true);
    try {
      const res = await fetch(`${apiUrl}/api/teams/${teamId}/join-tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          role: inviteRole,                              // member | admin
          job_role: inviteGtmRole || undefined,          // pre-assign the GTM role
          invitee_name: inviteName.trim() || undefined,
          invitee_email: inviteEmail.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.command) {
        setJoinCmd(data.command);
        setJoinCopied(false);
        await navigator.clipboard?.writeText(data.command).catch(() => {});
        setJoinCopied(true);
        toast.success(inviteName ? t("settings.members.joinReadyFor", { name: inviteName }) : t("settings.members.joinReady"));
      } else {
        toast.error(data.message || data.error || t("settings.members.joinFailed"));
      }
    } finally { setJoinGenerating(false); }
  };

  const cancelInvitation = async (id: string) => {
    if (!teamId || !token || !confirm(t("settings.members.confirmCancelInvite"))) return;
    await fetch(`${apiUrl}/api/teams/${teamId}/invitations/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
    await loadTeam();
  };

  const removeMember = async (userId: string) => {
    if (!teamId || !token || !confirm(t("settings.members.confirmRemove"))) return;
    await fetch(`${apiUrl}/api/teams/${teamId}/members/${userId}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
    await loadTeam();
  };

  // Two role labels only, Admin and Member. The founder + any owner/admin read as
  // "Admin"; everyone else is "Member".
  const roleLabel = (role?: string) =>
    ["founder", "owner", "admin"].includes(String(role ?? "").toLowerCase()) ? t("settings.members.admin") : t("settings.members.member");
  // The value the role <select> shows — collapses every role onto the two we expose.
  const roleValue = (role?: string) =>
    ["founder", "owner", "admin"].includes(String(role ?? "").toLowerCase()) ? "admin" : "member";

  const changeMemberRole = async (userId: string, role: string) => {
    if (!teamId || !token) return;
    try {
      const res = await fetch(`${apiUrl}/api/teams/${teamId}/members/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ role }),
      });
      if (!res.ok) throw new Error();
      toast.success(role === "admin" ? t("settings.members.promoted") : t("settings.members.demoted"));
      await loadTeam();
    } catch { toast.error(t("settings.members.roleFailed")); }
  };

  // General: one Save for the company row (workspace record) and the workspace name (team).
  const companyDomain = companyUrl.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split("/")[0];
  const companyDirty =
    companyName.trim() !== String(userData?.workspace?.name ?? "").trim() ||
    companyUrl.trim() !== String(userData?.workspace?.website ?? "").trim() ||
    companyTimezone.trim() !== String(userData?.workspace?.timezone ?? "").trim();
  const wsNameDirty = !!workspaceName.trim() && workspaceName.trim() !== String(activeTeam(userData)?.name ?? "").trim();
  const generalDirty = companyDirty || wsNameDirty;
  const saveGeneral = async () => {
    if (companyDirty) await saveCompany();
    if (wsNameDirty) await saveWsName();
  };

  const onRailSelect = (it: SettingsNavItem) => (it.href ? navigate(it.href) : goto(it.id as SettingsTab));
  // On its way to the section's own page (the effect above): draw nothing rather than flash the
  // panel it no longer has.
  if (!embedded && !forceSection && pageHref) return null;

  // The breadcrumb: the group, the page, then a person or a skill opened from it.
  const pageCrumbs = [
    { label: railItem?.group ? t(`settings.groups.${railItem.group}` as TKey) : t("settings.page.settings") },
    section === "members" && person
      ? [{ label: railItem?.label ?? t("settings.page.members"), href: `${basePath}?section=members` }, { label: personName || t("settings.page.person") }]
      : section === "team-skills" && searchParams.get("skill")
        ? [{ label: railItem?.label ?? t("settings.page.skills"), href: `${basePath}?section=team-skills` }, { label: skillTitle || t("settings.page.skill") }]
        : [{ label: railItem?.label ?? t("settings.page.settings") }],
  ].flat();

  return (
    <div className={embedded ? "flex h-full w-full bg-background text-foreground" : "relative flex h-screen w-full overflow-clip bg-rail text-foreground"}>
      {/* ─── LEFT — the app sidebar on its Settings tab (GET-1154). ─── */}
      {!embedded && (
        <AppSidebar
          settings={({ collapsed, withTip }) => (
            <SettingsNavList items={inScope} active={railId} onSelect={onRailSelect} collapsed={collapsed} withTip={withTip} />
          )}
        />
      )}

      {/* ─── RIGHT — the active section, in the same white panel as every app page ─── */}
      <main className={embedded ? "min-w-0 flex-1 overflow-y-auto" : "flex min-w-0 flex-1 flex-col overflow-hidden"}>
       <div className={embedded ? "" : "flex min-h-0 flex-1 flex-col overflow-hidden border-l border-hairline bg-background"}>
        {!embedded && <PageTopBar crumbs={pageCrumbs} />}
        {!embedded && tabs.length > 0 && <SettingsTabs tabs={tabs} active={resolved} onSelect={onRailSelect} />}
        <div className={embedded ? "" : "min-h-0 flex-1 overflow-y-auto"}>
          {blocked && (
            <SectionShell>
              {/* Not built yet, or not yours to see: the kit's empty card, so it reads as part of Settings. */}
              <SettingsGroup title={resolvedItem?.label}>
                <SettingsEmpty icon={blocked === "soon" ? <Sparkles /> : <Lock />}
                  title={blocked === "soon" ? t("settings.page.comingSoon") : t("settings.page.adminsOnly")} />
              </SettingsGroup>
            </SectionShell>
          )}

          {/* ── Profile (GET-1158, after Twenty's): who you are, then your data. Security is its second tab. ── */}
          {section === "profile" && (
            <SectionShell title={t("settings.profile.title")}>
              <SettingsField title={t("settings.profile.avatar")}>
                <div className="flex items-center gap-4">
                  <div className="flex h-[72px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border/70 bg-muted/60">
                    {shownAvatar.kind === "photo"
                      ? <img src={shownAvatar.src} alt="" className="h-full w-full object-cover" />
                      : <CharacterFace character={shownCharacter!} seed={avatarSeed} size={60} />}
                  </div>
                  <div className="flex flex-col gap-2">
                    {shownCharacter && <span className="text-[14px] font-medium text-foreground">{characterLabel(shownCharacter)}</span>}
                    {/* A photo from before (GET-1209): you can go back to a character. */}
                    {shownAvatar.kind === "photo" && (
                      <Button variant="ghost" size="sm" className="self-start" onClick={() => saveAvatar(null)} disabled={avatarSaving}>
                        <Trash2 />{t("settings.profile.removePhoto")}
                      </Button>
                    )}
                  </div>
                </div>
                {/* Your character (GET-1206): a face in your color, each with its name (GET-1209). Picking one replaces a photo. */}
                <div className="mt-4 flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("settings.profile.face")}>
                    {FACES.map((face) => {
                      const color = shownCharacter?.color ?? COLOR_NAMES[0];
                      const on = shownCharacter?.face === face;
                      return (
                        <button key={face} type="button" title={faceName(face)} aria-label={faceName(face)} aria-pressed={on} disabled={avatarSaving && !on}
                          onClick={() => pickCharacter({ face, color })}
                          className={cn("rounded-full p-[3px] transition-shadow duration-fast hover:bg-hover", on ? "shadow-[0_0_0_2px_hsl(var(--foreground)/0.75)]" : "")}>
                          <CharacterFace character={{ face, color }} size={30} />
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t("settings.profile.color")}>
                    {COLOR_NAMES.map((color) => {
                      const face = shownCharacter?.face ?? FACES[0];
                      const on = shownCharacter?.color === color;
                      return (
                        <button key={color} type="button" title={colorLabel(color)} aria-label={colorLabel(color)} aria-pressed={on} disabled={avatarSaving && !on}
                          onClick={() => pickCharacter({ face, color })}
                          style={{ background: COLORS[color] }}
                          className={cn("h-5 w-5 rounded-full transition-shadow duration-fast", on ? "shadow-[0_0_0_2px_hsl(var(--background)),0_0_0_4px_hsl(var(--foreground)/0.75)]" : "hover:opacity-80")} />
                      );
                    })}
                    <Button variant="ghost" size="sm" className="ml-1" disabled={avatarSaving}
                      onClick={() => pickCharacter(shuffleCharacter(shownCharacter))}>
                      <Shuffle />{t("settings.profile.shuffle")}
                    </Button>
                  </div>
                </div>
              </SettingsField>

              <SettingsField title={t("settings.profile.name")}>
                <div className="flex max-w-[520px] gap-2">
                  <input
                    id="settings-display-name"
                    aria-label={t("settings.profile.name")}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && name.trim()) saveName(); }}
                    className={wideFieldCls}
                  />
                  {name.trim() !== (userData?.user?.name ?? "").trim() && (
                    <Button className="h-9" onClick={saveName} disabled={nameSaving || !name.trim()}>{nameSaving ? t("common.saving") : t("common.save")}</Button>
                  )}
                </div>
              </SettingsField>

              <SettingsField title={t("settings.profile.email")}>
                <input aria-label={t("settings.profile.email")} value={myEmail} disabled className={cn(wideFieldCls, "max-w-[520px]")} />
              </SettingsField>

              {/* Read-only: the founder sets roles on Members. They decide how the agent briefs
                  this person, so this is where they find out what it thinks they do. */}
              <SettingsField title={t("settings.profile.role")} hint={isWorkspaceAdmin ? t("settings.profile.roleSetOnMembers") : t("settings.profile.roleSetByAdmin")}>
                {myRoles.length ? (
                  <span className="flex flex-wrap gap-1.5">
                    {myRoles.map(r => (
                      <span key={r} className="inline-flex h-6 items-center rounded-md bg-muted px-2 text-[12px] text-ink-2">
                        {JOB_ROLE_OPTIONS.some(o => o.value === r) ? roleName(t, r) : r.replace(/_/g, " ")}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="text-[13px] text-muted-foreground/60">{t("settings.profile.notSet")}</span>
                )}
              </SettingsField>

              {/* Privacy and data: two actions about this account, at its foot. */}
              <SettingsGroup title={t("settings.profile.yourData")} description={t("settings.profile.yourDataHint")} className="mt-12">
                <SettingsRow label={t("settings.profile.exportData")} hint={t("settings.profile.exportDataHint")}>
                  <Button variant="outline" onClick={exportMyData}>{t("settings.profile.export")}</Button>
                </SettingsRow>
                <SettingsRow label={t("settings.profile.deleteAccount")} hint={t("settings.profile.deleteAccountHint")}>
                  <Button variant="ghost" className="text-risk hover:text-risk" onClick={() => setDeleteOpen(true)}>{t("settings.profile.deleteAccount")}</Button>
                </SettingsRow>
              </SettingsGroup>

              <AlertDialog open={deleteOpen} onOpenChange={(o) => { setDeleteOpen(o); if (!o) setDeleteText(""); }}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t("settings.profile.deleteTitle")}</AlertDialogTitle>
                    <AlertDialogDescription>
                      <Trans i18nKey="settings.profile.deleteBody" values={{ email: myEmail }}
                        components={{ b: <span className="font-semibold text-foreground" /> }} />
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <input
                    value={deleteText}
                    onChange={(e) => setDeleteText(e.target.value)}
                    placeholder={myEmail}
                    aria-label={t("settings.profile.deleteConfirmLabel")}
                    className={fieldCls + " sm:w-full"}
                  />
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                    <AlertDialogAction
                      disabled={deleting || deleteText.trim().toLowerCase() !== myEmail.toLowerCase()}
                      onClick={(e) => { e.preventDefault(); deleteAccount(); }}
                      className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    >
                      {deleting ? t("common.deleting") : t("settings.profile.deletePermanently")}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </SectionShell>
          )}

          {/* ── Preferences (GET-1158): how the app looks to you. ── */}
          {section === "preferences" && (
            <SectionShell title={t("settings.nav.preferences")}>
              <SettingsField title={t("preferences.appearance")} hint={mode === "system" ? t("preferences.followingSystem", { theme: t(`preferences.themeLower.${theme}`) }) : undefined}>
                <div role="radiogroup" aria-label={t("preferences.theme")} className="grid max-w-[560px] grid-cols-3 gap-3">
                  {([
                    { value: "light", label: t("preferences.light") },
                    { value: "system", label: t("preferences.system") },
                    { value: "dark", label: t("preferences.dark") },
                  ] as const).map((o) => (
                    <button
                      key={o.value}
                      type="button"
                      role="radio"
                      aria-checked={mode === o.value}
                      onClick={() => setMode(o.value)}
                      className="group flex flex-col gap-2 text-left"
                    >
                      <ThemeSwatch kind={o.value} on={mode === o.value} />
                      <span className={cn("text-[13px]", mode === o.value ? "font-medium text-foreground" : "text-muted-foreground group-hover:text-foreground")}>{o.label}</span>
                    </button>
                  ))}
                </div>
              </SettingsField>

              {/* Per person, saved to their profile (GET-1216). Each language is named in its own words. */}
              <SettingsField title={t("preferences.language")}>
                <SettingsSelect
                  label={t("preferences.language")}
                  value={language}
                  onChange={saveLanguage}
                  disabled={languageSaving}
                  options={APP_LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_NAMES[l] }))}
                />
              </SettingsField>
            </SectionShell>
          )}

          {/* ── Security: Profile's second tab (GET-1158). ── */}
          {/* ── Notifications (GET-636, board SettingsNotifications). The digest, account signals
              and the API-plan alerts are emailed; the rest apply as each channel ships. ── */}
          {section === "notifications" && (
            <SectionShell title={t("settings.notifications.title")} description={t("settings.notifications.description")}>
              {/* Every email goes to the address the member signed up with. */}
              <SettingsGroup title={t("settings.notifications.email")} description={t("settings.notifications.emailHint")} action={userData?.user?.email && (
                <span className="truncate text-[12px] text-muted-foreground/70">{t("settings.notifications.sentTo", { email: userData.user.email })}</span>
              )}>
                <SettingsRow label={t("settings.notifications.dailyDigest")} hint={t("settings.notifications.dailyDigestHint")}>
                  <Switch aria-label={t("settings.notifications.dailyDigest")} className={smallSwitchCls} checked={notif.daily_digest} onCheckedChange={setDigest} disabled={!notifLoaded} />
                </SettingsRow>
              </SettingsGroup>
              <SettingsGroup title={t("settings.notifications.notifyMe")} description={t("settings.notifications.notifyMeHint")}>
                {notifRowsFor().map((r) => {
                  const on = isNotifOn(notif, r.key);
                  const rowLabel = t(`settings.notifications.rows.${r.key}.label` as TKey, { defaultValue: r.label });
                  const rowDesc = t(`settings.notifications.rows.${r.key}.desc` as TKey, { defaultValue: r.desc });
                  return (
                    <SettingsRow key={r.key} label={rowLabel} hint={rowDesc}>
                      <Switch
                        aria-label={rowLabel}
                        className={smallSwitchCls}
                        checked={on}
                        disabled={!notifLoaded}
                        onCheckedChange={(v) => saveNotifPrefs(setNotifOn(notif, r.key, v))}
                      />
                    </SettingsRow>
                  );
                })}
              </SettingsGroup>
              {notifSaving && <p className="mt-3 text-[11.5px] text-muted-foreground/60">{t("common.saving")}</p>}
            </SectionShell>
          )}

          {/* ── Security (GET-636, board SettingsSecurity). The auth provider's own account UI
              (GET-577): Clerk's sign-in method + sessions on Cloud, change-password + sign-out on
              self-host Supabase Auth. In the preview there is no provider, so it says so. ── */}
          {section === "about-you" && (
            <SelfPage which="person" />
          )}
          {section === "my-permissions" && (
            <SectionShell title={t("settings.nav.my-permissions" as TKey, { defaultValue: "Permissions" })}>
              <MyMailSettings />
            </SectionShell>
          )}
          {section === "competitors" && <CompetitorPages />}
          {section === "company" && (
            <SelfPage which="company" />
          )}
          {section === "security" && (
            <SectionShell title={t("settings.security.title")} description={t("settings.security.description")}>
              {PREVIEW ? <SecurityPreview /> : (
                <Suspense fallback={null}>
                  <AccountSecurity theme={theme} />
                </Suspense>
              )}
            </SectionShell>
          )}

          {/* ── General (GET-637, board SettingsGeneral): what the company is, and where it sells. ── */}
          {section === "general" && (
            <SectionShell title={t("settings.general.title")} description={t("settings.general.description")}>
              <SettingsGroup title={t("settings.general.company")} description={t("settings.general.companyHint")}>
                <SettingsRow
                  label={t("settings.general.logo")}
                  hint={companyDomain ? t("settings.general.logoFromSite") : t("settings.general.logoAddSite")}
                >
                  <span className="flex h-8 w-8 items-center justify-center overflow-hidden rounded-lg bg-card text-[13px] font-medium text-muted-foreground/80 shadow-[inset_0_0_0_1px_hsl(var(--border)/0.6)]">
                    {faviconUrl(companyDomain)
                      ? <img src={faviconUrl(companyDomain)!} alt="" className="h-5 w-5 object-contain" />
                      : (companyName || workspaceName || "?").trim().charAt(0).toUpperCase()}
                  </span>
                </SettingsRow>
                <SettingsRow label={t("settings.general.companyName")} htmlFor="g-name">
                  <input id="g-name" value={companyName} onChange={(e) => setCompanyName(e.target.value)} placeholder="Acme, Inc." className={fieldCls} />
                </SettingsRow>
                <SettingsRow label={t("settings.general.companyWebsite")} htmlFor="g-web">
                  <input id="g-web" value={companyUrl} onChange={(e) => setCompanyUrl(e.target.value)} placeholder="https://acme.com" inputMode="url" className={fieldCls} />
                  {!companyUrl.trim() && domainOffer && (
                    <button type="button" onClick={() => void adoptDomainOffer()} className="mt-1.5 text-[12px] text-muted-foreground underline decoration-border underline-offset-2 hover:text-foreground">
                      {t("settings.general.useDomain", { domain: domainOffer })}
                    </button>
                  )}
                </SettingsRow>
                <SettingsRow label={t("settings.general.workspaceName")} htmlFor="g-ws">
                  <input
                    id="g-ws"
                    value={workspaceName}
                    onChange={(e) => setWorkspaceName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter" && generalDirty) saveGeneral(); }}
                    className={fieldCls}
                  />
                </SettingsRow>
                {/* Deadlines like "by Friday" in meetings and emails resolve against this calendar. */}
                <SettingsRow label={t("settings.general.timezone")} htmlFor="g-tz">
                  <Select value={companyTimezone || NONE} onValueChange={(v) => setCompanyTimezone(v === NONE ? "" : v)}>
                    <SelectTrigger id="g-tz" className={cn(selectCls, "w-full sm:w-[260px]")}><SelectValue /></SelectTrigger>
                    <SelectContent className="max-h-80">
                      <SelectItem value={NONE}>{t("settings.general.serverDefault")}</SelectItem>
                      {/* Intl.supportedValuesOf is in every modern browser but not in this tsconfig's lib target, hence the cast */}
                      {(typeof (Intl as any).supportedValuesOf === "function" ? ((Intl as any).supportedValuesOf("timeZone") as string[]) : []).map((tz) => (
                        <SelectItem key={tz} value={tz}>{tz}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </SettingsRow>
                {generalDirty && (
                  <div className="flex justify-end gap-2 px-2 pb-0.5 pt-2">
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setCompanyName(userData?.workspace?.name ?? "");
                        setCompanyUrl(userData?.workspace?.website ?? "");
                        setCompanyTimezone(userData?.workspace?.timezone ?? "");
                        setWorkspaceName(activeTeam(userData)?.name ?? "");
                      }}
                    >
                      {t("settings.general.discard")}
                    </Button>
                    <Button onClick={saveGeneral} disabled={companySaving || wsNameSaving}>
                      {companySaving || wsNameSaving ? t("common.saving") : t("common.save")}
                    </Button>
                  </div>
                )}
              </SettingsGroup>

              {cloud.settings?.generalGroups?.map((Group, i) => <Group key={i} />)}
            </SectionShell>
          )}

          {/* ── Permissions (GET-1254): General's second tab. Account access and message content. ── */}
          {section === "permissions" && (
            <SectionShell title={t("settings.nav.permissions")}>
              <PermissionsSettings />
            </SectionShell>
          )}

          {/* ── Branding (GET-1231): General's second tab. The workspace's look, owners and admins only. ── */}
          {section === "branding" && BRANDING_ENABLED && (
            <SectionShell title={t("settings.nav.branding")}>
              <BrandingSettings />
            </SectionShell>
          )}

          {/* ── AI (GET-1447, was AI subscription GET-1294): who runs the AI, and your own Claude or Codex ── */}
          {section === "inference" && (
            <SectionShell title={t("settings.nav.inference")}>
              <AiSettings />
            </SectionShell>
          )}

          {/* ── Inference → Logs (GET-1752): every model run, newest first ── */}
          {section === "inference-logs" && (
            <SectionShell title={t("settings.nav.inference-logs")} wide>
              <InferenceLogs />
            </SectionShell>
          )}

          {/* ── Instance setup (self-host only, GET-837) ── */}
          {section === "instance" && (
            <SectionShell title={t("settings.instance.title")} description={t("settings.instance.description")}>
              <InstanceSetup />
            </SectionShell>
          )}

          {/* ── Members (GET-637, board SettingsMembers) ── */}
          {section === "members" && person && <TeamMember workspaceId={workspaceId} userId={person} name={personName} email={personRow?.email ?? personRow?.users?.email ?? personRow?.user?.email ?? ""}
            avatar={personRow?.profile_picture_url ?? personRow?.users?.profile_picture_url ?? personRow?.user?.profile_picture_url} role={personRow ? roleLabel(personRow.role) : ""} />}
          {section === "members" && !person && (
            <SectionShell title={t("settings.members.title")} description={t("settings.members.description")} wide>
              {/* Invite a teammate: set their name, access and GTM role now and hand them ONE
                  command. When they run `root join` they are already scoped to their role. */}
              {isWorkspaceAdmin && (
                <SettingsGroup title={t("settings.members.inviteTitle")} description={t("settings.members.inviteHint")}>
                  <div className="flex flex-wrap items-center gap-2 px-5 py-4">
                    <label htmlFor="m-name" className="sr-only">{t("settings.members.name")}</label>
                    <input id="m-name" value={inviteName} onChange={(e) => setInviteName(e.target.value)} placeholder={t("settings.members.name")} className={inviteFieldCls + " flex-[1_1_100px]"} />
                    <label htmlFor="m-email" className="sr-only">{t("settings.members.email")}</label>
                    <input id="m-email" type="email" value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="email@example.com" className={inviteFieldCls + " flex-[1_1_150px]"} />
                    <label htmlFor="m-access" className="sr-only">{t("settings.members.workspaceAccess")}</label>
                    <Select value={inviteRole} onValueChange={setInviteRole}>
                      <SelectTrigger id="m-access" title={t("settings.members.workspaceAccess")} className={cn(selectCls, "w-[104px] flex-none")}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="member">{t("settings.members.member")}</SelectItem>
                        <SelectItem value="admin">{t("settings.members.admin")}</SelectItem>
                      </SelectContent>
                    </Select>
                    <label htmlFor="m-role" className="sr-only">{t("settings.members.gtmRole")}</label>
                    {/* Unset shows the placeholder; "Not set" clears a pick. */}
                    <Select value={inviteGtmRole} onValueChange={(v) => setInviteGtmRole(v === NONE ? "" : v)}>
                      <SelectTrigger id="m-role" title={t("settings.members.gtmRole")} className={cn(selectCls, "w-[136px] flex-none")}><SelectValue placeholder={t("settings.members.gtmRole")} /></SelectTrigger>
                      <SelectContent>
                        {JOB_ROLE_OPTIONS.map((o) => <SelectItem key={o.value || NONE} value={o.value || NONE}>{roleName(t, o.value)}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <Button onClick={generateJoinCommand} disabled={joinGenerating}>{joinGenerating ? t("settings.members.creating") : t("settings.members.createInvite")}</Button>
                  </div>
                  {joinCmd && (
                    <div className="px-5 pb-4">
                      <button
                        type="button"
                        onClick={async () => { await navigator.clipboard?.writeText(joinCmd).catch(() => {}); setJoinCopied(true); toast.success(t("settings.members.copied")); }}
                        className="flex w-full items-center justify-between gap-2 rounded-lg bg-muted px-2.5 py-2 text-left font-mono text-[11.5px] text-foreground transition-colors duration-fast hover:bg-hover"
                        title={t("settings.members.copy")}
                      >
                        <span className="truncate">{joinCmd}</span>
                        {joinCopied ? <Check className="h-3.5 w-3.5 flex-shrink-0 text-positive" /> : <Copy className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />}
                      </button>
                    </div>
                  )}
                </SettingsGroup>
              )}

              <SettingsGroup title={t("settings.members.people")} description={t("settings.members.peopleHint")} bodyClassName="overflow-x-auto">
                {teamLoading && members.length === 0 ? (
                  <div className="px-5 py-4 text-[13px] text-muted-foreground/70">{t("common.loading")}</div>
                ) : (
                  <table className={cn(settingsTableCls, "min-w-[820px]")}>
                    <thead>
                      <tr>
                        <th className={settingsThCls}>{t("settings.members.name")}</th>
                        <th className={settingsThCls}>{t("settings.members.access")}</th>
                        <th className={settingsThCls}>{t("settings.members.gtmRole")}</th>
                        {isWorkspaceAdmin && <th className={settingsThCls}>{t("settings.members.agents")}</th>}
                        {isWorkspaceAdmin && <th className={cn(settingsThCls, "text-right")}>{t("settings.members.skills")}</th>}
                        {isWorkspaceAdmin && <th className={settingsThCls}>{t("settings.members.lastActive")}</th>}
                        {isWorkspaceAdmin && <th className={cn(settingsThCls, "text-right")}>{t("settings.members.calls7d")}</th>}
                        <th className={cn(settingsThCls, "w-12")}><span className="sr-only">{t("settings.members.actions")}</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {members.map((m) => {
                        const uid = m.user_id ?? m.id;
                        const isSelf = uid === userData?.user?.id;
                        const isFounder = String(m.role ?? "").toLowerCase() === "founder";
                        const mName = m.name ?? m.users?.name ?? m.user?.name ?? "—";
                        const mEmail = m.email ?? m.users?.email ?? m.user?.email ?? "";
                        const avatar = m.profile_picture_url ?? m.users?.profile_picture_url ?? m.user?.profile_picture_url ?? null;
                        // Only an admin, and only on someone who isn't the founder or themselves.
                        const canEditRole = isWorkspaceAdmin && !isFounder && !isSelf;
                        return (
                          <tr key={m.id ?? m.user_id} className={settingsTrCls}>
                            <td className={settingsTdCls}>
                              {/* The palette's row: avatar, the name, its email beside it in the quiet tone. */}
                              <span className="flex min-w-0 items-center gap-2.5">
                                <UserAvatar id={uid ? String(uid) : null} email={mEmail} name={mName === "—" ? mEmail : mName} src={avatar} size={24} />
                                <span className="flex min-w-0 items-baseline gap-2">
                                  {isWorkspaceAdmin
                                    ? <Link to={`${basePath}?section=members&person=${uid}`} className="truncate font-medium text-foreground hover:underline">{mName}{isSelf && <span className="ml-1 text-muted-foreground/60">{t("settings.members.you")}</span>}</Link>
                                    : <span className="truncate font-medium text-foreground">{mName}{isSelf && <span className="ml-1 text-muted-foreground/60">{t("settings.members.you")}</span>}</span>}
                                  <span className="hidden truncate text-[11.5px] text-muted-foreground/70 min-[1700px]:inline">{mEmail}</span>
                                </span>
                              </span>
                            </td>
                            <td className={settingsTdCls}>
                              {canEditRole ? (
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <button type="button" aria-label={t("settings.members.accessFor", { name: mName })} className={ghostSelectCls}>
                                      {roleLabel(m.role)}<ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="start" className="w-36">
                                    <DropdownMenuRadioGroup value={roleValue(m.role)} onValueChange={(v) => changeMemberRole(uid, v)}>
                                      <DropdownMenuRadioItem value="admin">{t("settings.members.admin")}</DropdownMenuRadioItem>
                                      <DropdownMenuRadioItem value="member">{t("settings.members.member")}</DropdownMenuRadioItem>
                                    </DropdownMenuRadioGroup>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              ) : (
                                <span className="inline-flex h-[26px] items-center px-2 text-[12.5px] text-ink-2">
                                  {isFounder ? t("settings.members.founder") : roleLabel(m.role)}
                                </span>
                              )}
                            </td>
                            <td className={settingsTdCls}>
                              {/* GTM role(s): they drive this person's Reporting tabs and Coaching. */}
                              <MemberRoleEditor roles={memberRoles[uid] ?? []} onChange={(r) => saveMemberRoles(uid, r)} disabled={!isWorkspaceAdmin} />
                            </td>
                            {isWorkspaceAdmin && <td className={cn(settingsTdCls, "whitespace-nowrap")}>{teamActivity[uid]?.agents.length ? [...teamActivity[uid].agents.slice(0, 2).map((a) => a.name), ...(teamActivity[uid].agents.length > 2 ? [`+${teamActivity[uid].agents.length - 2}`] : [])].join(", ") : <span className="text-muted-foreground/70">{t("settings.members.notConnected")}</span>}</td>}
                            {isWorkspaceAdmin && <td className={cn(settingsTdCls, "text-right tabular-nums")}>{teamSkills[uid] ?? 0}</td>}
                            {isWorkspaceAdmin && <td className={cn(settingsTdCls, "whitespace-nowrap")}>{teamActivity[uid]?.last_active_at ? when(teamActivity[uid].last_active_at) : <span className="text-muted-foreground/70">{t("settings.members.never")}</span>}</td>}
                            {isWorkspaceAdmin && <td className={cn(settingsTdCls, "text-right tabular-nums")}>{teamActivity[uid]?.calls_7d ?? 0}</td>}
                            <td className={cn(settingsTdCls, "text-right")}>
                              {isWorkspaceAdmin && !isSelf && !isFounder && (
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <button type="button" aria-label={t("settings.members.moreFor", { name: mName })} className="inline-flex h-7 w-7 items-center justify-center rounded-[7px] text-muted-foreground transition-colors duration-fast hover:bg-hover hover:text-foreground">
                                      <MoreHorizontal className="h-4 w-4" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end">
                                    <DropdownMenuItem className="text-risk focus:text-risk" onSelect={() => removeMember(uid)}>
                                      <Trash2 className="mr-2 h-3.5 w-3.5" />{t("settings.members.removeFromWorkspace")}
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {/* Pending invitations sit in the same list, greyed, until they are accepted. */}
                      {invitations.map((inv) => (
                        <tr key={inv.id} className={cn(settingsTrCls, "text-muted-foreground/70")}>
                          <td className={settingsTdCls}>
                            <span className="flex min-w-0 items-center gap-2.5">
                              <PersonAvatar person={{ id: String(inv.id), name: String(inv.email ?? "?") }} size={24} />
                              <span className="flex min-w-0 items-baseline gap-2">
                                <span className="truncate text-foreground/80">{inv.email}</span>
                                <span className="truncate text-[11.5px]">{inv.created_at ? t("settings.members.invitedWhen", { when: when(inv.created_at) }) : t("settings.members.invited")}</span>
                              </span>
                            </span>
                          </td>
                          <td className={settingsTdCls}>{roleLabel(inv.role)}</td>
                          <td className={settingsTdCls}>—</td>
                          {isWorkspaceAdmin && <td className={settingsTdCls} colSpan={4} />}
                          <td className={cn(settingsTdCls, "text-right")}>
                            <span className="inline-flex items-center gap-1">
                              {inv.token && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => {
                                    navigator.clipboard?.writeText(`${window.location.origin}/accept-invitation?token=${inv.token}`);
                                    toast.success(t("settings.members.inviteLinkCopied"));
                                  }}
                                >
                                  {t("settings.members.copyLink")}
                                </Button>
                              )}
                              <Button variant="ghost" size="sm" onClick={() => cancelInvitation(inv.id)}>{t("settings.members.revoke")}</Button>
                            </span>
                          </td>
                        </tr>
                      ))}
                      {members.length === 0 && invitations.length === 0 && (
                        <tr><td colSpan={8} className="px-2 py-2 text-[13px] text-muted-foreground/70">{t("settings.members.noMembers")}</td></tr>
                      )}
                    </tbody>
                  </table>
                )}
              </SettingsGroup>
            </SectionShell>
          )}

          {/* ── Embedded full pages ── Integrations + Webhooks keep their own header
              (title + actions), so they render straight into the pane. API keys and
              Billing drop their header when embedded, so they get a title tile here to
              match every other section. */}
          {section === "governance" && (
            <SectionShell title="Governance" wide>
              {/* ── The estate at a glance — everything Root holds for this workspace.
                  Same strip as the Overview / connect page: tiny label on top, one big
                  number, one quiet sub-line; divided cells in a single frame. ── */}
              {govEstate && (
                <div className="mb-6 flex flex-col overflow-hidden rounded-2xl border border-border/70 bg-card sm:flex-row">
                  {[
                    { label: "Accounts",     value: (govEstate.accounts ?? 0).toLocaleString(appLocale()),     sub: `${(govEstate.people ?? 0).toLocaleString(appLocale())} people` },
                    { label: "Observations", value: (govEstate.observations ?? 0).toLocaleString(appLocale()), sub: `${(govEstate.sources ?? 0).toLocaleString(appLocale())} sources` },
                    { label: "Members",      value: (govEstate.members ?? 0).toLocaleString(appLocale()),      sub: "in this workspace" },
                  ].map((t, i, arr) => (
                    <div key={t.label} className={`flex-1 px-5 py-4 ${i < arr.length - 1 ? "border-b border-hairline sm:border-b-0 sm:border-r" : ""}`}>
                      <div className="truncate text-[11px] font-medium text-muted-foreground/55">{t.label}</div>
                      <div className="mt-2 text-[26px] font-semibold leading-none tabular-nums tracking-tight text-foreground">{t.value}</div>
                      <div className="mt-1.5 truncate text-[11.5px] text-muted-foreground/60">{t.sub}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* ── Access control — who can see the accounts. Presented as two
                  selectable modes rather than a bare switch: the active mode is
                  ringed and checked; picking the other opens the confirm dialog. ── */}
              <div className="mb-2.5 flex items-center justify-between gap-3">
                <div className="text-[11px] font-medium text-muted-foreground/60">Access control</div>
                <span className="text-[10.5px] text-muted-foreground/50">{isWsAdmin ? "Governs account visibility" : "Owner or admin only"}</span>
              </div>
              <div className="mb-6 grid gap-2.5 sm:grid-cols-2">
                {[
                  { open: false, icon: Lock,  title: "Owner-scoped", desc: "Reps see only the accounts they own or are in touch with. You and other admins always see everything." },
                  { open: true,  icon: Globe, title: "Open to everyone", desc: "Every rep, and their agents, sees every account and person. Accounts still keep an owner." },
                ].map((o) => {
                  const active = openVisibility === o.open;
                  const Icon = o.icon;
                  return (
                    <button
                      key={o.title}
                      type="button"
                      disabled={!isWsAdmin || active}
                      onClick={() => requestToggle(o.open)}
                      aria-pressed={active}
                      className={`group relative flex flex-col gap-2.5 rounded-xl border p-4 text-left transition-all ${
                        active
                          ? "border-foreground/25 bg-card shadow-sm ring-1 ring-foreground/15"
                          : "border-border bg-card/40 hover:border-foreground/20 hover:bg-card"
                      } ${!isWsAdmin ? "cursor-not-allowed opacity-70" : active ? "cursor-default" : "cursor-pointer"}`}
                    >
                      <div className="flex w-full items-center justify-between">
                        <span className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${active ? "bg-foreground text-background" : "bg-muted text-muted-foreground/70"}`}>
                          <Icon className="h-4 w-4" />
                        </span>
                        <span className={`flex h-4 w-4 items-center justify-center rounded-full border transition-colors ${active ? "border-foreground bg-foreground text-background" : "border-border text-transparent"}`}>
                          <Check className="h-2.5 w-2.5" strokeWidth={3} />
                        </span>
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-semibold text-foreground">{o.title}</span>
                          {active && <span className="rounded-full bg-muted px-1.5 py-0.5 text-[9.5px] font-medium text-muted-foreground/70">Active</span>}
                        </div>
                        <div className="mt-1 text-[12px] leading-relaxed text-muted-foreground/75">{o.desc}</div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* ── Team & ownership — who owns and touches what ── */}
              {govMembers.length > 0 && (
                <div className="mb-6">
                  <div className="mb-2.5 flex items-center justify-between gap-3">
                    <div className="text-[11px] font-medium text-muted-foreground/60">Team &amp; ownership</div>
                    <span className="text-[10.5px] text-muted-foreground/50">{govMembers.length} {govMembers.length === 1 ? "member" : "members"}</span>
                  </div>
                  <div className="overflow-hidden rounded-2xl border border-border/70 bg-card p-2">
                    {govMembers.map((m) => (
                      <div key={m.user_id} className="flex min-h-10 items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors duration-fast hover:bg-hover">
                        <UserAvatar id={m.user_id} name={m.name} src={m.avatar} size={24} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] text-foreground">{m.name}</span>
                            <span className="inline-flex flex-shrink-0 items-center rounded-full bg-muted px-1.5 py-0.5 text-[9.5px] font-medium text-muted-foreground/70 capitalize">{m.role}</span>
                          </div>
                        </div>
                        <div className="flex flex-shrink-0 items-center gap-5 sm:gap-7">
                          {[
                            { label: "Owns", value: m.accounts_owned },
                            { label: "In touch", value: m.accounts_in_touch },
                            { label: "Observations", value: m.observations },
                          ].map((c) => (
                            <div key={c.label} className="text-right">
                              <div className="text-[14px] font-semibold leading-none text-foreground tabular-nums">{(c.value ?? 0).toLocaleString(appLocale())}</div>
                              <div className="mt-1 text-[9.5px] text-muted-foreground/55">{c.label}</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}


              {/* ── Access log — the provenance trail ── */}
              <div className="mb-2.5 flex items-center justify-between gap-3">
                <div className="text-[11px] font-medium text-muted-foreground/60">Access log</div>
                {accessLog.length > 0 && (
                  <button
                    onClick={exportAuditLog}
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[10.5px] text-muted-foreground/60 transition-colors hover:bg-muted/60 hover:text-foreground"
                  >
                    <Upload className="h-3 w-3" /> Export CSV
                  </button>
                )}
              </div>

              <AlertDialog open={confirmVisOpen} onOpenChange={setConfirmVisOpen}>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {pendingVis ? "Let everyone see all accounts?" : "Restrict accounts to their owners?"}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {pendingVis
                        ? "Every rep in this workspace will be able to see every account and person, and so will their agents. Accounts keep their owner. This does not open up message contents — emails and DMs stay private to whoever is in touch with the account, and to admins. You can switch this back at any time."
                        : "Reps will only see the accounts they own or are in touch with, on the Accounts and People pages. You and other admins will still see everything. This controls which accounts are listed, not what is inside them. You can switch this back at any time."}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction onClick={applyVisibility}>
                      {pendingVis ? "Open to everyone" : "Restrict to owners"}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
              {accessLogLoading ? (
                <div className="rounded-xl border border-border bg-card px-4 py-6 text-center text-[13px] text-muted-foreground/60">Loading…</div>
              ) : accessLog.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-card/40 px-4 py-8 text-center text-[13px] text-muted-foreground/50">No access events yet.</div>
              ) : (
                <div className="overflow-hidden rounded-2xl border border-border/70 bg-card p-2">
                  {accessLog.map((e) => {
                    const acct = e.account_name || "an account";
                    const who = e.member_name || "someone";
                    const actor = e.actor_name || "Someone";
                    const label = e.meta_label || "a source";
                    const keyLabel = e.meta_label ? `API key "${e.meta_label}"` : "an API key";
                    const isCred = ["apikey.created", "apikey.revoked", "cli.token_issued", "integration.connect", "integration.disconnect"].includes(e.action);
                    const sentence =
                      e.action === "ownership.assigned" ? `${actor} assigned ${who} as owner of ${acct}`
                      : e.action === "ownership.removed" ? `${actor} removed ${who} from ${acct}`
                      : e.action === "access.granted" ? `${who} gained access to ${acct}`
                      : e.action === "apikey.created" ? `${actor} created ${keyLabel}`
                      : e.action === "apikey.revoked" ? `${actor} revoked ${keyLabel}`
                      : e.action === "cli.token_issued" ? `${actor} signed in with the CLI`
                      : e.action === "integration.connect" ? `${actor} connected ${label}`
                      : e.action === "integration.disconnect" ? `${actor} disconnected ${label}`
                      : e.action === "member.role_changed" ? `${actor} made ${who} ${e.meta_label === "admin" ? "an admin" : "a member"}`
                      : `${actor} — ${e.action}`;
                    const tag = e.via === "manual" ? "manual" : e.via === "co-attendance" ? "co-attendance"
                      : e.action.startsWith("integration.") ? "integration"
                      : e.action === "member.role_changed" ? "role"
                      : isCred ? "credential" : null;
                    const isActorEvent = isCred || e.action === "member.role_changed";
                    const avatarName = isActorEvent ? actor : who;
                    const avatarImg = isActorEvent ? null : e.member_avatar;
                    return (
                      <div key={e.id} className="flex min-h-10 items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors duration-fast hover:bg-hover">
                        <MemberAvatar name={avatarName} src={avatarImg} size={24} />
                        <div className="flex min-w-0 flex-1 items-center gap-2">
                          <span className="truncate text-[13px] text-foreground">{sentence}</span>
                          {tag && <span className="inline-flex flex-shrink-0 items-center rounded-full bg-muted px-1.5 py-0.5 text-[9.5px] font-medium text-muted-foreground/70">{tag}</span>}
                        </div>
                        <div className="flex-shrink-0 text-[11px] tabular-nums text-muted-foreground/50">
                          {new Date(e.at).toLocaleString(appLocale(), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </SectionShell>
          )}

          {/* Insights config (watch-topic categories) moved to the company surface → Categories tab. */}
          {/* Integrations: one page, Personal and Shared as tabs (GET-1043). Each tab keeps its own
              ?section= id, so old links and the cross-scope connect forwarding land on the right tab. */}
          {(section === "integrations" || section === "company-sources") && (
            <SectionShell>
              <Integrations key={section} embedded scope={section === "company-sources" ? "company" : "personal"} onWrongScope={forwardSource} />
            </SectionShell>
          )}
          {section === "webhooks"     && <SectionShell><Webhooks embedded /></SectionShell>}
          {/* Full width, like the other connection pages (GET-668). */}
          {/* Agent activity (GET-898, GET-900): when, how often and about what agents called the API and MCP. */}
          {section === "activity-log" && <SectionShell title={t("settings.sections.agentActivity")} wide><ApiActivity /></SectionShell>}
          {/* Skills moved to Artifacts > Skills (GET-1250); old links land there. */}
          {section === "team-skills" && <Navigate to={`/artifacts?tab=skills${searchParams.get("skill") ? `&skill=${searchParams.get("skill")}` : ""}`} replace />}
          {/* Repository (GET-1441): the workspace's GitHub repo, the GTM Brain and company files. */}
          {section === "repository"   && (
            <SectionShell title={t("settings.repository.title")}>
              <RepositoriesPane token={token ?? ""} workspaceId={workspaceId} />
            </SectionShell>
          )}
          {/* Data model (GET-1113): the schema, fields and relationships of every table. Its own tabs and shell. */}
          {section === "data-model"   && <Suspense fallback={null}><DataModelSettings workspaceId={workspaceId} /></Suspense>}
          {/* The Workspace layer's sections (memory, skills, config, models, changes, spend,
              adoption, reporting, insights, categories, agents, runs), each with its own shell. */}
          {CloudSection && (
            <Suspense fallback={null}><CloudSection token={token ?? ""} workspaceId={workspaceId} /></Suspense>
          )}
          {/* API keys, and one key opened from the list (?key=), both inside Settings. */}
          {section === "api-keys"     && (
            <SectionShell title={t("settings.sections.apiKeys")}>
              {searchParams.get("key")
                ? <KeyDetail key={searchParams.get("key")} id={searchParams.get("key") ?? ""} embedded />
                : <ApiKeys embedded />}
            </SectionShell>
          )}

        </div>
       </div>
      </main>
    </div>
  );
}
