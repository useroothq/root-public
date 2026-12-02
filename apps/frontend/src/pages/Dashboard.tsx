// One dashboard or report, open (GET-1324, GET-1327). Part of the page, full width: the toolbar row
// carries its name, the ··· menu, copy link and Download; the row under it the Filter (a period the
// artifact reads as ownable.filters) and when its numbers were loaded. The tiles sit on the page.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Check, Download, FileText, History, LineChart, Link2, ListFilter, Lock, MoreHorizontal, Pencil, Users } from 'lucide-react';
import { toast } from 'sonner';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useDashboard, useDashboardApi, useSetDashboardVisibility, type Dashboard as DashboardData } from '@/hooks/useDashboards';
import { useTopBarCrumbs } from '@/components/shell/topBar';
import { useAuth } from '@/contexts/AuthContext';
import { dashboardDataRequest, dashboardDocument, dashboardTheme } from '@/lib/dashboardRuntime';
import { useTheme } from '@/contexts/ThemeContext';
import { PERIODS, artifactFilters, kindOf, loadedLabel, periodOf, type ArtifactPeriod } from '@/lib/artifactScope';
import { PageToolbar } from '@/components/ui/page-top-bar';
import { cn } from '@/lib/utils';
import { copyDashboardInstructions } from './Dashboards';

function DashboardFrame({dashboard,refresh,snapshot,filters,onError,onSnapshot}:{dashboard:DashboardData;refresh:number;snapshot:number;filters:{period:string;since:string|null};onError:(message:string)=>void;onSnapshot:(html:string)=>void}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height,setHeight] = useState(680);
  const {read} = useDashboardApi();
  // The app's theme (GET-1384): baked into the frame when it loads, then sent on every change.
  const theme = dashboardTheme(useTheme().theme);
  const themeAtLoad = useRef(theme);
  themeAtLoad.current = theme;
  const channel = useMemo(()=>crypto.randomUUID(),[dashboard.id,dashboard.version,refresh,filters.period]);
  const doc = useMemo(()=>dashboardDocument(dashboard.html ?? '',channel,filters,themeAtLoad.current),[dashboard.html,channel]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(()=>{
    const controller = new AbortController();
    let requests = 0;
    let inFlight = 0;
    const seen = new Set<string>();
    const listener = async (event:MessageEvent) => {
      const message = event.data;
      if (event.source !== frame.current?.contentWindow || message?.channel !== channel) return;
      if (message.kind === 'resize') {
        if (Number.isFinite(message.height)) setHeight(Math.min(20000,Math.max(320,Math.ceil(message.height))));
        return;
      }
      if (message.kind === 'snapshot') { if (typeof message.html === 'string') onSnapshot(message.html); return; }
      if (message.kind === 'error') { onError(String(message.message).slice(0,500)); return; }
      if (message.kind !== 'request' || typeof message.id !== 'string' || message.id.length > 30 || seen.has(message.id)) return;
      if (++requests > 100) return;
      seen.add(message.id);
      let data:unknown;
      let error:string|undefined;
      let counted = false;
      try {
        if (inFlight >= 8) throw new Error('Too many simultaneous requests.');
        inFlight++; counted = true;
        const {path,body} = dashboardDataRequest(message.method,message.args ?? {},dashboard.data_sources);
        data = await read(path,controller.signal,body);
      } catch(e) {
        if (controller.signal.aborted) return;
        error = e instanceof Error ? e.message : 'Could not load data.';
        onError(error);
      } finally { if (counted) inFlight--; }
      if (!controller.signal.aborted) frame.current?.contentWindow?.postMessage({channel,kind:'response',id:message.id,data,error},'*');
    };
    window.addEventListener('message',listener);
    return ()=>{controller.abort();window.removeEventListener('message',listener);};
  },[channel,dashboard.data_sources,read,onError,onSnapshot]);
  useEffect(()=>{ frame.current?.contentWindow?.postMessage({channel,kind:'theme',theme},'*'); },[theme,channel]);
  useEffect(()=>{ if (snapshot) frame.current?.contentWindow?.postMessage({channel,kind:'snapshot-request'},'*'); },[snapshot,channel]);
  return <iframe ref={frame} key={channel} title={dashboard.title} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={doc} onLoad={()=>frame.current?.contentWindow?.postMessage({channel,kind:'initialize'},'*')} style={{height}} className="block w-full shrink-0 border-0 bg-background"/>;
}

const iconBtn = 'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30';

