// The Intelligence report (GET-1199): what your own backfill read, as one document you can read here
// or download as a PDF. Private to you: the API serves it to its owner only.
//
// /report        the latest (or ?job=<id>, from the top bar's Backfill done)
// /report/:id    one report (the link `root backfill` prints)
//
// Opening it marks it seen, so Backfill done leaves the top bar (GET-1208). The PDF is the browser's
// own print to PDF with print styles below: no server PDF, nothing to install.
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Download, Loader2, Lock } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { cn } from "@/lib/utils";
import {
  REPORT_TITLE, SECTION_TITLES as T, accountHref, reportHeader, reportPath, sourceLabel,
  type Commitment, type ContactRow, type EngagementRow, type IntelligenceReport as Report, type ReportAccount, type ReportResponse, type ReportSource,
} from "@/lib/intelligenceReport";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

// Print: the page alone, on white, every section whole where it fits. The app's scroll containers
// would otherwise print one screen, so in print every ancestor of the report lets it run.
const PRINT_CSS = `
@media print {
  @page { margin: 0.6in; size: letter; }
  html:has(.intel-report), html:has(.intel-report) body, html:has(.intel-report) #root,
  html:has(.intel-report) #root * { overflow: visible !important; height: auto !important; max-height: none !important; }
  .intel-report { max-width: none !important; padding: 0 !important; color: #111 !important; }
  .intel-report section { break-inside: avoid; page-break-inside: avoid; }
  .intel-report a { color: #111 !important; text-decoration: none !important; }
  .intel-report-chrome { display: none !important; }
}`;

function AccountLink({ a }: { a: ReportAccount | null }) {
  if (!a) return <span className="text-muted-foreground">·</span>;
  return <Link to={accountHref(a)} className="font-medium text-foreground underline-offset-4 hover:underline">{a.name}</Link>;
}

function Source({ s }: { s: ReportSource }) {
  const label = sourceLabel(s);
  if (!label || !s?.url) return null;
  return <a href={s.url} target="_blank" rel="noreferrer" className="text-muted-foreground underline underline-offset-4 hover:text-foreground">{label}</a>;
}

function Section({ title, children, empty }: { title: string; children: React.ReactNode; empty?: boolean }) {
  return (
    <section className="mt-10">
      <h2 className="border-b border-border pb-2 text-[17px] font-semibold tracking-[-0.01em] text-foreground">{title}</h2>
      <div className="mt-3">{empty ? <p className="text-[13.5px] text-muted-foreground">None in this period.</p> : children}</div>
    </section>
  );
}

/** A plain table: header row, then rows. Columns are given as widths in a CSS grid. */
function Table({ cols, head, rows }: { cols: string; head: string[]; rows: React.ReactNode[][] }) {
  const row = "grid gap-x-4 py-2 text-[13.5px] leading-snug";
  return (
    <div>
      <div className={cn(row, "py-1.5 text-[11.5px] font-medium text-muted-foreground")} style={{ gridTemplateColumns: cols }}>
        {head.map((h) => <div key={h}>{h}</div>)}
      </div>
      {rows.map((r, i) => (
        <div key={i} className={cn(row, "border-t border-hairline")} style={{ gridTemplateColumns: cols }}>
          {r.map((c, j) => <div key={j} className="min-w-0">{c}</div>)}
        </div>
      ))}
    </div>
  );
}

const Quote = ({ q }: { q: string | null }) => (q ? <div className="mt-1 text-[12.5px] italic text-muted-foreground">“{q}”</div> : null);

/** Accounts as links, "A, B and C". */
function Accounts({ list }: { list: ReportAccount[] }) {
  return <>{list.map((a, i) => <span key={a.id}>{i > 0 && (i === list.length - 1 ? " and " : ", ")}<AccountLink a={a} /></span>)}</>;
}

const para = "text-[14.5px] leading-relaxed text-foreground";
const sub = "text-[13px] font-semibold text-foreground";

