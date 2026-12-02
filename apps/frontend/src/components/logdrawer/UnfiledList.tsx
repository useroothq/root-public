// People and companies we only heard about (GET-1172), under Identity. A specific name said on a call
// that matches no record, one row per name, in two tables: People (first name, last name, company)
// and Companies (name, domain). The draft is edited in the row.
//   Maybe: <name>   one click links every mention to a record we have (a mis-heard name, a nickname)
//   Create          makes the record; a person's company is picked from our accounts or typed (a
//                   domain we have links to that account); a company's domain we have links to it
//   Link            search contacts or accounts and link to the one it is
//   ×               dismiss: archived, kept, back with Restore under Dismissed
// Done, the row leaves the list and a toast says what was made or linked, with Open.
import { Fragment, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AtSign, Building2, ChevronRight, Globe, Hash, Link2, Search, User, X } from "lucide-react";
import { toast } from "sonner";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { EntityAvatar } from "@/components/EntityAvatar";
import { useApi } from "./LogsDrawer";
import { Grid, td, when } from "./table";
import { useT } from "@/i18n";

type Draft = { first_name?: string; last_name?: string; title?: string; company?: string; company_id?: string | null; email?: string; name?: string; domain?: string };
type Candidate = { id: string | null; kind: "person" | "company"; name: string; why?: string; sub?: string | null; domain?: string | null; heard?: boolean };
interface Unfiled {
  key: string; kind: "person" | "company"; name: string; names: string[]; mention_ids: string[];
  count: number; sources: number; latest_at: string | null; whys: string[]; quotes: { text: string; title: string | null }[];
  draft: Draft; candidates?: Candidate[];
  /** Each mention on its own: who said what, on which call. */
  mentions?: { id: string; spoken: string; why: string | null; quote: string | null; title: string | null; at: string | null }[];
  /** Accounts named in what was said about a person: where they probably belong. */
  related?: Candidate[];
}

const ERR = ["name_required", "invalid_email_format", "contact_already_exists", "nothing_to_file", "record_not_found", "record_not_visible"] as const;
const isErr = (s: string): s is (typeof ERR)[number] => (ERR as readonly string[]).includes(s);
const cell = "h-7 w-full min-w-0 rounded-md border border-transparent bg-transparent px-1.5 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground/50 hover:border-border focus-visible:border-foreground/30 focus-visible:bg-card";
// Two lines of a long reason, the rest on hover; the column resizes.
const wrap = "h-auto whitespace-normal py-1.5 leading-snug";

