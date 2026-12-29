import React, { useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Bell,
  Building2,
  CreditCard,
  Database,
  Gauge,
  GitBranch,
  History,
  KeyRound,
  LockKeyhole,
  Plug,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Users,
  Webhook,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { UserAvatar } from "@/components/ui/character-avatar";
import { useAuth } from "@/contexts/AuthContext";
import { usePlan } from "@/hooks/usePlan";
import { type SettingsTab } from "@/components/mind/shared";
import { REMOVED_SECTIONS, SECTION_ALIASES } from "@/components/settings/settingsNav";
import Settings from "@/pages/Settings";
import { cn } from "@/lib/utils";

type ModalNavItem = {
  id: SettingsTab;
  label: string;
  group: "Account" | "Workspace" | "Configuration";
  icon?: React.ElementType;
  isProfile?: boolean;
  show?: boolean;
};

const VALID_MODAL_SECTIONS = new Set<string>([
  "profile", "security", "my-permissions", "notifications", "instance",
  "general", "approvals", "members", "data-model", "insights", "usage", "billing",
  "integrations", "import-history", "repository", "webhooks", "api-keys", "ai-subscription", "admin",
]);

export function normalizeModalSection(raw: SettingsTab | string | null | undefined): SettingsTab {
  const key = String(raw || "profile").trim();
  if (REMOVED_SECTIONS.has(key)) return "profile";
  const aliased = SECTION_ALIASES[key] ?? key;
  if (aliased === "billing-usage") return "usage";
  if (!VALID_MODAL_SECTIONS.has(aliased)) return "profile";
  return aliased as SettingsTab;
}

export function SettingsModal({
  open,
  onOpenChange,
  initialSection = "profile",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialSection?: SettingsTab;
}) {
  const { userData } = useAuth();
  const { selfHosted } = usePlan();
  const [section, setSection] = useState<SettingsTab>(() => normalizeModalSection(initialSection));
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (open) {
      setSection(normalizeModalSection(initialSection));
      setQuery("");
    }
  }, [open, initialSection]);

  const userName = userData?.user?.name || userData?.user?.email?.split("@")[0] || "Account";
  const myWsRole = String(userData?.workspace_role ?? "").toLowerCase();
  const isWorkspaceAdmin = !!userData?.is_founder || ["founder", "owner", "admin"].includes(myWsRole);

  const items: ModalNavItem[] = useMemo(
    () =>
      [
        { id: "profile" as SettingsTab, label: userName, group: "Account" as const, isProfile: true },
        { id: "security" as SettingsTab, label: "Security", group: "Account" as const, icon: Shield },
        { id: "my-permissions" as SettingsTab, label: "Permissions", group: "Account" as const, icon: LockKeyhole },
        { id: "notifications" as SettingsTab, label: "Notifications", group: "Account" as const, icon: Bell, show: !selfHosted },
        { id: "instance" as SettingsTab, label: "Instance setup", group: "Workspace" as const, icon: Server, show: !!selfHosted && isWorkspaceAdmin },
        { id: "general" as SettingsTab, label: "General", group: "Workspace" as const, icon: Building2 },
        { id: "approvals" as SettingsTab, label: "Approvals", group: "Workspace" as const, icon: ShieldCheck },
        { id: "members" as SettingsTab, label: "Team", group: "Workspace" as const, icon: Users },
        { id: "data-model" as SettingsTab, label: "Data model", group: "Workspace" as const, icon: Database },
        { id: "insights" as SettingsTab, label: "Insights", group: "Workspace" as const, icon: BarChart3 },
        { id: "usage" as SettingsTab, label: "Usage", group: "Workspace" as const, icon: Gauge, show: !selfHosted },
        { id: "billing" as SettingsTab, label: "Billing", group: "Workspace" as const, icon: CreditCard, show: !selfHosted },
        { id: "integrations" as SettingsTab, label: "Connections", group: "Configuration" as const, icon: Plug },
        { id: "import-history" as SettingsTab, label: "Import history", group: "Configuration" as const, icon: History },
        { id: "repository" as SettingsTab, label: "GitHub Repo", group: "Configuration" as const, icon: GitBranch },
        { id: "webhooks" as SettingsTab, label: "Webhooks", group: "Configuration" as const, icon: Webhook },
        { id: "api-keys" as SettingsTab, label: "Developer & API", group: "Configuration" as const, icon: KeyRound },
      ].filter((item) => item.show !== false),
    [userName, selfHosted, isWorkspaceAdmin],
  );

  const q = query.trim().toLowerCase();
  const filtered = useMemo(
    () => (q ? items.filter((i) => i.label.toLowerCase().includes(q) || i.group.toLowerCase().includes(q)) : items),
    [items, q],
  );

  const groups: ("Account" | "Workspace" | "Configuration")[] = ["Account", "Workspace", "Configuration"];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(86vh,720px)] w-[94vw] max-w-[1000px] flex-row gap-0 overflow-hidden rounded-2xl border border-hairline bg-card p-0 shadow-2xl">
        <DialogTitle className="sr-only">Settings</DialogTitle>

        {/* Left Notion-style Settings Rail — the single Settings menu across Root */}
        <aside className="flex w-[224px] shrink-0 flex-col border-r border-border/60 bg-[#F7F7F5] dark:bg-[#19191B]">
          <div className="p-2.5 pb-1.5">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search settings"
                className="h-8 w-full rounded-lg border border-black/[0.1] bg-background pl-8 pr-2.5 text-[12.5px] text-foreground placeholder:text-muted-foreground/75 focus:border-[#066B39]/50 focus:outline-none dark:border-white/[0.1]"
              />
            </div>
          </div>

          <nav aria-label="Settings" className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 pt-1">
            {groups.map((grp) => {
              const groupItems = filtered.filter((i) => i.group === grp);
              if (groupItems.length === 0) return null;
              return (
                <div key={grp} className="mb-3 last:mb-0">
                  <div className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground/80">
                    {grp}
                  </div>
                  <ul className="space-y-0.5">
                    {groupItems.map((item) => {
                      const active = section === item.id;
                      const Icon = item.icon;
                      return (
                        <li key={item.id}>
                          <button
                            type="button"
                            onClick={() => setSection(item.id)}
                            className={cn(
                              "flex w-full items-center gap-2 rounded-lg px-2 py-[6px] text-left text-[13px] transition-colors",
                              active
                                ? "bg-black/[0.06] font-medium text-foreground dark:bg-white/[0.09]"
                                : "font-normal text-[#37352F] hover:bg-black/[0.035] hover:text-foreground dark:text-foreground/80 dark:hover:bg-white/[0.05]",
                            )}
                          >
                            {item.isProfile ? (
                              <UserAvatar
                                id={userData?.user?.id}
                                email={userData?.user?.email}
                                name={userName}
                                src={userData?.user?.profile_picture_url}
                                size={18}
                                className="ring-1 ring-black/10 dark:ring-white/15"
                              />
                            ) : Icon ? (
                              <Icon
                                className={cn(
                                  "size-[14.5px] shrink-0",
                                  active ? "text-foreground" : "text-[#6B6A66] dark:text-muted-foreground",
                                )}
                                strokeWidth={1.65}
                              />
                            ) : null}
                            <span className="truncate">{item.label}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </nav>
        </aside>

        {/* Right Live Settings Content Pane */}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-card px-2 py-2">
          <Settings embedded forceSection={section} onNavigateSection={setSection} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
