// The run table (GET-1381): Deepline's live table at the top of a workflow's Output panel. One row per
// record the run found (a deal from the CRM), filling in as the steps finish: a spinner where a step is
// working, a check once the row is saved. For win/loss the columns are the Win/loss table's own and the
// saved rows are that table's rows; only the table shows (GET-1538). The rows and cells come from lib/workflowView's
// runTable; this only draws them.
import { useNavigate } from "react-router-dom";
import { Check, Hourglass, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useDealPages } from "@/hooks/useDealPages";
import { dealOrAccountPath } from "@/lib/dealPages";
import { LOGOS, ROW_WORD, type RunRow, type RunTable } from "@/lib/workflowView";

function Status({ row }: { row: RunRow }) {
  const title = row.note ?? ROW_WORD[row.state];
  if (row.state === "running") return <Loader2 aria-label="Running" className="size-3.5 animate-spin text-sky-600 dark:text-sky-400" />;
  if (row.state === "failed") return <span title={title} className="flex size-4 items-center justify-center rounded-full bg-risk/15"><X className="size-2.5 text-risk" strokeWidth={3} /></span>;
  if (row.state === "reading") return <span title={title}><Hourglass className="size-3.5 text-muted-foreground" strokeWidth={1.75} /></span>;
  if (row.state === "found") return <span title={title} className="block size-4 rounded-full border border-border" />;
  return (
    <span title={title} className={cn("flex size-4 items-center justify-center rounded-full", row.state === "held" ? "bg-muted" : "bg-emerald-500/15")}>
      <Check className={cn("size-2.5", row.state === "held" ? "text-muted-foreground" : "text-emerald-600 dark:text-emerald-400")} strokeWidth={3} />
    </span>
  );
}

export function WorkflowRunTable({ table, crmLogo, crmName }: { table: RunTable; crmLogo: string | null; crmName: string }) {
  const navigate = useNavigate();
  const dealPages = useDealPages();
  const logoOf = (source: string) => (source === "crm" ? crmLogo : LOGOS.root);
  return (
    <div className="flex flex-col gap-2">
      {/* Only the table (GET-1538): no title line over it, just the spinner while the deals are found. */}
      {table.finding && <span className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground"><Loader2 className="size-3 animate-spin" />Finding deals</span>}
      <div className="overflow-x-auto rounded-[10px] border border-border bg-card">
        <table className="min-w-full text-left text-[12.5px]">
          <thead>
            <tr className="border-b border-border bg-muted/40 text-muted-foreground">
              <th className="w-8 py-2 pl-3" aria-label="Status" />
              <th className="whitespace-nowrap px-3 py-2 font-normal">
                <span className="inline-flex items-center gap-1.5">{crmLogo && <img src={crmLogo} alt="" className="size-3.5 object-contain" />}Deal</span>
              </th>
              {table.columns.map(c => {
                const logo = logoOf(c.source);
                return (
                  <th key={c.key} className="whitespace-nowrap px-3 py-2 font-normal">
                    <span className="inline-flex items-center gap-1.5">
                      {/* Root's mark is dark: lightened on a dark page so it stays readable. */}
                      {logo && <img src={logo} alt="" className={cn("size-3.5 object-contain", c.source !== "crm" && "dark:invert")} />}{c.label}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {table.rows.map(r => {
              const href = r.dealId && r.accountId ? dealOrAccountPath(dealPages, r.accountId, r.dealId) : r.dealId && dealPages ? `/deals/${r.dealId}` : null;
              return (
                <tr key={r.key} title={r.note ?? undefined} className={cn("border-t border-border/60 first:border-t-0", r.state === "running" && "bg-sky-500/[0.04]")}>
                  <td className="py-2 pl-3"><Status row={r} /></td>
                  <td className="max-w-[240px] whitespace-nowrap px-3 py-2">
                    <span className="flex items-center gap-1.5">
                      {href
                        ? <a href={href} onClick={e => { e.preventDefault(); navigate(href); }} className="truncate text-foreground hover:underline">{r.name}</a>
                        : <span className="truncate text-foreground">{r.name}</span>}
                      {r.url && crmLogo && (
                        <a href={r.url} target="_blank" rel="noreferrer" title={`Open in ${crmName}`} className="flex-shrink-0 opacity-70 hover:opacity-100">
                          <img src={crmLogo} alt={`Open in ${crmName}`} className="size-3 object-contain" />
                        </a>
                      )}
                      {r.state === "edited" && <span className="flex-shrink-0 rounded-[5px] border border-border px-1 text-[10.5px] text-muted-foreground">Edited</span>}
                      {r.state === "updated" && <span className="flex-shrink-0 rounded-[5px] border border-border px-1 text-[10.5px] text-muted-foreground">Updated</span>}
                    </span>
                  </td>
                  {table.columns.map(c => {
                    const cell = r.cells[c.key];
                    return (
                      <td key={c.key} className={cn("max-w-[260px] truncate whitespace-nowrap px-3 py-2",
                        c.key === "main_reason" && r.state === "failed" ? "text-risk" : c.key === "main_reason" && r.state === "reading" ? "text-muted-foreground" : "text-ink-2")}>
                        {cell?.spin ? <Loader2 aria-label="Working" className="size-3 animate-spin text-muted-foreground" /> : cell?.text ?? ""}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {!table.rows.length && (
              <tr><td colSpan={table.columns.length + 2} className="px-3 py-3 text-muted-foreground">{table.finding ? "Looking for closed deals." : "No deals this run."}</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {table.more > 0 && <p className="text-[11.5px] text-muted-foreground">{table.more} more next run.</p>}
    </div>
  );
}