function Commitments({ title, items }: { title: string; items: Commitment[] }) {
  return (
    <div>
      <div className={sub}>{title}</div>
      {!items.length ? <p className={cn(para, "mt-1 text-muted-foreground")}>None open.</p> : (
        <ul className="mt-1.5 space-y-1.5">
          {items.map((c, i) => (
            <li key={i} className={para}>
              <AccountLink a={c.account} />: <span className={cn(c.overdue && "text-destructive")}>{c.text}</span> <Source s={c.source} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Engagement({ m }: { m: EngagementRow }) {
  return (
    <div>
      <div className={sub}><AccountLink a={m.account} />: {m.trend}</div>
      <p className={cn(para, "mt-0.5")}>{m.text}{m.next ? ` ${m.next}` : ""}</p>
    </div>
  );
}

function Contacts({ title, rows }: { title: string; rows: ContactRow[] }) {
  return (
    <div>
      <div className={sub}>{title}</div>
      {!rows.length ? <p className={cn(para, "mt-1 text-muted-foreground")}>None.</p> : (
        <ul className="mt-1.5 space-y-1.5">
          {rows.map((p) => (
            <li key={p.person.id} className={para}>
              <AccountLink a={p.person} />{p.account && <> (<AccountLink a={p.account} />)</>}: {p.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Body({ r }: { r: Report }) {
  const engagement = [...r.momentum.heating, ...r.momentum.cooling];
  return (
    <>
      <Section title={T.summary} empty={!r.summary.length}>
        <div className="space-y-3">{r.summary.map((p, i) => <p key={i} className={para}>{p}</p>)}</div>
      </Section>

      <Section title={T.priority} empty={!r.priority.length}>
        <Table cols="minmax(0,1.2fr) minmax(0,1.4fr) minmax(0,1.8fr)" head={["Account", "Buying signal", "Next action"]}
          rows={r.priority.map((p) => [<AccountLink a={p.account} />, p.signal, p.action])} />
      </Section>

      <Section title={T.engagement} empty={!engagement.length}>
        <div className="space-y-4">{engagement.map((m) => <Engagement key={m.account.id} m={m} />)}</div>
      </Section>

      <Section title={T.signals} empty={!r.signals.length}>
        <ul className="space-y-3">
          {r.signals.map((s, i) => (
            <li key={i} className={para}>
              <AccountLink a={s.account} />: {s.text} <Source s={s.source} />
              <Quote q={s.quote} />
            </li>
          ))}
        </ul>
      </Section>

      <Section title={T.objections} empty={!r.objections.length}>
        <div className="space-y-5">
          {r.objections.map((o) => (
            <div key={o.key}>
              <div className={sub}>{o.heading}</div>
              <p className={cn(para, "mt-0.5")}>{o.text} <Source s={o.source} /></p>
              <p className={cn(para, "mt-1")}>{o.response}</p>
              <p className="mt-1 text-[12.5px] text-muted-foreground">Raised by <Accounts list={o.accounts} />.</p>
            </div>
          ))}
        </div>
      </Section>

      <Section title={T.competition} empty={!r.competition.length}>
        <ul className="space-y-2">
          {r.competition.map((c) => (
            <li key={c.name} className={para}>
              {c.text} <span className="text-[12.5px] text-muted-foreground">Mentioned by <Accounts list={c.accounts} />.</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section title={T.commitments} empty={!r.commitments.by_you.length && !r.commitments.to_you.length}>
        <p className="mb-3 text-[12.5px] text-muted-foreground">Commitments made in the last 30 days that are still open, overdue first.</p>
        <div className="space-y-5">
          <Commitments title="Owed by you" items={r.commitments.by_you} />
          <Commitments title="Owed to you" items={r.commitments.to_you} />
        </div>
      </Section>

      <Section title={T.relationships} empty={!r.relationships.active.length && !r.relationships.quiet.length}>
        <div className="space-y-5">
          <Contacts title="Most active contacts" rows={r.relationships.active} />
          <Contacts title="Contacts gone quiet" rows={r.relationships.quiet} />
        </div>
      </Section>

      <Section title={T.actions} empty={!r.actions.length}>
        <ol className="space-y-2.5">
          {r.actions.map((a, i) => (
            <li key={i} className={cn(para, "flex gap-3")}>
              <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{i + 1}.</span>
              <span className="min-w-0">
                <span className="font-medium">{a.text}</span> {a.reason}
                {a.account && <span className="text-[12.5px] text-muted-foreground"> <AccountLink a={a.account} /></span>}
              </span>
            </li>
          ))}
        </ol>
      </Section>
    </>
  );
}

export default function IntelligenceReportPage() {
  const { id } = useParams<{ id?: string }>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const [data, setData] = useState<ReportResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const job = params.get("job");

  useEffect(() => {
    if (!token || !workspaceId) return;
    let live = true;
    const headers = { Authorization: `Bearer ${token}` };
    fetch(`${apiUrl}${reportPath(workspaceId, { id, job })}`, { headers })
      .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
      .then((d: ReportResponse) => {
        if (!live) return;
        setData(d);
        // Opened: Backfill done leaves the top bar.
        fetch(`${apiUrl}/api/reports/seen`, {
          method: "POST", headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ workspaceId, job_id: d.job_id }),
        }).catch(() => {});
      })
      .catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [token, workspaceId, id, job]);

  if (failed) {
    return (
      <div className="mx-auto max-w-[760px] px-6 pt-16">
        <p className="text-[14px] text-foreground">No report here yet. It's ready when your backfill finishes.</p>
        <button onClick={() => navigate("/")} className="mt-4 text-[12.5px] text-muted-foreground underline underline-offset-4 hover:text-foreground">Back to Home</button>
      </div>
    );
  }
  if (!data) {
    return <div className="flex h-full items-center justify-center bg-background"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>;
  }
  const r = data.report;
  return (
    <div className="relative h-full overflow-y-auto bg-background">
      <style>{PRINT_CSS}</style>
      <div className="intel-report-chrome no-print sticky top-0 z-10 flex items-center justify-between gap-3 bg-background/85 px-5 py-3.5 backdrop-blur">
        <button onClick={() => navigate(-1)} aria-label="Back" title="Back"
          className="flex h-[30px] w-[34px] items-center justify-center rounded-full border border-border bg-background text-muted-foreground transition-colors hover:text-foreground">
          <ArrowLeft className="h-[14px] w-[14px]" strokeWidth={1.75} />
        </button>
        <button onClick={() => window.print()}
          className="inline-flex h-[30px] items-center gap-1.5 rounded-full bg-foreground px-3.5 text-[12.5px] font-medium text-background transition-opacity hover:opacity-90">
          <Download className="h-[13px] w-[13px]" strokeWidth={2} aria-hidden />Download PDF
        </button>
      </div>
      <article className="intel-report mx-auto max-w-[760px] px-6 pb-28 pt-4">
        <h1 className="font-serif text-[30px] leading-[1.15] tracking-tight text-foreground">{r.title ?? REPORT_TITLE}</h1>
        <div className="mt-3 space-y-0.5 text-[13.5px] text-muted-foreground">
          <div>{reportHeader(r).period}</div>
          <div>{reportHeader(r).coverage}</div>
          <div className="inline-flex items-center gap-1 pt-1 text-[12px]"><Lock className="h-3 w-3" aria-hidden />Private to you</div>
        </div>
        <Body r={r} />
      </article>
    </div>
  );
}
