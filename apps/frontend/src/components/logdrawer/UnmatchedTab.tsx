// Routing → Unmatched (GET-1166): calls that came in but matched nobody. Pick who each one was with
// (someone you have, or someone new) and it is attached to them and read again, so it shows in
// Events with a status. Reads and answers /api/logs/unmatched.
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlignLeft, Calendar, FileText, Plug, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { Grid, Source, td, when } from "./table";
import { t as tr } from "@/i18n/i18n";
import { useT } from "@/i18n";

type Call = <T>(path: string, init?: RequestInit) => Promise<T>;
type Unmatched = { id: string; source: string; title: string | null; at: string | null; summary: string | null; names: string[]; emails: string[] };
type Found = { id: string; first_name?: string | null; last_name?: string | null; email?: string | null; company?: string | null };

const btn = "h-6 rounded-md border border-border/70 px-1.5 text-[12px] hover:bg-hover";
const input = "h-6 min-w-0 rounded-md border border-border/70 bg-card px-1.5 text-[12px] text-foreground";
const nameOf = (c: Found) => [c.first_name, c.last_name].filter(Boolean).join(" ") || c.email || tr("logs.identity.unnamed");

function Picker({ row, call, onDone, onClose }: { row: Unmatched; call: Call; onDone: () => Promise<void>; onClose: () => void }) {
  const [q, setQ] = useState(row.names[0] ?? "");
  const [found, setFound] = useState<Found[]>([]);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState(row.names[0] ?? "");
  const [email, setEmail] = useState(row.emails[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = useT();

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setFound([]); return; }
    const timer = setTimeout(() => {
      call<{ contacts?: Found[] }>(`/api/contacts?search=${encodeURIComponent(term)}&include_team=1&limit=6`)
        .then(d => setFound(d.contacts ?? []), () => setFound([]));
    }, 160);
    return () => clearTimeout(timer);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (body: object) => {
    setBusy(true); setError("");
    try { await call(`/api/logs/unmatched/${row.id}`, { method: "POST", body: JSON.stringify(body) }); await onDone(); }
    catch { setError(t("logs.couldNotSave")); }
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-1.5 py-2">
      {!adding ? (
        <>
          <div className="flex items-center gap-1">
            <input autoFocus aria-label={t("logs.unmatched.searchContacts")} value={q} onChange={e => setQ(e.target.value)} placeholder={t("logs.unmatched.search")} className={cn(input, "w-56")} />
            <button type="button" onClick={() => setAdding(true)} className={btn}>{t("logs.unmatched.new")}</button>
            <button type="button" onClick={onClose} className="h-6 rounded-md px-1.5 text-[12px] text-muted-foreground hover:bg-hover">{t("logs.unmatched.cancel")}</button>
          </div>
          {found.map(c => (
            <button key={c.id} type="button" disabled={busy} onClick={() => pick({ contact_id: c.id })}
              className="inline-flex max-w-md items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left text-[12.5px] hover:bg-hover">
              <User className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
              <span className="truncate">{nameOf(c)}</span>
              {c.email && <span className="truncate text-muted-foreground/70">{c.email}</span>}
            </button>
          ))}
        </>
      ) : (
        <div className="flex items-center gap-1">
          <input autoFocus aria-label={t("logs.unmatched.name")} value={name} onChange={e => setName(e.target.value)} placeholder={t("logs.unmatched.name")} className={cn(input, "w-44")} />
          <input aria-label={t("logs.unmatched.email")} type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder={t("logs.unmatched.email")} className={cn(input, "w-52")} />
          <button type="button" disabled={busy || !name.trim()} onClick={() => pick({ name: name.trim(), email: email.trim() || undefined })} className={btn}>{t("logs.unmatched.add")}</button>
          <button type="button" onClick={() => setAdding(false)} className="h-6 rounded-md px-1.5 text-[12px] text-muted-foreground hover:bg-hover">{t("logs.unmatched.back")}</button>
        </div>
      )}
      {error && <span role="alert" className="text-[12px] text-destructive">{error}</span>}
    </div>
  );
}

export function UnmatchedTab({ ws, call }: { ws: string | undefined; call: Call }) {
  const cache = useQueryClient();
  const q = useQuery({ queryKey: ["logs-unmatched", ws], enabled: !!ws, queryFn: () => call<{ rows: Unmatched[] }>("/api/logs/unmatched") });
  const [open, setOpen] = useState("");
  const t = useT();
  const done = async () => {
    setOpen("");
    await Promise.all([
      cache.invalidateQueries({ queryKey: ["logs-unmatched", ws] }),
      cache.invalidateQueries({ queryKey: ["logs-routing", ws] }),
      cache.invalidateQueries({ queryKey: ["logs-events", ws] }),
    ]);
  };
  const cols = [
    { label: t("logs.cols.date"), icon: Calendar, w: 120 }, { label: t("logs.cols.source"), icon: Plug, w: 140 }, { label: t("logs.cols.title"), icon: FileText, w: 240 },
    { label: t("logs.cols.summary"), icon: AlignLeft }, { label: t("logs.cols.with"), icon: User, w: 170 },
  ];
  return (
    <Grid cols={cols} loading={q.isLoading} empty={t("logs.unmatched.empty")}>
      {(q.data?.rows ?? []).map(r => [
        <tr key={r.id} className="hover:bg-hover">
          <td className={cn(td, "tabular-nums text-muted-foreground/80")}>{when(r.at)}</td>
          <td className={td}><Source source={r.source} /></td>
          <td className={td} title={r.title ?? undefined}>{r.title ?? t("logs.unmatched.untitled")}</td>
          <td className={cn(td, "text-muted-foreground/80")} title={r.summary ?? undefined}>{r.summary ?? ""}</td>
          <td className={td}>
            <button type="button" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? "" : r.id)} className={btn}>{t("logs.unmatched.whoWith")}</button>
          </td>
        </tr>,
        ...(open === r.id ? [
          <tr key={`${r.id}:pick`} className="bg-muted/20">
            <td colSpan={cols.length} className="border-b border-hairline px-3" style={{ paddingLeft: 40 }}>
              <Picker row={r} call={call} onDone={done} onClose={() => setOpen("")} />
            </td>
          </tr>,
        ] : []),
      ])}
    </Grid>
  );
}