export default function Dashboard() {
  const {id=''} = useParams();
  const detail = useDashboard(id);
  const cache = useQueryClient();
  const setVisibility = useSetDashboardVisibility();
  const {userData} = useAuth();
  const [refresh,setRefresh] = useState(0);
  const [snapshot,setSnapshot] = useState(0);
  const [error,setError] = useState('');
  const [loadedAt,setLoadedAt] = useState(()=>Date.now());
  const [now,setNow] = useState(()=>Date.now());
  const [params,setParams] = useSearchParams();
  const period = periodOf(params.get('period'));
  const filters = useMemo(()=>artifactFilters(period,Date.now()),[period]);
  const setPeriod = (p: ArtifactPeriod) => { setParams(prev => { const n = new URLSearchParams(prev); if (p === 'all') n.delete('period'); else n.set('period', p); return n; }, {replace:true}); setLoadedAt(Date.now()); setNow(Date.now()); };
  const onError = useMemo(()=>(message:string)=>setError(message),[]);
  const d = detail.data;
  const kind = d ? kindOf(d) : 'dashboard';
  const onSnapshot = useMemo(()=>(html:string)=>{
    const url = URL.createObjectURL(new Blob([html],{type:'text/html'}));
    const a = document.createElement('a');
    a.href = url; a.download = `${(d?.title ?? 'artifact').replace(/[^\w\- ]+/g,'').trim() || 'artifact'}.html`;
    a.click(); setTimeout(()=>URL.revokeObjectURL(url),1000);
  },[d?.title]);
  useEffect(()=>{setError('');setLoadedAt(Date.now());},[id,d?.version]);
  useEffect(()=>{const t = setInterval(()=>setNow(Date.now()),30_000);return ()=>clearInterval(t);},[]);
  useTopBarCrumbs([{label:'Artifacts',href:kind === 'report' ? '/artifacts?tab=reports' : '/artifacts'},{label:d?.title ?? (kind === 'report' ? 'Report' : 'Dashboard')}]);
  const reload = async () => {setError('');await detail.refetch();setRefresh(x=>x+1);setLoadedAt(Date.now());setNow(Date.now());};
  if (detail.isLoading) return <div className="p-8 text-sm text-muted-foreground">Loading…</div>;
  if (detail.isError || !d) return <div className="p-8 text-sm"><p role="alert" className="mb-4 text-muted-foreground">{detail.error?.message ?? 'Unavailable.'}</p><Link className="underline" to="/artifacts">Back to Artifacts</Link></div>;
  const mine = !!userData?.user?.id && d.created_by === userData.user.id;
  const priv = d.visibility === 'private';
  const Icon = kind === 'report' ? FileText : LineChart;
  const copyLink = async () => { try { await navigator.clipboard.writeText(window.location.href); toast.success('Link copied.'); } catch { toast.error('Clipboard unavailable.'); } };
  const flip = async () => {
    try { await setVisibility(d.id, priv ? 'workspace' : 'private'); await cache.invalidateQueries({queryKey:['dashboard']}); await cache.invalidateQueries({queryKey:['dashboards']}); toast.success(priv ? 'Shared with the workspace.' : 'Now only you can see it.'); }
    catch (err) { toast.error((err as Error).message); }
  };
  const label = PERIODS.find(p => p.value === period)?.label ?? 'All time';
  return <div className="flex min-h-full flex-col bg-background">
    <PageToolbar className="h-12 flex-nowrap py-0">
      <Icon className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7}/>
      <h1 className="min-w-0 truncate text-[13.5px] font-medium text-foreground">{d.title}</h1>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><button aria-label="More" className={cn(iconBtn,'px-1.5')}><MoreHorizontal className="size-4"/></button></DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[220px]">
          <DropdownMenuItem onSelect={()=>copyDashboardInstructions(d.title,d.id,kind)}><Pencil className="size-3.5"/>Edit with your AI</DropdownMenuItem>
          {mine && <DropdownMenuItem onSelect={flip}>{priv ? <Users className="size-3.5"/> : <Lock className="size-3.5"/>}{priv ? 'Share with workspace' : 'Make private'}</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
      {priv && <Lock className="size-3.5 shrink-0 text-muted-foreground/60" aria-label="Only you"/>}
      <span className="flex-1"/>
      <button onClick={copyLink} aria-label="Copy link" title="Copy link" className={cn(iconBtn,'px-1.5')}><Link2 className="size-4"/></button>
      <button onClick={()=>setSnapshot(x=>x+1)} className="inline-flex h-7 items-center gap-1.5 rounded-md border border-hairline bg-card px-2.5 text-[12.5px] text-foreground transition-colors hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"><Download className="size-3.5"/>Download</button>
    </PageToolbar>
    <PageToolbar className="h-11 flex-nowrap py-0">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button className={cn(iconBtn,'-ml-1', period !== 'all' && 'bg-hover text-foreground')}><ListFilter className="size-3.5"/>{period === 'all' ? 'Filter' : label}</button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-[180px]">
          {PERIODS.map(p => <DropdownMenuItem key={p.value} onSelect={()=>setPeriod(p.value)} className="justify-between">{p.label}{p.value === period && <Check className="size-3.5"/>}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="flex-1"/>
      <button onClick={reload} title="Reload data" className={iconBtn}>{loadedLabel(loadedAt,now)}<History className={cn('size-3.5',detail.isFetching && 'animate-spin')}/></button>
    </PageToolbar>
    {error && <div role="alert" className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-900"><AlertCircle className="size-4 shrink-0"/><span className="break-all">{error}</span><button className="ml-auto shrink-0 underline" onClick={()=>copyDashboardInstructions(d.title,d.id,kind)}>Copy edit instructions</button></div>}
    <DashboardFrame key={`${d.id}:${d.version}`} dashboard={d} refresh={refresh} snapshot={snapshot} filters={filters} onError={onError} onSnapshot={onSnapshot}/>
  </div>;
}
