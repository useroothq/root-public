// The Wiki, at /wiki since GET-1183 ("Documents" at /knowledge from GET-1082) (GET-875, a Settings section until then; "Context" until GET-1076): the workspace context library, open source
// since 2026-10-29 (it was Cloud's, cloud/settings). Knowledge is saved once; on Cloud a file can be
// tagged to RevBoxes, so one file serves several boxes and a box's jobs read only the files tagged to
// it. With RevBoxes off the rail (GET-1043) the rows show only who can see a file (GET-1044).
// The company repo bar on top (GET-1037) and the Intelligence group, which holds the ICP file
// (GET-1039, GET-1044), are open source too (2026-10-29). Cloud adds through the registry
// (cloud.knowledge) the pages a card opens in place (the ICP and Win/loss) and rebuilding ICP scoring,
// which needs the learned scorer turned on.
// One file can be the workspace's ICP: ICP scoring builds its scorecard from it. Built from the
// settings kit like General and Members; Settings.tsx wraps it in SectionShell. Below the library,
// each box's own instruction blocks, as before (they are edited on the box).
// Marking a file ICP (or rebuilding from it) on a workspace that scores its own accounts asks first
// (GET-878): the API answers icp_scorer_switch_required, a small dialog confirms, and the request is
// sent again with confirm_scorer_switch; Root then scores the workspace from the file.
// A row opens the file as a document (GET-895): ContextDocSheet renders its markdown and edits it in
// place; "Tags & sharing" opens the full dialog below. ?file=<id> opens a file on arrival (the box
// page links here to edit one). One file can be the About us file (GET-1036): who we are and what we
// have, read wherever the system needs to know what we sell. Like the ICP file: one, shared, admins.
// Permissions (GET-1182): who can open a file, as faces, on the list and the open file; a click opens
// the picker (DocPermissions) with the workspace's members, their photos and teams.
import { useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import { competitorPageTarget } from '@/lib/brain';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { fieldCls } from '@/components/settings/SettingsKit';
import { ContextDocPage, type DocMenuItem } from '@/components/knowledge/ContextDocSheet';
import { KnowledgeExplorer, type ExplorerFolder } from '@/components/knowledge/KnowledgeExplorer';
import { PermissionsButton, PermissionsPicker } from '@/components/knowledge/DocPermissions';
import { PageUpdates } from '@/components/knowledge/PageUpdates';
import { useTopBarCrumbs } from '@/components/shell/topBar';
import type { LivingFile } from '@/components/knowledge/LivingFilesGroup';
import { cloud } from '@/lib/cloud';
import { when } from '@/lib/format';
import { inScope, isPrivatePage, scopeOf } from '@/lib/artifactScope';
import { AGENT_PAGE_FOLDERS, agentPageFolders } from '@/lib/pageLinks';
import { useWorkspaceDocs } from '@/components/docs/api';
import { KNOWLEDGE_PATH, VISIBILITY_LABEL, pushedFolders, readersOf, knowledgeKey, knowledgeRequest, CONTEXT_KIND_LABEL, type ContextVisibility, type ContextLibraryData, type LibraryFile } from '@/lib/knowledge';

type Draft = { id: string | null; title: string; body: string; kind: 'reference' | 'instructions'; icp: boolean; about: boolean; audience: ContextVisibility; sharedUsers: string[]; sharedRoles: string[]; folder: string; boxes: string[]; document: boolean; createdBy: string | null };
const empty: Draft = { id: null, title: '', body: '', kind: 'reference', icp: false, about: false, audience: 'boxes', sharedUsers: [], sharedRoles: [], folder: '', boxes: [], document: false, createdBy: null };
const MARKED = new Set(['icp', 'about']);
const AGENT_KINDS = AGENT_PAGE_FOLDERS.map(([k]) => k);
type IcpOutcome = { status: string; signals?: number; message?: string; scorer_switched?: boolean };
type IcpReply = { icp?: IcpOutcome };
const ICP_SWITCH = 'icp_scorer_switch_required';
const ICP_NOTE: Record<string, string> = {
  created: 'ICP scoring was built from this file.',
  exists: 'Saved as the workspace ICP. Current scores stay until you rebuild ICP scoring from this file.',
  saved: 'Saved. The workspace ICP now reads this text; rebuild ICP scoring to score with it.',
  no_icp_memory: 'Saved. Add text to this file to score from it.',
  not_available: 'Saved. ICP scoring is not available on this build.',
  external_scorer: 'Saved. This workspace scores accounts with its own model.',
  translation_failed: 'Saved, but the scoring rules could not be built from this text. Try clearer criteria.',
  build_failed: 'Saved, but rebuilding ICP scoring failed. Try again.',
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** The plain outcome of marking or rebuilding, e.g. "Scoring rebuilt from this file: 20 signals". */
function icpOutcome(icp: IcpOutcome, rebuilt: boolean): string {
  if (icp.status === 'created') {
    const built = `${rebuilt || icp.scorer_switched ? 'Scoring rebuilt' : 'ICP scoring built'} from this file: ${plural(icp.signals ?? 0, 'signal')}.`;
    return icp.scorer_switched ? `Root now scores this workspace's accounts from this file. ${built}` : built;
  }
  return icp.message ?? ICP_NOTE[icp.status] ?? 'Saved.';
}

// A page Root drafted (GET-1174) starts with this mark and its "Draft by Root" line until confirmed.
const DRAFT_MARK = '<!-- root:draft -->';
const isDraftPage = (body?: string | null) => String(body ?? '').trimStart().startsWith(DRAFT_MARK);
const confirmedPage = (body: string) => body.replace(DRAFT_MARK, '').replace(/^\s*>\s*Draft[^\n]*\n+/m, '').trimStart();

export function ContextLibrary() {
  const { session, userData } = useAuth();
  const ws = userData?.workspace?.id ?? '';
  const token = session?.access_token ?? '';
  const cache = useQueryClient();
  // The open file is the URL's (?file=), so the sidebar's tree can open one from outside (GET-1082).
  const [params, setParams] = useSearchParams();
  const open = params.get('file');
  const setOpen = (id: string | null) => setParams(p => { const n = new URLSearchParams(p); if (id) n.set('file', id); else n.delete('file'); return n; });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [switchAsk, setSwitchAsk] = useState<{ text: string; confirm: () => void } | null>(null);
  const key = knowledgeKey(ws);
  const query = useQuery({ queryKey: key, enabled: !!ws && !!token, queryFn: () => knowledgeRequest<ContextLibraryData>(ws, token, '/library') });
  const { pages, learnedScoring } = cloud.knowledge ?? {};
  const living = useQuery({ queryKey: ['living-files', ws], enabled: !!ws && !!token, queryFn: () => knowledgeRequest<{ files: LivingFile[]; can_manage: boolean }>(ws, token, '/living-files') });
  const data = query.data;
  const taggable = (data?.boxes ?? []).filter(b => b.access !== 'viewer');

  /** A request to /api/context, as icpCall sends it: the body, with confirm_scorer_switch when asked. */
  const requestTo = <T,>(path: string, method: string) => (body?: unknown) => knowledgeRequest<T>(ws, token, path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
  const call = <T,>(path: string, method: string, body?: unknown) => run<T>(() => requestTo<T>(path, method)(body));
  async function run<T>(send: () => Promise<T>, onSwitch?: (text: string) => void): Promise<T | null> {
    setBusy(true); setNote(null);
    try {
      const out = await send();
      await Promise.all([cache.invalidateQueries({ queryKey: key }), cache.invalidateQueries({ queryKey: ['revbox', ws] })]);
      return out;
    } catch (e) {
      if (onSwitch && (e as { code?: string }).code === ICP_SWITCH) onSwitch((e as Error).message);
      else setNote({ text: (e as Error).message, error: true });
      return null;
    } finally { setBusy(false); }
  }
  /** Mark or rebuild: asks before Root takes over scoring from an external scorer, then retries confirmed. */
  async function icpCall<T extends IcpReply>(send: (body?: Record<string, unknown>) => Promise<T>, body: Record<string, unknown> | undefined, opts: { rebuilt?: boolean; done?: (out: T) => void } = {}, confirmed = false): Promise<boolean> {
    const out = await run<T>(() => send(confirmed ? { ...(body ?? {}), confirm_scorer_switch: true } : body),
      confirmed ? undefined : text => setSwitchAsk({ text, confirm: () => void icpCall(send, body, opts, true) }));
    if (!out) return false;
    opts.done?.(out);
    if (out.icp) setNote({ text: icpOutcome(out.icp, !!opts.rebuilt) });
    return true;
  }

  async function save() {
    if (!draft) return;
    const markedKind = draft.icp ? 'icp' : draft.about ? 'about' : null;
    const payload = { kind: markedKind ?? draft.kind, ...(markedKind ? {} : { visibility: draft.audience, ...(draft.audience === 'people' ? { shared_user_ids: draft.sharedUsers, shared_roles: draft.sharedRoles } : {}) }), revbox_ids: draft.boxes };
    await icpCall<{ file: LibraryFile } & IcpReply>(requestTo(draft.id ? `/files/${draft.id}` : '/files', draft.id ? 'PATCH' : 'POST'), payload,
      { done: out => { setDraft(null); setOpen(out.file.id); } });
  }
  const edit = (f: LibraryFile) => setDraft({ id: f.id, title: f.title, body: f.body, kind: f.kind === 'icp' || f.kind === 'about' ? 'reference' : f.kind, icp: f.kind === 'icp', about: f.kind === 'about', audience: f.visibility, sharedUsers: f.shared_user_ids ?? [], sharedRoles: f.shared_roles ?? [], folder: f.folder ?? '', boxes: f.boxes.map(b => b.id), document: !!f.document_id, createdBy: f.created_by });

  const openFile = data?.files.find(f => f.id === open);
  // The ICP lives in Intelligence, not the library (GET-1044).
  const icpFile = data?.files.find(f => f.kind === 'icp');
  const libraryFiles = (data?.files ?? []).filter(f => f.kind !== 'icp');
  const openBlock = openFile ? undefined : data?.boxes.flatMap(box => box.blocks.map(b => ({ box, b }))).find(x => x.b.id === open);
  // The file's actions, in its sheet's ⋯ menu (2026-10-28; was a row of buttons under the text).
  // "Sharing" is the full dialog (kind, sharing, tags, text); the sheet closes first so the two
  // never stack, and a save reopens it.
  const fileMenu = (f: LibraryFile): DocMenuItem[] => {
    const admin = !!data?.is_admin;
    const items: DocMenuItem[] = [];
    // Rebuilding ICP scoring is Cloud's (the learned scorer); without it the ICP file is still the ICP.
    if (admin && f.kind === 'icp' && learnedScoring) items.push({ label: 'Rebuild ICP scoring', onSelect: () => void icpCall<IcpReply>(requestTo(`/files/${f.id}/icp-rebuild`, 'POST'), undefined, { rebuilt: true }) });
    if (admin && f.kind === 'icp') items.push({ label: 'Unmark as ICP', onSelect: () => void call(`/files/${f.id}`, 'PATCH', { kind: 'reference' }) });
    if (admin && f.kind === 'about') items.push({ label: 'Unmark as About us', onSelect: () => void call(`/files/${f.id}`, 'PATCH', { kind: 'reference' }) });
    if (admin && !MARKED.has(f.kind)) items.push(
      { label: 'Mark as ICP', disabled: !!data?.icp_file_id && data.icp_file_id !== f.id, hint: data?.icp_file_id ? 'Unmark the current ICP file first.' : undefined, onSelect: () => void icpCall<IcpReply>(requestTo(`/files/${f.id}`, 'PATCH'), { kind: 'icp' }) },
      { label: 'Mark as About us', disabled: !!data?.about_file_id && data.about_file_id !== f.id, hint: data?.about_file_id ? 'Unmark the current About us file first.' : undefined, onSelect: () => void call(`/files/${f.id}`, 'PATCH', { kind: 'about' }) },
    );
    if (f.can_edit && (!MARKED.has(f.kind) || admin)) items.push({ label: 'Permissions', onSelect: () => { setOpen(null); edit(f); } });
    if (f.can_edit) items.push({ label: 'Delete', danger: true, onSelect: () => { if (window.confirm(`Delete "${f.title}" from the Wiki?`)) void call(`/files/${f.id}`, 'DELETE').then(out => { if (out !== null) setOpen(null); }); } });
    return items;
  };

  const Doc = ContextDocPage;
  const kept = living.data?.files ?? [];
  const inPlaybooks = !!openFile && (openFile.kind === 'icp' || kept.some(f => f.file_id === openFile.id));
  useTopBarCrumbs(openFile
    ? [{ label: openFile.folder ?? (inPlaybooks ? 'Playbooks' : 'Library'), href: KNOWLEDGE_PATH }, { label: openFile.title }]
    : openBlock ? [{ label: `${openBlock.box.name} instructions`, href: KNOWLEDGE_PATH }, { label: openBlock.b.title }] : [{ label: 'Artifacts', href: '/artifacts' }, { label: 'Documents' }]);
  // Artifacts > Pages (GET-1251): Private is shared with only me, Workspace is everything else.
  const scope = scopeOf(params.get('scope'));
  // The pages agents and workflows wrote (save_page, a workflow's page, GET-1379) live here too, by kind.
  const agentDocs = useWorkspaceDocs(AGENT_KINDS);
  const folders: ExplorerFolder[] = [
    ...agentPageFolders(agentDocs.data, scope),
    ...pushedFolders((data?.files ?? []).filter(f => inScope(scope, isPrivatePage(f))), data?.members),
  ];

  // A competitor page lives in the GTM Brain (GET-1409): an old link to it opens its item there.
  const competitorTarget = competitorPageTarget(openFile);
  if (competitorTarget) return <Navigate to={competitorTarget} replace />;

  return <>
    {!openFile && !openBlock && !(open && query.isLoading) && <KnowledgeExplorer ws={ws} token={token} folders={folders} manage={!!living.data?.can_manage}
      note={query.error ? { text: query.error.message, error: true } : !openFile ? note : null}
      empty="No documents yet. Ask your agent to push one."
      onPermissions={id => { const f = data?.files.find(x => x.id === id); if (f) edit(f); }} />}

    {openFile ? <Doc
      doc={{ id: openFile.id, title: openFile.title, body: openFile.body, kind: openFile.kind, linkedDocument: !!openFile.document_id, tags: openFile.boxes, hiddenBoxes: openFile.hidden_boxes, updatedAt: openFile.updated_at }}
      onClose={() => setOpen(null)} busy={busy}
      // A page Root drafted about you or your company (GET-1174) is read only once someone confirms it.
      actions={<>
        {!!openFile.writers?.length && <PageUpdates writers={openFile.writers} withRun className="mr-2 hidden sm:inline-flex" />}
        <PermissionsButton className="mr-1" people={openFile.readers ? openFile.readers.flatMap(id => data?.members?.find(m => m.id === id) ?? []) : readersOf(openFile, data?.members ?? [])}
          label={openFile.access_label ?? VISIBILITY_LABEL[openFile.visibility]} onClick={openFile.can_edit && (!MARKED.has(openFile.kind) || data?.is_admin) ? () => { setOpen(null); edit(openFile); } : undefined} />
        {isDraftPage(openFile.body) && openFile.can_edit && <Button size="sm" disabled={busy}
          onClick={() => void call(`/files/${openFile.id}`, 'PATCH', { body: confirmedPage(openFile.body), changelog: 'Confirmed' })}>Looks right</Button>}
      </>}
      // The ICP and About us files are admin-only to edit, even for their creator (the API enforces it too).
      menu={fileMenu(openFile)}
      note={note}
      about={(openFile.kind === 'icp' || openFile.kind === 'about' || openFile.document_id) && <div className="space-y-2">
        {openFile.kind === 'icp' && <p>This is the workspace ICP: agents and ICP scoring read it. Rebuilding replaces the scoring rules; existing scores update as accounts change. As deals close, Root writes what predicts a win at the end, between its markers; the rest is yours.</p>}
        {openFile.kind === 'about' && <p>This is the workspace About us: who you are and what you have. Root reads it to tell a feature request from something you already offer, a competitor from a tool in their stack, and to write insights about your company.</p>}
        {openFile.document_id && <p>This file is a linked document. Edit its text in the document itself.</p>}
      </div>}
    /> : <Doc
      doc={openBlock ? { id: openBlock.b.id, title: openBlock.b.title, body: openBlock.b.body, kind: 'block', source: openBlock.box.name } : null}
      onClose={() => setOpen(null)}
      actions={openBlock && <Button asChild size="sm" variant="outline"><Link to={`/revboxes/${openBlock.box.id}`}>Open RevBox<ArrowUpRight /></Link></Button>}
      about={openBlock && 'Instruction blocks belong to their RevBox and are edited there.'}
    />}

    <Dialog open={!!draft} onOpenChange={o => { if (!o) setDraft(null); }}>
      <DialogContent className="max-h-[85vh] gap-0 overflow-y-auto sm:max-w-[560px]">
        <DialogHeader><DialogTitle className="text-[16px] font-medium">Permissions</DialogTitle>
          {draft?.title && <DialogDescription className="mt-0.5 truncate text-[12.5px]">{draft.title}</DialogDescription>}
          </DialogHeader>
        {draft && <div className="mt-4 space-y-4">
          {draft.id && !draft.folder && <fieldset className="text-[12px]"><legend className="mb-1.5">Kind</legend><div className="flex flex-wrap gap-1.5">
            {(['reference', 'instructions'] as const).map(k => <button key={k} type="button" aria-pressed={!draft.icp && !draft.about && draft.kind === k} onClick={() => setDraft({ ...draft, kind: k, icp: false, about: false })} className={cn('rounded-lg border px-2.5 py-1 text-[12px]', !draft.icp && !draft.about && draft.kind === k ? 'border-foreground/40 bg-muted font-medium' : 'border-border/70 text-muted-foreground')}>{CONTEXT_KIND_LABEL[k]}</button>)}
            {(data?.is_admin || draft.icp) && <button type="button" aria-pressed={draft.icp} disabled={!data?.is_admin || (!!data?.icp_file_id && data.icp_file_id !== draft.id)} onClick={() => setDraft({ ...draft, icp: !draft.icp, about: false })} className={cn('rounded-lg border px-2.5 py-1 text-[12px] disabled:opacity-50', draft.icp ? 'border-foreground/40 bg-muted font-medium' : 'border-border/70 text-muted-foreground')}>ICP</button>}
            {(data?.is_admin || draft.about) && <button type="button" aria-pressed={draft.about} disabled={!data?.is_admin || (!!data?.about_file_id && data.about_file_id !== draft.id)} onClick={() => setDraft({ ...draft, about: !draft.about, icp: false })} className={cn('rounded-lg border px-2.5 py-1 text-[12px] disabled:opacity-50', draft.about ? 'border-foreground/40 bg-muted font-medium' : 'border-border/70 text-muted-foreground')}>About us</button>}
          </div>{draft.icp && <p className="mt-1.5 text-[11.5px] text-muted-foreground/80">The workspace ICP: shared with everyone, and ICP scoring builds its rules from it.</p>}
          {draft.about && <p className="mt-1.5 text-[11.5px] text-muted-foreground/80">Who you are and what you have: shared with everyone, and read wherever Root needs to know what you sell.</p>}</fieldset>}
          {!draft.icp && !draft.about && <PermissionsPicker admin={!!data?.is_admin} members={data?.members ?? []} creatorId={draft.createdBy}
            value={{ audience: draft.audience, sharedUsers: draft.sharedUsers, sharedRoles: draft.sharedRoles }}
            onChange={v => setDraft({ ...draft, ...v })} />}
          {/* Box tags only where a workspace still has RevBoxes (GET-1044). */}
          {taggable.length > 0 && <fieldset className="text-[12px]"><legend className="mb-1.5">Tagged to</legend>
            <div className="max-h-40 space-y-0.5 overflow-y-auto rounded-xl border border-border/70 p-1">{taggable.map(b => <label key={b.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted"><input type="checkbox" checked={draft.boxes.includes(b.id)} onChange={e => setDraft({ ...draft, boxes: e.target.checked ? [...draft.boxes, b.id] : draft.boxes.filter(x => x !== b.id) })} /><span className="flex-1 truncate">{b.name}</span>{!b.shared && <span className="text-[10.5px] text-muted-foreground">Private</span>}</label>)}</div>
          </fieldset>}
          <div className="flex justify-end gap-2 pt-1"><Button variant="ghost" onClick={() => setDraft(null)}>Cancel</Button><Button disabled={busy || !draft.title.trim() || (!draft.id && !draft.folder.trim()) || (draft.audience === 'people' && !draft.sharedUsers.length && !draft.sharedRoles.length)} onClick={() => void save()}>Save</Button></div>
        </div>}
      </DialogContent>
    </Dialog>

    <Dialog open={!!switchAsk} onOpenChange={o => { if (!o) setSwitchAsk(null); }}>
      <DialogContent className="gap-0 sm:max-w-[420px]">
        <DialogHeader><DialogTitle className="text-[16px] font-medium">Score accounts from this file?</DialogTitle>
          <DialogDescription className="mt-1 text-[12.5px] leading-relaxed">{switchAsk?.text}</DialogDescription></DialogHeader>
        <div className="flex justify-end gap-2 pt-5"><Button variant="ghost" onClick={() => setSwitchAsk(null)}>Cancel</Button>
          <Button disabled={busy} onClick={() => { const go = switchAsk?.confirm; setSwitchAsk(null); go?.(); }}>Use this file for scoring</Button></div>
      </DialogContent>
    </Dialog>
  </>;
}
