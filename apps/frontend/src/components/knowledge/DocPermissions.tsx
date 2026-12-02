// Permissions on a document (GET-1182): who can open it, as faces. The Documents list and the open
// document show the people with access as a stack of profile photos; clicking it opens the picker,
// where an operator chooses Only me, Specific people (workspace members and teams), Operators or
// Everyone. The API decides who can actually read (core contextFileReaders); readersOf mirrors it
// (lib/knowledge readersOf) so the picker can show who a choice reaches before it's saved.
import { useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { UserAvatar } from '@/components/ui/character-avatar';
import { TEAMS, VISIBILITY_LABEL, readersOf, type ContextVisibility, type DocPerson } from '@/lib/knowledge';
import { cn } from '@/lib/utils';

/** One person's profile photo, or their character when there is none (GET-1206). */
export function PersonPhoto({ person, size = 20, ring = false }: { person: DocPerson; size?: number; ring?: boolean }) {
  return <UserAvatar id={person.id} name={person.name} src={person.avatar} size={size} ring={ring} />;
}

/** Overlapping photos, the first `max`, then +N. */
export function PeopleStack({ people, max = 4, size = 20 }: { people: DocPerson[]; max?: number; size?: number }) {
  const shown = people.slice(0, max), more = people.length - shown.length;
  return <span className="inline-flex items-center">
    {shown.map((p, i) => <span key={p.id} className={cn(i > 0 && '-ml-1.5')}><PersonPhoto person={p} size={size} ring /></span>)}
    {more > 0 && <span style={{ height: size, minWidth: size }} className="-ml-1.5 inline-flex items-center justify-center rounded-full bg-muted px-1 text-[10px] font-medium tabular-nums text-muted-foreground shadow-[0_0_0_2px_hsl(var(--background))]">+{more}</span>}
  </span>;
}

/** The Permissions cell: faces plus the setting in words; a button when the viewer may change it. */
export function PermissionsButton({ people, label, onClick, className }: { people: DocPerson[]; label: string; onClick?: () => void; className?: string }) {
  const names = people.map(p => p.name).join(', ');
  const inner = <>
    {people.length > 0 && <PeopleStack people={people} />}
    <span className="min-w-0 truncate">{label}</span>
  </>;
  if (!onClick) return <span title={names} className={cn('inline-flex min-w-0 items-center gap-2 text-[12.5px] text-muted-foreground', className)}>{inner}</span>;
  return <button type="button" onClick={onClick} title={names ? `Can open it: ${names}` : undefined} aria-label={`Permissions: ${label}`}
    className={cn('-mx-1.5 inline-flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-[12.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground', className)}>{inner}</button>;
}

export type PermissionsDraft = { audience: ContextVisibility; sharedUsers: string[]; sharedRoles: string[] };

/** The picker: the four settings, then for Specific people the teams and a searchable member list. */
export function PermissionsPicker({ value, onChange, members, creatorId, admin }: {
  value: PermissionsDraft; onChange: (next: PermissionsDraft) => void; members: DocPerson[]; creatorId: string | null; admin: boolean;
}) {
  const [q, setQ] = useState('');
  const options = admin ? (['boxes', 'people', 'operators', 'workspace'] as const) : (['boxes', 'people', 'workspace'] as const);
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase();
    return members.filter(m => !n || m.name.toLowerCase().includes(n));
  }, [members, q]);
  const reach = readersOf({ visibility: value.audience, created_by: creatorId, shared_user_ids: value.sharedUsers, shared_roles: value.sharedRoles }, members);
  const toggle = (list: string[], v: string) => list.includes(v) ? list.filter(x => x !== v) : [...list, v];

  return <div className="space-y-3 text-[12.5px]">
    <div role="radiogroup" aria-label="Who can open it" className="grid grid-cols-2 gap-1 rounded-xl bg-muted/60 p-1 sm:grid-cols-4">
      {options.map(v => <button key={v} type="button" role="radio" aria-checked={value.audience === v} onClick={() => onChange({ ...value, audience: v })}
        className={cn('rounded-lg px-2.5 py-1.5 text-[12.5px] transition-colors', value.audience === v ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground')}>{VISIBILITY_LABEL[v]}</button>)}
    </div>

    {value.audience === 'people' && <div className="space-y-2.5">
      <div className="flex flex-wrap gap-1.5">{TEAMS.map(t => { const on = value.sharedRoles.includes(t.value); return <button key={t.value} type="button" aria-pressed={on}
        onClick={() => onChange({ ...value, sharedRoles: toggle(value.sharedRoles, t.value) })}
        className={cn('rounded-full border px-2.5 py-0.5 text-[12px] transition-colors', on ? 'border-foreground/40 bg-muted font-medium text-foreground' : 'border-border/70 text-muted-foreground hover:text-foreground')}>{t.label}</button>; })}</div>
      <div className="rounded-xl border border-border/70">
        <label className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
          <Search className="h-3.5 w-3.5 text-muted-foreground/70" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a person" aria-label="Find a person"
            className="w-full bg-transparent text-[12.5px] outline-none placeholder:text-muted-foreground/60" />
        </label>
        <div className="max-h-56 overflow-y-auto p-1">
          {shown.map(m => {
            const always = m.id === creatorId || !!m.admin;
            const on = value.sharedUsers.includes(m.id);
            return <button key={m.id} type="button" role="checkbox" aria-checked={on || always} disabled={always}
              onClick={() => onChange({ ...value, sharedUsers: toggle(value.sharedUsers, m.id) })}
              className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted disabled:hover:bg-transparent">
              <PersonPhoto person={m} size={24} />
              <span className="min-w-0 flex-1 truncate text-foreground">{m.name}</span>
              {always && <span className="text-[11px] text-muted-foreground/70">{m.id === creatorId ? 'Creator' : 'Admin'}</span>}
              <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded border', on || always ? 'border-foreground bg-foreground text-background' : 'border-border', always && 'opacity-40')}>
                {(on || always) && <Check className="h-3 w-3" strokeWidth={3} />}
              </span>
            </button>;
          })}
          {!shown.length && <p className="px-2 py-3 text-center text-muted-foreground/70">No one by that name.</p>}
        </div>
      </div>
    </div>}

    <div className="flex items-center gap-2 text-[12px] text-muted-foreground">
      {reach.length > 0 && <PeopleStack people={reach} max={6} size={18} />}
      <span>{reach.length === 1 ? '1 person can open it' : `${reach.length} people can open it`}</span>
    </div>
  </div>;
}
