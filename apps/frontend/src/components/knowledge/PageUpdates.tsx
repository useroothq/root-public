// How a Wiki page changes (GET-1184): Live (a workflow keeps it current), Live (off), Added to by a
// workflow, or Manual. The Updates column and the open page's header both show it; a click opens the
// workflow behind it.
import { Link } from 'react-router-dom';
import { when } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { PageWriter } from '@/lib/knowledge';
import { updatesOf } from '@/lib/pageUpdates';

/** The hover text: which workflow, on what, when it last ran. Pure. */
export function updatesTitle(writers: PageWriter[] | undefined): string | undefined {
  const ws = writers ?? [];
  if (!ws.length) return 'Only people and agents change this page.';
  return ws.map(w => `${w.name}${w.enabled ? '' : ' (off)'}${w.on.length ? `: on ${w.on.join(', ')}` : ''}${w.last_run_at ? `, last ran ${when(w.last_run_at)}` : ''}`).join('\n');
}

export function PageUpdates({ writers, compact = false, withRun = false, className }: { writers: PageWriter[] | undefined; compact?: boolean; withRun?: boolean; className?: string }) {
  const u = updatesOf(writers);
  const dot = <span aria-hidden className={cn('relative inline-flex h-2 w-2 shrink-0 rounded-full',
    u.state === 'live' ? 'bg-emerald-500' : u.state === 'adds' ? 'bg-sky-500' : 'bg-muted-foreground/30')}>
    {u.state === 'live' && <span className="absolute inset-0 animate-ping rounded-full bg-emerald-500/50 motion-reduce:hidden" />}
  </span>;
  const body = <>
    {u.state !== 'manual' && dot}
    <span className={cn('shrink-0', u.state === 'live' ? 'font-medium text-foreground' : u.state === 'manual' ? 'text-muted-foreground/60' : 'text-muted-foreground')}>{u.label}</span>
    {!compact && u.detail && <span className="min-w-0 truncate text-muted-foreground">· {u.detail}</span>}
    {withRun && u.lastRun && <span className="hidden shrink-0 text-muted-foreground/70 md:inline">· updated {when(u.lastRun)}</span>}
  </>;
  const cls = cn('inline-flex min-w-0 items-center gap-1.5 text-[12.5px]', className);
  if (!u.href) return <span title={updatesTitle(writers)} className={cls}>{body}</span>;
  return <Link to={u.href} title={updatesTitle(writers)} aria-label={`${u.label}${u.detail ? `, on ${u.detail}` : ''}: open the play`} onClick={e => e.stopPropagation()}
    className={cn(cls, '-mx-1.5 rounded-md px-1.5 py-1 transition-colors hover:bg-hover')}>{body}</Link>;
}
