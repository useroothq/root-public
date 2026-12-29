import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useT } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import { SettingsGroup, SettingsRow, SettingsSegmented } from "@/components/settings/SettingsKit";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

type VisibilityMode = "private" | "share";

type ConnectedMailbox = {
  email: string;
  provider?: string | null;
  kind: "business" | "private";
  mode: VisibilityMode;
  personal: boolean;
  overridden?: boolean;
};

type MailSettingsPayload = {
  personal_addresses?: string;
  private_default?: VisibilityMode;
  business_default?: VisibilityMode;
  share_meetings?: boolean;
  company_domains?: string[];
  mailboxes?: ConnectedMailbox[];
};

function formatProvider(provider?: string | null): string | null {
  if (!provider) return null;
  const p = provider.toLowerCase();
  if (p.includes("gmail") || p.includes("google")) return "Gmail";
  if (p.includes("outlook") || p.includes("microsoft") || p.includes("office")) return "Outlook";
  if (p.includes("imap")) return "IMAP";
  return provider.charAt(0).toUpperCase() + provider.slice(1);
}

/**
 * Settings › Account › Permissions: Email visibility.
 * Defaults for Private vs. Business email (auto-detected from workspace domain),
 * followed by every connected email account with individual Private / Share overrides.
 */
export function MyMailSettings() {
  const t = useT();
  const { userData, session } = useAuth();
  const token = session?.access_token;
  const wsId: string | undefined = userData?.workspace?.id;

  const [privateDefault, setPrivateDefault] = useState<VisibilityMode | null>(null);
  const [businessDefault, setBusinessDefault] = useState<VisibilityMode>("share");
  const [shareMeetings, setShareMeetings] = useState<boolean>(true);
  const [companyDomains, setCompanyDomains] = useState<string[]>([]);
  const [mailboxes, setMailboxes] = useState<ConnectedMailbox[]>([]);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const applyPayload = (m: MailSettingsPayload) => {
    const nextPrivate: VisibilityMode =
      m.private_default === "share" || m.personal_addresses === "share" ? "share" : "private";
    const nextBusiness: VisibilityMode = m.business_default === "private" ? "private" : "share";
    setPrivateDefault(nextPrivate);
    setBusinessDefault(nextBusiness);
    if (typeof m.share_meetings === "boolean") setShareMeetings(m.share_meetings);
    setCompanyDomains(Array.isArray(m.company_domains) ? m.company_domains : []);
    setMailboxes(
      Array.isArray(m.mailboxes)
        ? m.mailboxes.map((mb) => ({
            ...mb,
            kind: mb.kind === "business" ? "business" : "private",
            mode: mb.mode === "share" || mb.mode === "private" ? mb.mode : mb.personal ? "private" : "share",
          }))
        : [],
    );
  };

  useEffect(() => {
    if (!wsId || !token) return;
    let live = true;
    setFailed(false);
    setPrivateDefault(null);
    fetch(`${apiUrl}/api/me/mail?workspaceId=${encodeURIComponent(wsId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((m: MailSettingsPayload | null) => {
        if (!live) return;
        if (!m) throw Error();
        applyPayload(m);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [wsId, token]);

  const patch = async (body: Record<string, unknown>, undo: () => void) => {
    if (!wsId || !token) return;
    setSaving(true);
    try {
      const r = await fetch(`${apiUrl}/api/me/mail`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: wsId, ...body }),
      });
      if (!r.ok) throw new Error(String(r.status));
      const updated = (await r.json().catch(() => null)) as MailSettingsPayload | null;
      if (updated && Array.isArray(updated.mailboxes)) {
        applyPayload(updated);
      }
      toast.success(t("settings.permissions.saved"));
    } catch {
      undo();
      toast.error(t("settings.permissions.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const savePrivateDefault = (next: VisibilityMode) => {
    if (next === privateDefault) return;
    const was = privateDefault;
    const prevMailboxes = mailboxes;
    setPrivateDefault(next);
    setMailboxes((list) =>
      list.map((m) =>
        m.kind === "private" && !m.overridden ? { ...m, mode: next, personal: next === "private" } : m,
      ),
    );
    void patch({ private_default: next, personal_addresses: next }, () => {
      setPrivateDefault(was);
      setMailboxes(prevMailboxes);
    });
  };

  const saveBusinessDefault = (next: VisibilityMode) => {
    if (next === businessDefault) return;
    const was = businessDefault;
    const prevMailboxes = mailboxes;
    setBusinessDefault(next);
    setMailboxes((list) =>
      list.map((m) =>
        m.kind === "business" && !m.overridden ? { ...m, mode: next, personal: next === "private" } : m,
      ),
    );
    void patch({ business_default: next }, () => {
      setBusinessDefault(was);
      setMailboxes(prevMailboxes);
    });
  };

  const saveMeetingVisibility = (next: VisibilityMode) => {
    const nextShare = next === "share";
    if (nextShare === shareMeetings) return;
    const was = shareMeetings;
    setShareMeetings(nextShare);
    void patch({ share_meetings: nextShare }, () => {
      setShareMeetings(was);
    });
  };

  const saveMailbox = (email: string, next: VisibilityMode) => {
    const prevMailboxes = mailboxes;
    setMailboxes((list) =>
      list.map((m) =>
        m.email === email ? { ...m, mode: next, personal: next === "private", overridden: true } : m,
      ),
    );
    void patch({ mailbox: email, mode: next, personal: next === "private" }, () => {
      setMailboxes(prevMailboxes);
    });
  };

  if (failed) return <p role="alert">Couldn’t load email permissions. Refresh to try again.</p>;
  if (!privateDefault) return null;

  const modeOptions: { value: VisibilityMode; label: string }[] = [
    { value: "private", label: t("settings.permissions.keepPrivate") },
    { value: "share", label: t("settings.permissions.sharePersonal") },
  ];

  const businessHint =
    companyDomains.length > 0
      ? `Matches ${companyDomains.slice(0, 2).join(", ")}.`
      : t("settings.permissions.businessEmailHint");

  return (
    <div className="space-y-5">
      <SettingsGroup
        title={t("settings.permissions.yourEmail")}
        description={t("settings.permissions.yourEmailHint")}
      >
        <div className={saving ? "pointer-events-none opacity-60" : undefined}>
          <SettingsRow
            label={t("settings.permissions.privateEmail")}
            hint={t("settings.permissions.privateEmailHint")}
          >
            <SettingsSegmented<VisibilityMode>
              label={t("settings.permissions.privateEmail")}
              value={privateDefault}
              onChange={savePrivateDefault}
              options={modeOptions}
            />
          </SettingsRow>
          <SettingsRow
            label={t("settings.permissions.businessEmail")}
            hint={businessHint}
          >
            <SettingsSegmented<VisibilityMode>
              label={t("settings.permissions.businessEmail")}
              value={businessDefault}
              onChange={saveBusinessDefault}
              options={modeOptions}
            />
          </SettingsRow>
        </div>
      </SettingsGroup>

      <SettingsGroup
        title="Meeting notes visibility"
        description="Control whether your team can read transcripts and summaries from your connected notetakers."
      >
        <div className={saving ? "pointer-events-none opacity-60" : undefined}>
          <SettingsRow
            label="Meeting notes & transcripts"
            hint="Wispr Flow, Granola, Fireflies, Fathom, and Fellow."
          >
            <SettingsSegmented<VisibilityMode>
              label="Meeting notes & transcripts"
              value={shareMeetings ? "share" : "private"}
              onChange={saveMeetingVisibility}
              options={modeOptions}
            />
          </SettingsRow>
        </div>
      </SettingsGroup>

      <SettingsGroup
        title={t("settings.permissions.connectedAccounts")}
        description={t("settings.permissions.connectedAccountsHint")}
      >
        <div className={saving ? "pointer-events-none opacity-60" : undefined}>
          {mailboxes.length === 0 ? (
            <div className="px-5 py-4 text-[13px] text-muted-foreground">
              {t("settings.permissions.noConnectedAccounts")}
            </div>
          ) : (
            mailboxes.map((m) => {
              const prov = formatProvider(m.provider);
              const badge =
                m.kind === "business"
                  ? t("settings.permissions.businessMailbox")
                  : t("settings.permissions.privateMailbox");
              const statusHint = t(
                m.mode === "private"
                  ? "settings.permissions.privateMailboxHint"
                  : "settings.permissions.businessMailboxHint",
              );
              return (
                <SettingsRow
                  key={m.email}
                  label={
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <span>{m.email}</span>
                      <span
                        className={
                          m.kind === "business"
                            ? "rounded bg-[#EAF6EE] px-1.5 py-0.5 text-[10.5px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                            : "rounded bg-muted px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground"
                        }
                      >
                        {badge}
                      </span>
                      {prov && (
                        <span className="text-[11px] font-normal text-muted-foreground">
                          {prov}
                        </span>
                      )}
                    </span>
                  }
                  hint={statusHint}
                >
                  <SettingsSegmented<VisibilityMode>
                    label={m.email}
                    value={m.mode}
                    onChange={(v) => {
                      if (v !== m.mode) saveMailbox(m.email, v);
                    }}
                    options={modeOptions}
                  />
                </SettingsRow>
              );
            })
          )}
        </div>
      </SettingsGroup>
    </div>
  );
}