export function UnfiledList() {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const t = useT();
  const q = useQuery({ queryKey: ["logs-unfiled", ws], enabled: !!ws, retry: false,
    queryFn: () => call<{ groups: Unfiled[]; dismissed: Unfiled[] }>("/api/memory/unfiled") });
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState("");
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [showDismissed, setShowDismissed] = useState(false);
  const [tab, setTab] = useState<"person" | "company">("person");
  // One group opened to its mentions, and the mentions already filed one by one.
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [doneIds, setDoneIds] = useState<Set<string>>(new Set());

  const draftOf = (g: Unfiled) => drafts[g.key] ?? g.draft;
  const edit = (g: Unfiled, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [g.key]: { ...draftOf(g), ...patch } }));
  const refresh = () => cache.invalidateQueries({ queryKey: ["logs-unfiled", ws] });
  const finish = (g: Unfiled, title: string, open?: { id: string; kind: string }) => {
    setGone((s) => new Set(s).add(g.key));
    toast(title, open ? { action: { label: t("logs.unfiled.open"), onClick: () => navigate(open.kind === "company" ? `/companies/${open.id}` : `/contacts/${open.id}`) } } : undefined);
    void refresh();
  };
  const run = async (g: Unfiled, fn: () => Promise<void>) => {
    setBusy(g.key);
    try { await fn(); } catch (e) { const m = (e as Error).message; toast.error(isErr(m) ? t(`logs.unfiled.errors.${m}`) : t("logs.couldNotSave")); } finally { setBusy(""); }
  };
  const create = (g: Unfiled) => run(g, async () => {
    const d = draftOf(g);
    const r = await call<{ entity_id: string; existing?: boolean; matched_on?: string; linked: number }>("/api/memory/unfiled/create",
      { method: "POST", body: JSON.stringify({ kind: g.kind, mention_ids: g.mention_ids, fields: d }) });
    const name = g.kind === "company" ? d.name || g.name : [d.first_name, d.last_name].filter(Boolean).join(" ") || g.name;
    const what = g.kind === "company" ? t("logs.unfiled.account") : t("logs.unfiled.contact");
    finish(g, r.existing ? t("logs.unfiled.linkedExisting", { name, matched: r.matched_on }) : t("logs.unfiled.created", { what, name }), { id: r.entity_id, kind: g.kind });
  });
  const link = (g: Unfiled, c: Candidate) => run(g, async () => {
    await call("/api/memory/unfiled/link", { method: "POST", body: JSON.stringify({ mention_ids: g.mention_ids, entity_id: c.id }) });
    finish(g, t("logs.unfiled.linkedTo", { name: c.name }), { id: c.id, kind: c.kind });
  });
  const dismiss = (g: Unfiled) => run(g, async () => {
    await call("/api/memory/unfiled/dismiss", { method: "POST", body: JSON.stringify({ mention_ids: g.mention_ids }) });
    finish(g, t("logs.unfiled.dismissed", { name: g.name }));
  });
  // It's an account, not a person (or the other way): the row moves to the other tab.
  const switchKind = (g: Unfiled) => run(g, async () => {
    const kind = g.kind === "person" ? "company" : "person";
    await call("/api/memory/unfiled/kind", { method: "POST", body: JSON.stringify({ mention_ids: g.mention_ids, kind }) });
    toast(kind === "company" ? t("logs.unfiled.movedToAccounts", { name: g.name }) : t("logs.unfiled.movedToContacts", { name: g.name }));
    await refresh();
  });
  // One mention, not the whole name: this "Mara" is one person, that one someone else.
  const doneOne = (g: Unfiled, id: string, title: string, open?: { id: string; kind: string }) => {
    const done = new Set(doneIds).add(id);
    setDoneIds(done);
    if (g.mention_ids.every((m) => done.has(m))) { finish(g, title, open); return; }
    toast(title, open ? { action: { label: t("logs.unfiled.open"), onClick: () => navigate(open.kind === "company" ? `/companies/${open.id}` : `/contacts/${open.id}`) } } : undefined);
  };
  const linkOne = (g: Unfiled, id: string, c: Candidate) => run(g, async () => {
    await call("/api/memory/unfiled/link", { method: "POST", body: JSON.stringify({ mention_ids: [id], entity_id: c.id }) });
    doneOne(g, id, t("logs.unfiled.oneLinked", { name: c.name }), { id: c.id, kind: c.kind });
  });
  const dismissOne = (g: Unfiled, id: string) => run(g, async () => {
    await call("/api/memory/unfiled/dismiss", { method: "POST", body: JSON.stringify({ mention_ids: [id] }) });
    doneOne(g, id, t("logs.unfiled.mentionDismissed"));
  });
  const restore = (g: Unfiled) => run(g, async () => {
    await call("/api/memory/unfiled/restore", { method: "POST", body: JSON.stringify({ mention_ids: g.mention_ids }) });
    toast(t("logs.unfiled.backOnList", { name: g.name }));
    await refresh();
  });

  const live = (q.data?.groups ?? []).filter((g) => !gone.has(g.key));
  const dismissed = q.data?.dismissed ?? [];
  if (!q.isLoading && !live.length && !dismissed.length) return null;
  const people = live.filter((g) => g.kind === "person");
  const companies = live.filter((g) => g.kind === "company");

  const heard = (g: Unfiled, archived: boolean) => {
    const Icon = g.kind === "company" ? Building2 : User;
    return (
      <td className={cn(td, wrap)}>
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Icon className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
          <span className="truncate">{g.name}</span>
          {!archived && g.count > 1 && g.mentions?.length ? (
            <button type="button" onClick={() => setOpenKey(openKey === g.key ? null : g.key)} aria-expanded={openKey === g.key}
              title={t("logs.unfiled.seeEachMention")}
              className="inline-flex flex-shrink-0 items-center gap-0.5 text-[12px] text-muted-foreground/70 hover:text-foreground">
              {t("logs.unfiled.mentions", { count: g.count - g.mention_ids.filter((m) => doneIds.has(m)).length })}
              <ChevronRight className={cn("h-3 w-3 transition-transform", openKey === g.key && "rotate-90")} />
            </button>
          ) : <span className="flex-shrink-0 text-[12px] text-muted-foreground/60">{t("logs.unfiled.mentionCount", { count: g.count })}</span>}
        </span>
        {!archived && (
          <button type="button" disabled={busy === g.key} onClick={() => switchKind(g)}
            className="block text-[11.5px] text-muted-foreground/0 transition-colors hover:text-foreground group-hover/row:text-muted-foreground/70">
            {g.kind === "person" ? t("logs.unfiled.itsAnAccount") : t("logs.unfiled.itsAPerson")}
          </button>
        )}
      </td>
    );
  };
  const why = (g: Unfiled) => (
    <td className={cn(td, wrap, "text-muted-foreground/85")} title={[...g.whys, ...g.quotes.map((x) => `“${x.text}”${x.title ? ` · ${x.title}` : ""}`)].join("\n\n")}>
      <span className="line-clamp-2">{g.whys[0] ?? (g.quotes[0] ? `“${g.quotes[0].text}”` : "")}</span>
    </td>
  );
  // Same as: who it already is. Suggestions first (a mis-heard name, a nickname), or search every
  // contact (an account, for a company); picking one links every mention to it.
  const sameAs = (g: Unfiled, archived: boolean) => (
    <td className={td}>
      {!archived && (
        <RecordCombo kind={g.kind} placeholder={g.kind === "company" ? t("logs.unfiled.searchAccounts") : t("logs.unfiled.searchContacts")} suggested={g.candidates ?? []}
          suggestedLabel={t("logs.unfiled.mightBe")} onPick={(c) => link(g, c)} disabled={busy === g.key}
          hint={(g.candidates ?? [])[0] ? t("logs.unfiled.suggestedCount", { count: (g.candidates ?? []).length }) : undefined} />
      )}
    </td>
  );
  const actions = (g: Unfiled, archived: boolean) => (
    <td className={cn(td, "pr-2")}>
      {archived ? (
        <span className="flex justify-start">
          <button type="button" disabled={busy === g.key} onClick={() => restore(g)} className="h-7 rounded-md border border-border/70 px-2.5 text-[12px] hover:bg-hover">{t("logs.unfiled.restore")}</button>
        </span>
      ) : (
        <span className="flex items-center justify-start gap-0.5">
          <button type="button" disabled={busy === g.key} onClick={() => create(g)}
            className="h-7 rounded-md bg-foreground px-2.5 text-[12px] font-medium text-background hover:bg-foreground/90 disabled:opacity-50">{t("logs.unfiled.create")}</button>
          <button type="button" disabled={busy === g.key} onClick={() => dismiss(g)} aria-label={t("logs.unfiled.dismissName", { name: g.name })} title={t("logs.unfiled.dismissArchived")}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground">
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      )}
    </td>
  );

  const mentionRows = (g: Unfiled, span: number) => openKey !== g.key ? null : (g.mentions ?? []).filter((m) => !doneIds.has(m.id)).map((m) => (
    <tr key={`${g.key}:${m.id}`} className="bg-hover/30">
      <td colSpan={span} className={cn(td, wrap, "pl-10 text-[12.5px] text-muted-foreground")}>
        <span className="line-clamp-2" title={m.quote ? `“${m.quote}”` : undefined}>
          <span className="text-foreground/85">{m.spoken}</span>
          {m.why ? <>: {m.why}</> : m.quote ? <>: “{m.quote}”</> : null}
          <span className="text-muted-foreground/60">{[m.title, m.at ? when(m.at) : null].filter(Boolean).map((x) => ` · ${x}`).join("")}</span>
        </span>
      </td>
      <td className={td}>
        <RecordCombo kind={g.kind} placeholder={t("logs.unfiled.linkThisOne")} suggested={g.candidates ?? []} suggestedLabel={t("logs.unfiled.mightBe")}
          onPick={(c) => linkOne(g, m.id, c)} disabled={busy === g.key} />
      </td>
      <td className={cn(td, "pr-2")}>
        <button type="button" disabled={busy === g.key} onClick={() => dismissOne(g, m.id)} aria-label={t("logs.unfiled.dismissMention")} title={t("logs.unfiled.dismissThisOne")}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"><X className="h-3.5 w-3.5" /></button>
      </td>
    </tr>
  ));

  const personRow = (g: Unfiled, archived = false) => {
    const d = draftOf(g);
    return (
      <Fragment key={g.key}>
      <tr className={cn("group/row hover:bg-hover/60", archived && "opacity-60")}>
        {heard(g, archived)}
        <td className={td}><input aria-label={t("logs.unfiled.firstName")} value={d.first_name ?? ""} onChange={(e) => edit(g, { first_name: e.target.value })} placeholder={t("logs.unfiled.firstName")} className={cell} disabled={archived} /></td>
        <td className={td}><input aria-label={t("logs.unfiled.lastName")} value={d.last_name ?? ""} onChange={(e) => edit(g, { last_name: e.target.value })} placeholder={t("logs.unfiled.lastName")} className={cell} disabled={archived} /></td>
        <td className={td}>
          <RecordCombo kind="company" heard value={d.company ?? ""} picked={!!d.company_id} disabled={archived} placeholder={t("logs.unfiled.accountPlaceholder")}
            suggested={g.related ?? []} suggestedLabel={t("logs.unfiled.namedInWhatWasSaid")}
            onType={(v) => edit(g, { company: v, company_id: null })}
            onPick={(c) => edit(g, { company: c.name, company_id: c.id, domain: c.domain ?? "" })} onClear={() => edit(g, { company: "", company_id: null, domain: "" })} />
        </td>
        <td className={td}>
          <RecordCombo kind="company" value={d.domain ?? ""} picked={!!d.company_id} disabled={archived} placeholder="domain.com"
            onType={(v) => edit(g, { domain: v, company_id: null })}
            onPick={(c) => edit(g, { company: c.name, company_id: c.id, domain: c.domain ?? "" })} onClear={() => edit(g, { company: "", company_id: null, domain: "" })} />
        </td>
        {why(g)}
        {sameAs(g, archived)}
        {actions(g, archived)}
      </tr>
      {mentionRows(g, 6)}
      </Fragment>
    );
  };
  const companyRow = (g: Unfiled, archived = false) => {
    const d = draftOf(g);
    return (
      <Fragment key={g.key}>
      <tr className={cn("group/row hover:bg-hover/60", archived && "opacity-60")}>
        {heard(g, archived)}
        <td className={td}><input aria-label={t("logs.unfiled.name")} value={d.name ?? ""} onChange={(e) => edit(g, { name: e.target.value })} placeholder={t("logs.unfiled.name")} className={cell} disabled={archived} /></td>
        <td className={td}>
          <RecordCombo kind="company" value={d.domain ?? ""} disabled={archived} placeholder="domain.com"
            onType={(v) => edit(g, { domain: v })} onPick={(c) => link(g, c)} />
        </td>
        {why(g)}
        {sameAs(g, archived)}
        {actions(g, archived)}
      </tr>
      {mentionRows(g, 4)}
      </Fragment>
    );
  };

  return (
    <div className="border-t border-hairline">
      <div className="flex items-center gap-1 px-4 pb-1.5 pt-2.5">
        <span className="mr-2 text-[12px] font-medium text-muted-foreground">{t("logs.unfiled.notOnFileYet")}</span>
        {([["person", t("logs.unfiled.contacts"), people.length], ["company", t("logs.unfiled.accounts"), companies.length]] as const).map(([k, label, n]) => (
          <button key={k} type="button" onClick={() => setTab(k)} aria-pressed={tab === k}
            className={cn("inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] transition-colors", tab === k ? "bg-hover font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>
            {k === "person" ? <User className="h-3.5 w-3.5" /> : <Building2 className="h-3.5 w-3.5" />}{label}
            <span className="tabular-nums text-muted-foreground/60">{n}</span>
          </button>
        ))}
        <span className="flex-1" />
        {dismissed.length > 0 && (
          <button type="button" onClick={() => setShowDismissed(!showDismissed)} className="text-[12px] text-muted-foreground hover:text-foreground">
            {showDismissed ? t("logs.unfiled.hideDismissed") : t("logs.unfiled.dismissedCount", { count: dismissed.length })}
          </button>
        )}
      </div>
      {tab === "person" ? (
        <Grid resizeKey="unfiled-people" loading={q.isLoading} empty={t("logs.unfiled.nobodyLeft")}
          cols={[{ label: t("logs.cols.heardAbout"), icon: User, w: 190 }, { label: t("logs.cols.firstName"), w: 120 }, { label: t("logs.cols.lastName"), w: 120 }, { label: t("logs.cols.company"), icon: Building2, w: 170 }, { label: t("logs.cols.domain"), icon: Globe, w: 150 }, { label: t("logs.cols.whyItCameUp"), icon: Hash }, { label: t("logs.cols.sameAs"), icon: Link2, w: 200 }, { label: "", w: 110 }]}>
          {people.map((g) => personRow(g))}
          {showDismissed && dismissed.filter((g) => g.kind === "person").map((g) => personRow(g, true))}
        </Grid>
      ) : (
        <Grid resizeKey="unfiled-companies" loading={q.isLoading} empty={t("logs.unfiled.noAccountsLeft")}
          cols={[{ label: t("logs.cols.heardAbout"), icon: AtSign, w: 190 }, { label: t("logs.cols.name"), w: 200 }, { label: t("logs.cols.domain"), icon: Globe, w: 190 }, { label: t("logs.cols.whyItCameUp"), icon: Hash }, { label: t("logs.cols.sameAs"), icon: Link2, w: 200 }, { label: "", w: 110 }]}>
          {companies.map((g) => companyRow(g))}
          {showDismissed && dismissed.filter((g) => g.kind === "company").map((g) => companyRow(g, true))}
        </Grid>
      )}
    </div>
  );
}

/**
 * Search our records as you type, ranked by what starts with it (a name, a domain, an email). With
 * nothing typed, the suggestions show first. `heard` adds companies heard on calls and not on file.
 * Picking fills the row (Company, Domain) or links the name (Same as).
 */
function RecordCombo({ kind, value, picked = false, disabled, placeholder, heard = false, suggested = [], suggestedLabel, hint, onType, onPick, onClear }: {
  kind: "person" | "company"; value?: string; picked?: boolean; disabled?: boolean; placeholder: string; heard?: boolean;
  suggested?: Candidate[]; suggestedLabel?: string; hint?: string;
  onType?: (v: string) => void; onPick: (c: Candidate) => void; onClear?: () => void;
}) {
  const { ws, call } = useApi();
  const [open, setOpen] = useState(false);
  const [own, setOwn] = useState("");
  const text = onType ? (value ?? "") : own;
  const term = text.trim();
  const t = useT();
  const qs = `/api/memory/unfiled/search?kind=${kind}${heard ? "&heard=1" : ""}&q=${encodeURIComponent(term)}`;
  const results = useQuery({ queryKey: ["logs-unfiled-search", ws, qs], enabled: open && !!ws && !picked && term.length > 0, staleTime: 20_000,
    queryFn: () => call<{ results: Candidate[]; heard?: Candidate[] }>(qs) });
  const hits = term ? results.data?.results ?? [] : [];
  const heardHits = term ? results.data?.heard ?? [] : [];
  const showSuggested = !term && suggested.length > 0;
  const Icon = kind === "company" ? Building2 : User;
  const pick = (c: Candidate) => { onPick(c); setOpen(false); setOwn(""); };
  const row = (c: Candidate, key: string, extra?: string) => (
    <button key={key} type="button" onClick={() => (c.id ? pick(c) : (onType?.(c.name), setOpen(false)))}
      className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-hover">
      {kind === "company" && c.id
        ? <EntityAvatar kind="company" name={c.name} domain={c.domain ?? null} className="h-4 w-4 flex-shrink-0 rounded" textClassName="text-[8px] font-semibold" />
        : <Icon className={cn("h-3.5 w-3.5 flex-shrink-0", c.id ? "text-muted-foreground" : "text-muted-foreground/50")} />}
      <span className="truncate">{c.name}</span>
      {(extra ?? c.sub ?? c.domain ?? c.why) && <span className="ml-auto flex-shrink-0 truncate pl-2 text-[11.5px] text-muted-foreground">{extra ?? c.sub ?? c.domain ?? c.why}</span>}
    </button>
  );
  return (
    <Popover open={open && !picked && (showSuggested || term.length > 0)} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <span className="flex min-w-0 items-center gap-1">
          {picked ? <Building2 className="h-3.5 w-3.5 flex-shrink-0 text-emerald-600" aria-label={t("logs.unfiled.oneOfOurAccounts")} />
            : !onType && <Search className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground/50" />}
          <input aria-label={placeholder} value={text} disabled={disabled} placeholder={hint ?? placeholder}
            onFocus={() => setOpen(true)}
            onChange={(e) => { if (onType) onType(e.target.value); else setOwn(e.target.value); setOpen(true); }}
            className={cn(cell, picked && "font-medium")} />
          {picked && onClear && (
            <button type="button" onClick={onClear} aria-label={t("logs.unfiled.clear")} className="flex-shrink-0 rounded p-0.5 text-muted-foreground hover:bg-hover hover:text-foreground"><X className="h-3 w-3" /></button>
          )}
        </span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1" onOpenAutoFocus={(e) => e.preventDefault()}>
        {showSuggested && <p className="px-2 pb-1 pt-0.5 text-[11.5px] text-muted-foreground">{suggestedLabel ?? t("logs.unfiled.suggested")}</p>}
        {showSuggested && suggested.map((c) => row(c, `s:${c.id}`))}
        {hits.length > 0 && <p className="px-2 pb-1 pt-0.5 text-[11.5px] text-muted-foreground">{kind === "company" ? t("logs.unfiled.ourAccounts") : t("logs.unfiled.ourContacts")}</p>}
        {hits.map((c) => row(c, `h:${c.id}`))}
        {heardHits.length > 0 && <p className="px-2 pb-1 pt-1.5 text-[11.5px] text-muted-foreground">{t("logs.unfiled.heardNotOnFile")}</p>}
        {heardHits.map((c) => row(c, `n:${c.name}`, t("logs.unfiled.new")))}
        {term && results.isSuccess && !hits.length && !heardHits.length && (
          <p className="px-2 py-1.5 text-[12.5px] text-muted-foreground">
            {onType ? (kind === "company" ? t("logs.unfiled.noAccountMatches", { term }) : t("logs.unfiled.noContactMatches", { term })) : t("logs.unfiled.nobodyMatches", { term })}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
