// Edit a person or an account from its page (GET-1358): the "…" menu's Edit, or a click on the name.
// A small dialog, not a field column (record pages are not a CRM): a person's name, title, company
// and email addresses; an account's name and website. Saved edits are asserted facts and
// identifiers on the record, so teammates see them wherever they see the record.
//
// Emails save one action at a time (add, change, remove, make primary). An address that is someone
// else's is refused by the API with who has it; this offers to open them or merge them in.
import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Pencil, X } from "lucide-react";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/sonner";
import { EntityAvatar } from "@/components/EntityAvatar";
import { AccountPicker, type PickedAccount } from "@/components/table/AccountPicker";
import { useAuth } from "@/contexts/AuthContext";
import { freshAccessToken } from "@/lib/freshToken";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

type Email = { email: string; primary: boolean };
type Other = { id: string; name: string | null } | null;
type Reply = { error?: string; other?: Other; emails?: Email[] };

/** One JSON call with the workspace attached; answers { ok, status, body } and never throws on a 4xx. */
function useSend() {
  const { session, userData } = useAuth();
  const ws = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  const send = async (method: string, path: string, body?: Record<string, unknown>) => {
    const token = (await freshAccessToken()) ?? session?.access_token ?? "";
    const r = await fetch(`${apiUrl}${path}${path.includes("?") ? "&" : "?"}workspaceId=${encodeURIComponent(ws)}`, {
      method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify({ workspaceId: ws, ...body }) : undefined,
    });
    return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) as Reply };
  };
  return { ws, send };
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-1.5">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
const INPUT = "h-9 text-[13px]";

export type EditablePerson = {
  id: string; first_name?: string | null; last_name?: string | null; job_title?: string | null;
  company: PickedAccount | null;
};

