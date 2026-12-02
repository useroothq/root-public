import { useEffect, useState } from "react";
import { LockKeyhole } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { useT } from "@/i18n";
import { toast } from "@/components/ui/sonner";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { SettingsGroup, SettingsRow, SettingsSegmented, SettingsSelect } from "@/components/settings/SettingsKit";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

type AccountAccess = "everyone" | "owners";
type MessageContent = "participants" | "account";
type PersonalAddresses = "private" | "share" | "skip";
type Permissions = { account_access: AccountAccess; message_content: MessageContent; personal_addresses?: PersonalAddresses; history_days?: number;
  share_memory?: boolean; partner_calls_business?: boolean; can_edit: boolean };
type OnOff = "on" | "off";
/** How far back the first history read goes (GET-1328). Longer: talk to us. */
const HISTORY = ["90", "180", "365"] as const;
type Pending = { account_access: AccountAccess } | { message_content: MessageContent } | { history_days: number }
  | { share_memory: boolean } | { partner_calls_business: boolean };

/**
 * Settings › Workspace › General › Permissions (GET-1254). Who sees which accounts, and who reads
 * what a message or call said. Personal records are private whatever is set here. Owners and admins
 * change it; every change is confirmed and lands in the audit log.
 */
export function PermissionsSettings() {
  const t = useT();
  const { userData, session } = useAuth();
  const token = session?.access_token;
  const wsId: string | undefined = userData?.workspace?.id;
  const [perms, setPerms] = useState<Permissions | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!wsId || !token) return;
    let live = true;
    fetch(`${apiUrl}/api/workspaces/${wsId}/permissions`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((p) => { if (live && p) setPerms(p); })
      .catch(() => {});
    return () => { live = false; };
  }, [wsId, token]);

  const apply = async () => {
    if (!pending || !wsId || !token) return;
    const change = pending;
    setPending(null);
    setSaving(true);
    try {
      const r = await fetch(`${apiUrl}/api/workspaces/${wsId}/permissions`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(change),
      });
      if (!r.ok) throw new Error(String(r.status));
      setPerms(await r.json());
      toast.success(t("settings.permissions.saved"));
    } catch {
      toast.error(t("settings.permissions.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  // Historical backfill (GET-1328): saved at once, no confirm; nothing is opened up by it. Personal
  // addresses are each person's since GET-1337 (Profile → Permissions, below).
  const saveNow = async (change: { history_days?: number }) => {
    if (!wsId || !token) return;
    setSaving(true);
    try {
      const r = await fetch(`${apiUrl}/api/workspaces/${wsId}/permissions`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(change),
      });
      if (!r.ok) throw new Error(String(r.status));
      setPerms(await r.json());
      toast.success(t("settings.permissions.saved"));
    } catch {
      toast.error(t("settings.permissions.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  if (!perms) return null;
  const locked = !perms.can_edit || saving;

  const dialog = !pending ? null
    : "history_days" in pending
      ? { title: t("settings.permissions.raiseHistoryTitle", { count: Math.round(pending.history_days / 30) }), body: t("settings.permissions.raiseHistoryBody") }
    : "share_memory" in pending
      ? pending.share_memory
        ? { title: t("settings.permissions.shareMemoryOnTitle"), body: t("settings.permissions.shareMemoryOnBody") }
        : { title: t("settings.permissions.shareMemoryOffTitle"), body: t("settings.permissions.shareMemoryOffBody") }
    : "partner_calls_business" in pending
      ? pending.partner_calls_business
        ? { title: t("settings.permissions.partnerOnTitle"), body: t("settings.permissions.partnerOnBody") }
        : { title: t("settings.permissions.partnerOffTitle"), body: t("settings.permissions.partnerOffBody") }
    : "account_access" in pending
      ? pending.account_access === "everyone"
        ? { title: t("settings.permissions.openAccountsTitle"), body: t("settings.permissions.openAccountsBody") }
        : { title: t("settings.permissions.closeAccountsTitle"), body: t("settings.permissions.closeAccountsBody") }
      : pending.message_content === "account"
        ? { title: t("settings.permissions.openContentTitle"), body: t("settings.permissions.openContentBody") }
        : { title: t("settings.permissions.closeContentTitle"), body: t("settings.permissions.closeContentBody") };

  return (
    <>
      <SettingsGroup
        title={t("settings.permissions.access")}
        description={perms.can_edit ? t("settings.permissions.accessHint") : t("settings.permissions.adminsOnly")}
      >
        <div className={locked ? "pointer-events-none opacity-60" : undefined}>
          <SettingsRow label={t("settings.permissions.accounts")} hint={t("settings.permissions.accountsHint")}>
            <SettingsSegmented<AccountAccess>
              label={t("settings.permissions.accounts")}
              value={perms.account_access}
              onChange={(v) => { if (v !== perms.account_access) setPending({ account_access: v }); }}
              options={[
                { value: "everyone", label: t("settings.permissions.everyone") },
                { value: "owners", label: t("settings.permissions.ownersOnly") },
              ]}
            />
          </SettingsRow>
        </div>
        <div className={locked ? "pointer-events-none opacity-60" : undefined}>
          <SettingsRow label={t("settings.permissions.content")} hint={t("settings.permissions.contentHint")}>
            <SettingsSegmented<MessageContent>
              label={t("settings.permissions.content")}
              value={perms.message_content}
              onChange={(v) => { if (v !== perms.message_content) setPending({ message_content: v }); }}
              options={[
                { value: "participants", label: t("settings.permissions.participants") },
                { value: "account", label: t("settings.permissions.withAccess") },
              ]}
            />
          </SettingsRow>
        </div>
        <SettingsRow label={t("settings.permissions.personal")} hint={t("settings.permissions.personalHint")}>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-[12px] font-medium text-muted-foreground">
            <LockKeyhole className="h-3.5 w-3.5" />
            {t("settings.permissions.alwaysPrivate")}
          </span>
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("settings.permissions.memory")} description={perms.can_edit ? t("settings.permissions.memoryHint") : t("settings.permissions.adminsOnly")}>
        <div className={locked ? "pointer-events-none opacity-60" : undefined}>
          <SettingsRow label={t("settings.permissions.shareMemory")} hint={t("settings.permissions.shareMemoryHint")}>
            <SettingsSegmented<OnOff>
              label={t("settings.permissions.shareMemory")}
              value={perms.share_memory === false ? "off" : "on"}
              onChange={(v) => { const on = v === "on"; if (on !== (perms.share_memory !== false)) setPending({ share_memory: on }); }}
              options={[
                { value: "on", label: t("settings.permissions.on") },
                { value: "off", label: t("settings.permissions.off") },
              ]}
            />
          </SettingsRow>
        </div>
        <div className={locked || perms.share_memory === false ? "pointer-events-none opacity-60" : undefined}>
          <SettingsRow label={t("settings.permissions.partnerCalls")} hint={t("settings.permissions.partnerCallsHint")}>
            <SettingsSegmented<OnOff>
              label={t("settings.permissions.partnerCalls")}
              value={perms.partner_calls_business ? "on" : "off"}
              onChange={(v) => { const on = v === "on"; if (on !== !!perms.partner_calls_business) setPending({ partner_calls_business: on }); }}
              options={[
                { value: "on", label: t("settings.permissions.on") },
                { value: "off", label: t("settings.permissions.off") },
              ]}
            />
          </SettingsRow>
        </div>
      </SettingsGroup>

      <SettingsGroup title={t("settings.permissions.mail")} description={perms.can_edit ? t("settings.permissions.mailHint") : t("settings.permissions.adminsOnly")}>
        <div className={locked ? "pointer-events-none opacity-60" : undefined}>
          <SettingsRow label={t("settings.permissions.history")} hint={t("settings.permissions.historyHint")}>
            <SettingsSelect<(typeof HISTORY)[number]>
              label={t("settings.permissions.history")}
              value={(HISTORY as readonly string[]).includes(String(perms.history_days)) ? (String(perms.history_days) as (typeof HISTORY)[number]) : "90"}
              onChange={(v) => {
                // Further back reads the extra months, so it asks first (GET-1339); less just saves.
                const d = Number(v);
                if (d > (perms.history_days ?? 90)) setPending({ history_days: d }); else void saveNow({ history_days: d });
              }}
              options={HISTORY.map((d) => ({ value: d, label: t("settings.permissions.months", { count: Math.round(Number(d) / 30) }) }))}
            />
          </SettingsRow>
        </div>
      </SettingsGroup>

      <AlertDialog open={!!pending} onOpenChange={(o) => { if (!o) setPending(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{dialog?.title}</AlertDialogTitle>
            <AlertDialogDescription>{dialog?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void apply()}>{pending && "history_days" in pending ? t("settings.permissions.raiseHistoryConfirm") : t("settings.permissions.confirm")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * Settings › Account › Profile › Permissions (GET-1337): this person's own inbox. Personal addresses
 * are each person's choice; someone who never chose follows what the workspace had.
 */
export function MyMailSettings() {
  const t = useT();
  const { userData, session } = useAuth();
  const token = session?.access_token;
  const wsId: string | undefined = userData?.workspace?.id;
  const [value, setValue] = useState<PersonalAddresses | null>(null);
  const [shareMeetings, setShareMeetings] = useState(false);
  const [mailboxes, setMailboxes] = useState<{ email: string; personal: boolean }[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!wsId || !token) return;
    let live = true;
    fetch(`${apiUrl}/api/me/mail?workspaceId=${encodeURIComponent(wsId)}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => {
        if (!live) return;
        setValue(m?.personal_addresses === "skip" || m?.personal_addresses === "share" ? m.personal_addresses : "private");
        setShareMeetings(m?.share_meetings === true);
        setMailboxes(Array.isArray(m?.mailboxes) ? m.mailboxes : []);
      })
      .catch(() => { if (live) setValue("private"); });
    return () => { live = false; };
  }, [wsId, token]);

  const patch = async (body: Record<string, unknown>, undo: () => void) => {
    if (!wsId || !token) return;
    setSaving(true);
    try {
      const r = await fetch(`${apiUrl}/api/me/mail`, {
        method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId: wsId, ...body }),
      });
      if (!r.ok) throw new Error(String(r.status));
      toast.success(t("settings.permissions.saved"));
    } catch {
      undo();
      toast.error(t("settings.permissions.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const save = (v: PersonalAddresses) => {
    if (v === value) return;
    const was = value;
    setValue(v);
    void patch({ personal_addresses: v }, () => setValue(was));
  };
  // Share meetings (GET-1390): this person's business meetings open to everyone in the workspace.
  const saveShare = (on: boolean) => {
    if (on === shareMeetings) return;
    setShareMeetings(on);
    void patch({ share_meetings: on }, () => setShareMeetings(!on));
  };
  // A mailbox marked Personal account: everything read from it stays private (GET-1390).
  const saveMailbox = (email: string, personal: boolean) => {
    const was = mailboxes;
    setMailboxes((list) => list.map((m) => (m.email === email ? { ...m, personal } : m)));
    void patch({ mailbox: email, personal }, () => setMailboxes(was));
  };

  if (!value) return null;
  return (
    <>
      <SettingsGroup title={t("settings.permissions.mine")} description={t("settings.permissions.mineHint")}>
        <div className={saving ? "pointer-events-none opacity-60" : undefined}>
          <SettingsRow label={t("settings.permissions.personalAddresses")} hint={t("settings.permissions.personalAddressesMineHint")}>
            <SettingsSegmented<PersonalAddresses>
              label={t("settings.permissions.personalAddresses")}
              value={value}
              onChange={(v) => save(v)}
              options={[
                { value: "private", label: t("settings.permissions.keepPrivate") },
                { value: "share", label: t("settings.permissions.sharePersonal") },
                { value: "skip", label: t("settings.permissions.leaveOut") },
              ]}
            />
          </SettingsRow>
          {mailboxes.map((m) => (
            <SettingsRow key={m.email} label={m.email} hint={t("settings.permissions.mailboxHint")}>
              <SettingsSegmented<"work" | "personal">
                label={m.email}
                value={m.personal ? "personal" : "work"}
                onChange={(v) => { if ((v === "personal") !== m.personal) saveMailbox(m.email, v === "personal"); }}
                options={[
                  { value: "work", label: t("settings.permissions.workAccount") },
                  { value: "personal", label: t("settings.permissions.personalAccount") },
                ]}
              />
            </SettingsRow>
          ))}
        </div>
      </SettingsGroup>
      <SettingsGroup title={t("settings.permissions.meetings")} description={t("settings.permissions.meetingsHint")}>
        <div className={saving ? "pointer-events-none opacity-60" : undefined}>
          <SettingsRow label={t("settings.permissions.shareMeetings")} hint={t("settings.permissions.shareMeetingsHint")}>
            <SettingsSegmented<"on" | "off">
              label={t("settings.permissions.shareMeetings")}
              value={shareMeetings ? "on" : "off"}
              onChange={(v) => saveShare(v === "on")}
              options={[
                { value: "off", label: t("settings.permissions.off") },
                { value: "on", label: t("settings.permissions.on") },
              ]}
            />
          </SettingsRow>
        </div>
      </SettingsGroup>
    </>
  );
}
