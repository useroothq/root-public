// The ICP page (GET-1074): the ICP file read as a document beside its evidence. The file stays the
// source of WHO we target (its prose, above the learned block); the newest backtest is the evidence
// of how well the score predicts revenue. Same sections, same words, as the learned block in the
// file (icpModel.mjs renderIcpBlock), so a person and an agent read one story.
import { latestIcpBacktest } from '@useroothq/core/features';
import { ICP_BLOCK_START, ICP_BLOCK_END } from './icpModel.mjs';

/** The workspace's own words: the file body with Root's learned block taken out. */
export function icpProse(body) {
  const text = String(body ?? '');
  const a = text.indexOf(ICP_BLOCK_START), b = text.indexOf(ICP_BLOCK_END);
  const own = a >= 0 && b > a ? text.slice(0, a) + text.slice(b + ICP_BLOCK_END.length) : text;
  // A file synced from a repo can open with YAML front matter: metadata, not the ICP.
  const words = own.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  return words.replace(/\n{3,}/g, '\n\n').trim();
}

// `visible` is viewerVisibleAccountSet's answer. A restricted member sees only the closed deals on
// accounts they may see; the accuracy numbers are the model's, workspace-wide, and name no one.
export function buildIcpPage({ file, latest, backtest, visible = { unrestricted: true } }) {
  let bt = backtest ? { ran_at: backtest.ran_at, ...backtest.result } : null;
  if (bt && !visible.unrestricted) bt = { ...bt, deals: (bt.deals ?? []).filter(d => visible.ids.has(d.entity_id)) };
  return {
    file: file ? { id: file.id, title: file.title ?? 'ICP', updated_at: file.updated_at ?? null, prose: icpProse(file.body) } : null,
    latest,
    backtest: bt,
  };
}

export async function loadIcpPage(sb, ws, { visible = { unrestricted: true } } = {}) {
  const { data: file } = await sb.from('workspace_context_files').select('id, title, body, updated_at')
    .eq('workspace_id', ws).eq('kind', 'icp').maybeSingle();
  let latest = null;
  if (file?.id) {
    const { data: v } = await sb.from('workspace_context_file_versions').select('changelog, created_at')
      .eq('workspace_id', ws).eq('file_id', file.id).eq('author_kind', 'root')
      .order('created_at', { ascending: false }).limit(1);
    if (v?.[0]?.changelog) latest = { text: v[0].changelog, at: v[0].created_at };
  }
  const backtest = await latestIcpBacktest(sb, ws);
  return buildIcpPage({ file, latest, backtest, visible });
}