/** A person: name, title, company, and every email address. */
export function EditPersonDialog({ open, onOpenChange, person, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; person: EditablePerson;
  /** The saved fields, in the record's own column names, so the page shows them at once. */
  onSaved?: (fields: Record<string, unknown>) => void;
}) {
  const t = useT();
  const cache = useQueryClient();
  const { ws, send } = useSend();
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [title, setTitle] = useState("");
  const [company, setCompany] = useState<PickedAccount | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setFirst(person.first_name ?? ""); setLast(person.last_name ?? ""); setTitle(person.job_title ?? ""); setCompany(person.company);
  }, [open, person.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey: ["contact", person.id] }),
    cache.invalidateQueries({ queryKey: ["contacts", ws] }),
  ]);

  const save = async () => {
    const body: Record<string, unknown> = {};
    const fields: Record<string, unknown> = {};
    const norm = (s: string) => s.trim() || null;
    if (norm(first) !== (person.first_name ?? null)) { body.firstName = norm(first); fields.first_name = norm(first); }
    if (norm(last) !== (person.last_name ?? null)) { body.lastName = norm(last); fields.last_name = norm(last); }
    if (norm(title) !== (person.job_title ?? null)) { body.jobTitle = norm(title); fields.job_title = norm(title); }
    if ((company?.id ?? null) !== (person.company?.id ?? null)) { body.companyId = company?.id ?? null; fields.company_id = company?.id ?? null; }
    if (!Object.keys(body).length) { onOpenChange(false); return; }
    setBusy(true);
    try {
      const r = await send("PATCH", `/api/contacts/${person.id}`, body);
      if (!r.ok) { toast.error(t("recordPage.edit.couldNotSave")); return; }
      onSaved?.(fields);
      await refresh();
      toast(t("recordPage.edit.saved"));
      onOpenChange(false);
    } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] gap-0 overflow-y-auto p-0 sm:max-w-[480px]">
        <DialogHeader className="border-b border-hairline px-5 py-3.5 text-left">
          <DialogTitle className="text-[14px] font-semibold">{t("recordPage.edit.edit")}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 px-5 py-4">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t("recordPage.edit.firstName")}><Input className={INPUT} value={first} onChange={(e) => setFirst(e.target.value)} autoFocus /></Field>
            <Field label={t("recordPage.edit.lastName")}><Input className={INPUT} value={last} onChange={(e) => setLast(e.target.value)} /></Field>
          </div>
          <Field label={t("recordPage.edit.title")}><Input className={INPUT} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <div className="grid gap-1.5">
            <span className="text-[12px] text-muted-foreground">{t("recordPage.edit.company")}</span>
            <div className="h-9 rounded-md border border-input bg-background px-3">
              <AccountPicker current={company} onPick={async (a) => { setCompany(a); }}>
                {company
                  ? <span className="flex min-w-0 items-center gap-2 text-[13px]"><EntityAvatar kind="company" name={company.name} domain={company.domain} className="h-4 w-4 flex-shrink-0 rounded" textClassName="text-[8px] font-semibold" /><span className="truncate">{company.name}</span></span>
                  : <span className="text-[13px] text-muted-foreground">{t("recordPage.edit.noCompany")}</span>}
              </AccountPicker>
            </div>
          </div>
          <EmailList contactId={person.id} send={send} onChanged={refresh} />
        </div>
        <DialogFooter className="border-t border-hairline px-5 py-3">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={busy}>{t("recordPage.edit.cancel")}</Button>
          <Button type="button" size="sm" onClick={() => void save()} disabled={busy}>{t("recordPage.edit.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The person's addresses: the primary first, each changeable and removable, and a box to add one. */
function EmailList({ contactId, send, onChanged }: {
  contactId: string; send: ReturnType<typeof useSend>["send"]; onChanged: () => Promise<unknown>;
}) {
  const t = useT();
  const navigate = useNavigate();
  const q = useQuery({
    queryKey: ["contact-emails", contactId],
    queryFn: async () => { const r = await send("GET", `/api/contacts/${contactId}/emails`); if (!r.ok) throw new Error(String(r.status)); return r.body.emails as Email[]; },
  });
  const [emails, setEmails] = useState<Email[]>([]);
  useEffect(() => { if (q.data) setEmails(q.data); }, [q.data]);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ from: string; to: string } | null>(null);
  const [error, setError] = useState<{ text: string; other: Other } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (method: string, path: string, body: Record<string, unknown>) => {
    setBusy(true); setError(null);
    try {
      const r = await send(method, path, body);
      if (r.ok) { setEmails(r.body.emails ?? []); await onChanged(); return true; }
      const err = r.body.error as string | undefined;
      if (err === "email_belongs_to_other") {
        const other = (r.body.other ?? null) as Other;
        setError({ text: other?.name ? t("recordPage.edit.belongsTo", { name: other.name }) : t("recordPage.edit.belongsToSomeone"), other });
      } else if (err === "invalid_email_format") setError({ text: t("recordPage.edit.invalidEmail"), other: null });
      else if (err === "primary_needs_migration") setError({ text: t("recordPage.edit.primaryPending"), other: null });
      else setError({ text: t("recordPage.edit.couldNotSave"), other: null });
      return false;
    } finally { setBusy(false); }
  };
  const add = async () => { if (draft.trim() && await run("POST", `/api/contacts/${contactId}/emails`, { email: draft.trim() })) setDraft(""); };
  const change = async () => {
    if (!editing) return;
    if (!editing.to.trim() || editing.to.trim().toLowerCase() === editing.from) { setEditing(null); return; }
    if (await run("PATCH", `/api/contacts/${contactId}/emails`, { from: editing.from, to: editing.to.trim() })) setEditing(null);
  };
  const merge = async (other: NonNullable<Other>) => {
    if (!window.confirm(t("recordPage.edit.mergeConfirm", { name: other.name ?? t("recordPage.pulse.someone") }))) return;
    setBusy(true);
    try {
      const r = await send("POST", "/api/logs/identity/merge", { keep: contactId, drop: [other.id] });
      if (!r.ok) { toast.error(t("recordPage.edit.couldNotSave")); return; }
      toast(t("recordPage.edit.merged"));
      setError(null); setDraft(""); setEditing(null);
      await q.refetch();
      await onChanged();
    } finally { setBusy(false); }
  };

  const iconBtn = "flex size-7 flex-shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-50";
  return (
    <div className="grid gap-1.5">
      <span className="text-[12px] text-muted-foreground">{t("recordPage.edit.emails")}</span>
      <div className="rounded-md border border-input">
        {!emails.length && !q.isLoading && <p className="px-3 py-2 text-[13px] text-muted-foreground">{t("recordPage.edit.noEmails")}</p>}
        {emails.map((e) => (
          <div key={e.email} className="flex min-h-9 items-center gap-2 border-b border-hairline px-3 last:border-b-0">
            {editing?.from === e.email ? (
              <input autoFocus value={editing.to} onChange={(ev) => setEditing({ from: e.email, to: ev.target.value })}
                onKeyDown={(ev) => { if (ev.key === "Enter") { ev.preventDefault(); void change(); } if (ev.key === "Escape") { ev.stopPropagation(); setEditing(null); } }}
                onBlur={() => void change()}
                className="h-8 min-w-0 flex-1 bg-transparent text-[13px] outline-none" />
            ) : (
              <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{e.email}</span>
            )}
            {e.primary
              ? <span className="flex-shrink-0 text-[11.5px] text-muted-foreground">{t("recordPage.edit.primary")}</span>
              : <button type="button" disabled={busy} onClick={() => void run("POST", `/api/contacts/${contactId}/emails/primary`, { email: e.email })}
                  className="flex-shrink-0 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground hover:bg-hover hover:text-foreground">{t("recordPage.edit.makePrimary")}</button>}
            <button type="button" disabled={busy} title={t("recordPage.edit.change")} aria-label={t("recordPage.edit.change")}
              onClick={() => setEditing({ from: e.email, to: e.email })} className={iconBtn}><Pencil className="size-3.5" /></button>
            <button type="button" disabled={busy} title={t("recordPage.edit.remove")} aria-label={t("recordPage.edit.remove")}
              onClick={() => void run("DELETE", `/api/contacts/${contactId}/emails`, { email: e.email })} className={iconBtn}><X className="size-3.5" /></button>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Input className={INPUT} type="email" value={draft} placeholder={t("recordPage.edit.newEmail")} onChange={(e) => { setDraft(e.target.value); setError(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void add(); } }} />
        <Button type="button" variant="outline" size="sm" className="h-9" disabled={busy || !draft.trim()} onClick={() => void add()}>{t("recordPage.edit.add")}</Button>
      </div>
      {error && (
        <p className={cn("flex flex-wrap items-center gap-x-2 text-[12.5px] text-warning")}>
          {error.text}
          {error.other && <>
            <button type="button" onClick={() => navigate(`/contacts/${error.other!.id}`)} className="text-foreground underline-offset-2 hover:underline">{t("recordPage.edit.open")}</button>
            <button type="button" disabled={busy} onClick={() => void merge(error.other!)} className="text-foreground underline-offset-2 hover:underline">{t("recordPage.edit.merge")}</button>
          </>}
        </p>
      )}
    </div>
  );
}

/** An account: its name and website. Saves through the page's own patch, which shows it at once. */
export function EditCompanyDialog({ open, onOpenChange, name, domain, onPatch }: {
  open: boolean; onOpenChange: (o: boolean) => void; name: string; domain: string | null;
  onPatch: (key: string, value: string) => void | Promise<void>;
}) {
  const t = useT();
  const [n, setN] = useState("");
  const [d, setD] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setN(name); setD(domain ?? ""); } }, [open, name, domain]);
  // A pasted address becomes a bare domain: https://www.harborline.example/about → harborline.example.
  const bare = (s: string) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  const save = async () => {
    setBusy(true);
    try {
      if (n.trim() && n.trim() !== name) await onPatch("name", n.trim());
      if (bare(d) !== (domain ?? "")) await onPatch("domain", bare(d));
      onOpenChange(false);
    } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="gap-0 p-0 sm:max-w-[420px]">
        <DialogHeader className="border-b border-hairline px-5 py-3.5 text-left">
          <DialogTitle className="text-[14px] font-semibold">{t("recordPage.edit.edit")}</DialogTitle>
        </DialogHeader>
        <form className="grid gap-4 px-5 py-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Field label={t("recordPage.edit.name")}><Input className={INPUT} value={n} onChange={(e) => setN(e.target.value)} autoFocus /></Field>
          <Field label={t("recordPage.edit.website")}><Input className={INPUT} value={d} placeholder="harborline.example" onChange={(e) => setD(e.target.value)} /></Field>
          <button type="submit" hidden />
        </form>
        <DialogFooter className="border-t border-hairline px-5 py-3">
          <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)} disabled={busy}>{t("recordPage.edit.cancel")}</Button>
          <Button type="button" size="sm" onClick={() => void save()} disabled={busy || !n.trim()}>{t("recordPage.edit.save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
