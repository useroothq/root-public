import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BarChart3, Calendar, Clock3, FileText, Lock, Plus, UserRound, Type, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { OwnerAvatar } from '@/components/pipeline/DealBits';
import { DataTable, type Column } from '@/components/ui/data-table';
import { useTopBarCrumbs } from '@/components/shell/topBar';
import { useDashboards, useSetDashboardVisibility, type Dashboard } from '@/hooks/useDashboards';
import { useAuth } from '@/contexts/AuthContext';
import { inScope, kindOf, scopeOf, type ArtifactKind } from '@/lib/artifactScope';
import { useWorkspaceDocs } from '@/components/docs/api';
import { pageHref, reportDocs } from '@/lib/pageLinks';

/** What to paste into a connected AI to make or edit one (GET-1324: a dashboard or a report). */
export const dashboardInstructions = (title?: string, id?: string, kind: ArtifactKind = 'dashboard') => {
  const what = kind === 'report' ? 'report' : 'dashboard';
  const shape = kind === 'report'
    ? 'A report answers one question: an ownable-headline that states the finding, a row of ownable-stat tiles, then the charts or tables behind it.'
    : 'A dashboard is a live grid of ownable-tile blocks: number tiles first, then charts, then tables.';
  return `Use my connected Root workspace. ${id ? `Read artifact ${id} (${title}), then update it using its current version.` : `Create a ${what} for my company with kind "${what}".`} First call dashboards with action runtime and follow it, then inspect records with no arguments. ${shape} Use the built-in ownable-grid, ownable-tile and ownable-stat blocks and ownable.chart for every chart, with live data through ownable.aggregate and ownable.query. Short tile titles. No hero, subtitle, decorative icons or explanatory paragraphs. Declare the object keys in data_sources. Never embed credentials or private data. ${id ? '' : 'Ask me whether it is just for me (visibility private) or for the whole workspace. '}Save it with the dashboards tool so it appears in Artifacts → ${kind === 'report' ? 'Reports' : 'Dashboards'}.`;
};
export async function copyDashboardInstructions(title?: string, id?: string, kind: ArtifactKind = 'dashboard') {
  try { await navigator.clipboard.writeText(dashboardInstructions(title,id,kind)); toast.success('Instructions copied. Paste them into your connected AI.'); }
  catch { toast.error('Clipboard unavailable. Connect your AI and ask it to use the dashboards tool.'); }
}
const date = (value: string) => new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'}).format(new Date(value));
/** Who sees it: the maker switches it in place (GET-1253); everyone else reads it. */
function SharedCell({d,mine}:{d:Dashboard;mine:boolean}) {
  const setVisibility = useSetDashboardVisibility();
  const cache = useQueryClient();
  const [busy,setBusy] = useState(false);
  const priv = d.visibility === 'private';
  const label = <>{priv ? <Lock className="size-3.5"/> : <Users className="size-3.5"/>}{priv ? 'Only me' : 'Workspace'}</>;
  if (!mine) return <span className="flex items-center gap-1.5 text-ink-2">{label}</span>;
  async function flip(e: React.MouseEvent) {
    e.stopPropagation(); setBusy(true);
    try { await setVisibility(d.id, priv ? 'workspace' : 'private'); await cache.invalidateQueries({queryKey:['dashboards']}); toast.success(priv ? 'Shared with the workspace.' : 'Now only you can see it.'); }
    catch (err) { toast.error((err as Error).message); }
    finally { setBusy(false); }
  }
  return <button type="button" disabled={busy} onClick={flip} title={priv ? 'Share with the workspace' : 'Make it private'}
    className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 -ml-1.5 text-ink-2 hover:bg-hover hover:text-foreground disabled:opacity-60">{label}</button>;
}
/** A report an agent or workflow wrote as a page (win/loss, pipeline, forecast) opens in the report view (GET-1386). */
type Row = Dashboard & { href?: string };
const hrefOf = (d: Row) => d.href ?? `/dashboards/${d.id}`;
const columns = (me: string | undefined, kind: ArtifactKind): Column<Row>[] => [
  {key:'title',header:kind === 'report' ? 'Report' : 'Dashboard',icon:Type,width:'34%',cell:d => <Link className="block truncate font-medium text-foreground" onClick={e=>e.stopPropagation()} to={hrefOf(d)}>{d.title}</Link>},
  {key:'shared',header:'Shared',icon:Users,width:'14%',cell:d => <SharedCell d={d} mine={!!me && d.created_by === me}/>},
  {key:'owner',header:'Owner',icon:UserRound,width:'18%',cell:d => d.owner?.name ? <span className="flex min-w-0 max-w-[180px] items-center gap-2" title={d.owner.name}><OwnerAvatar name={d.owner.name}/><span className="truncate text-ink-2">{d.owner.name}</span></span> : <span className="text-muted-foreground">—</span>},
  {key:'updated',header:'Updated',icon:Clock3,width:'18%',cell:d => <span title={new Date(d.updated_at).toLocaleString()}>{date(d.updated_at)}</span>},
  {key:'created',header:'Created',icon:Calendar,width:'16%',cell:d => <span className="text-muted-foreground">{date(d.created_at)}</span>},
];
export default function Dashboards({kind = 'dashboard'}: {kind?: ArtifactKind}) {
  const list = useDashboards();
  const navigate = useNavigate();
  const search = '';
  useTopBarCrumbs([{label:'Artifacts'}]);
  const {userData} = useAuth();
  const noun = kind === 'report' ? 'report' : 'dashboard';
  const me = userData?.user?.id;
  // Private / Workspace (GET-1253): the switch in the Artifacts bar.
  const scope = scopeOf(useSearchParams()[0].get('scope'));
  // Reports are also the ones agents and workflows wrote as documents (GET-1386): Win/loss, Pipeline,
  // Forecast. Pages hold everything else. They are the workspace's, like a shared report.
  const docs = useWorkspaceDocs(['report', 'account_summary'], { enabled: kind === 'report' });
  const written: Row[] = kind === 'report' ? reportDocs(docs.data).map(d => ({ id: d.id, title: d.title || 'Report', description: d.headline ?? '', source: '', data_sources: [],
    created_by: d.author?.id ?? null, owner: d.author ? { id: d.author.id, name: d.author.name, profile_picture_url: d.author.avatar ?? null } : null, version: d.version, created_at: d.created_at, updated_at: d.updated_at ?? d.created_at, visibility: 'workspace', kind: 'report', href: pageHref(d.id) })) : [];
  const mine: Row[] = [...(list.data ?? []).filter(d => kindOf(d) === kind), ...written]
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  const rows = mine.filter(d => inScope(scope, d.visibility === 'private')).filter(d => `${d.title} ${d.description} ${d.owner?.name ?? ''}`.toLowerCase().includes(search.toLowerCase()));
  return <div className="flex min-h-full flex-col">
    {/* No count, search or New here (GET-1334): the agent makes these, and the tab reads like Pages. */}
    {/* A plan without dashboards still lists the written reports. */}
    {list.isError && !(kind === 'report' && written.length) ? <div role="alert" className="p-8 text-sm text-muted-foreground">{list.error.message}<button className="ml-3 underline" onClick={()=>list.refetch()}>Try again</button></div>
      : <DataTable columns={columns(me,kind)} rows={rows} rowKey={d=>d.id} onRowClick={d=>navigate(hrefOf(d))} loading={list.isLoading} grid minWidth={680} aria-label={kind === 'report' ? 'Reports' : 'Dashboards'} empty={
        <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-16 text-center">
          <span className="mb-4 flex size-12 items-center justify-center rounded-xl border border-hairline bg-muted/30">{kind === 'report' ? <FileText className="size-5 text-[#8b6bb1]"/> : <BarChart3 className="size-5 text-[#8b6bb1]"/>}</span>
          <h2 className="mb-2 text-sm font-medium text-foreground">{search ? `No matching ${noun}s` : kind === 'report' ? 'Answers worth keeping' : 'Your company, your perspective'}</h2>
          <p className="text-[13px] leading-relaxed text-muted-foreground">{search ? 'Try another name or clear your search.' : kind === 'report' ? 'Ask your connected AI a question about your company and have it save the answer as a report.' : 'Ask your connected AI to build a dashboard from your company data. It will appear here, ready to open.'}</p>
          {!search && <Button size="sm" onClick={()=>copyDashboardInstructions(undefined,undefined,kind)} className="mt-5 bg-[#171717] text-white hover:bg-[#303030] active:bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/25 focus-visible:ring-offset-2"><Plus className="size-3.5"/>New {noun}</Button>}
        </div>}/>
    }
  </div>;
}
