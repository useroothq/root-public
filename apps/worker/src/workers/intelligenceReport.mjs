// Post-backfill & recurring Founder Intelligence Report.
//
// Synthesizes what Root learned across the workspace's conversations (top relationships, recurring
// pain points ranked by independent companies, verbatim buyer language, objections, competitors,
// product feedback, relationship opportunities, and open commitments), writes it into the GTM Brain
// under `brain/reports/YYYY-MM-DD-intelligence-report.md` (with `period_start` / `period_end` front
// matter so subsequent monthly/weekly reports know the exact date of the previous run), and emails
// the summary to the workspace owner when Resend is configured.

import { gtmBrain, createMessage, messageText, insightBoardModel, sendEmail } from '@useroothq/core';

const DAY_MS = 86_400_000;

function isoDate(d = new Date()) {
  return new Date(d).toISOString().slice(0, 10);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Minimal safe Markdown -> HTML for the Intelligence Report email. */
export function markdownToEmailHtml(md, appUrl = '') {
  const lines = String(md ?? '').split('\n');
  const html = [];
  let inList = false;
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^###\s+/.test(line)) {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push(`<h3 style="margin:18px 0 6px;font-size:15px;color:#111;">${escapeHtml(line.replace(/^###\s+/, ''))}</h3>`);
    } else if (/^##\s+/.test(line)) {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push(`<h2 style="margin:22px 0 8px;font-size:17px;border-bottom:1px solid #eee;padding-bottom:4px;color:#111;">${escapeHtml(line.replace(/^##\s+/, ''))}</h2>`);
    } else if (/^#\s+/.test(line)) {
      if (inList) { html.push('</ul>'); inList = false; }
      html.push(`<h1 style="margin:0 0 12px;font-size:21px;color:#111;">${escapeHtml(line.replace(/^#\s+/, ''))}</h1>`);
    } else if (/^[-*]\s+/.test(line)) {
      if (!inList) { html.push('<ul style="margin:6px 0 12px;padding-left:20px;">'); inList = true; }
      const item = escapeHtml(line.replace(/^[-*]\s+/, '')).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      html.push(`<li style="margin:4px 0;line-height:1.5;color:#222;">${item}</li>`);
    } else if (line.trim()) {
      if (inList) { html.push('</ul>'); inList = false; }
      const p = escapeHtml(line).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      html.push(`<p style="margin:8px 0;line-height:1.55;color:#222;">${p}</p>`);
    }
  }
  if (inList) html.push('</ul>');
  const brainLink = appUrl ? `${appUrl.replace(/\/$/, '')}/brain` : '';
  const footer = brainLink
    ? `<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #eee;font-size:13px;color:#555;">This report is saved in your GTM Brain under <strong>Reports</strong>. <a href="${brainLink}" style="color:#111;">Open your Brain in Root &rarr;</a></p>`
    : '';
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:640px;margin:0 auto;padding:24px 16px;">${html.join('\n')}${footer}</div>`;
}

async function resolveOwnerEmails(supabase, workspaceId) {
  try {
    const { data: ws } = await supabase.from('workspaces').select('name, team_id').eq('id', workspaceId).maybeSingle();
    if (!ws?.team_id) return { workspaceName: ws?.name || 'Your workspace', emails: [] };
    const { data: members } = await supabase.from('team_members')
      .select('user_id, role').eq('team_id', ws.team_id).in('role', ['founder', 'owner', 'admin']);
    const userIds = (members ?? []).map(m => m.user_id).filter(Boolean);
    if (!userIds.length) return { workspaceName: ws?.name || 'Your workspace', emails: [] };
    const { data: users } = await supabase.from('users').select('email').in('id', userIds);
    const emails = [...new Set((users ?? []).map(u => u.email).filter(Boolean))];
    return { workspaceName: ws?.name || 'Your workspace', emails };
  } catch {
    return { workspaceName: 'Your workspace', emails: [] };
  }
}

async function gatherWorkspaceEvidence(supabase, workspaceId, { sinceIso }) {
  const [brainFiles, convs, notes, tasks, companies, contacts] = await Promise.all([
    gtmBrain.listFiles(supabase, workspaceId, {}, { archived: false }).catch(() => []),
    supabase.from('conversations').select('ref, kind, title, occurred_at, account_id, relationship, read_status')
      .eq('workspace_id', workspaceId).gte('occurred_at', sinceIso).order('occurred_at', { ascending: false }).limit(500)
      .then(r => r.data ?? [], () => []),
    supabase.from('claims').select('entity_id, value, valid_from, computed_at')
      .eq('workspace_id', workspaceId).like('property', 'note.%').is('invalid_at', null)
      .gte('computed_at', sinceIso).order('computed_at', { ascending: false }).limit(600)
      .then(r => r.data ?? [], () => []),
    supabase.from('claims').select('entity_id, value, computed_at')
      .eq('workspace_id', workspaceId).like('property', 'action_item.%').is('invalid_at', null)
      .order('computed_at', { ascending: false }).limit(80)
      .then(r => r.data ?? [], () => []),
    supabase.from('companies').select('id, name, domain').eq('workspace_id', workspaceId).limit(300)
      .then(r => r.data ?? [], () => []),
    supabase.from('contacts').select('id, first_name, last_name, email, company_id, job_title').eq('workspace_id', workspaceId).limit(400)
      .then(r => r.data ?? [], () => []),
  ]);

  const coName = new Map((companies ?? []).map(c => [c.id, c.name || c.domain || c.id]));
  const personName = new Map((contacts ?? []).map(p => [p.id, [p.first_name, p.last_name].filter(Boolean).join(' ') || p.email || p.id]));
  const personCo = new Map((contacts ?? []).map(p => [p.id, p.company_id ? coName.get(p.company_id) : null]));

  // Top accounts by conversation count
  const acctCounts = new Map();
  for (const c of convs) {
    if (!c.account_id) continue;
    const name = coName.get(c.account_id);
    if (!name) continue;
    acctCounts.set(name, (acctCounts.get(name) ?? 0) + 1);
  }
  const topAccounts = [...acctCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);

  // Categorized facts (exclude personal life chatter and between_us, keep commercial partner/founder/discovery calls)
  const buckets = { pain: [], objection: [], competitor: [], feedback: [], goal: [], signal: [], quotes: [] };
  for (const row of notes) {
    const v = row.value ?? {};
    const m = v.metadata ?? {};
    if (m.frame_type === 'personal' || m.between_us) continue;
    const cat = String(v.category ?? '').toLowerCase();
    const text = String(v.content ?? v.label ?? '').trim();
    if (!text) continue;
    const who = m.speaker || personName.get(row.entity_id) || coName.get(row.entity_id) || 'Unknown';
    const acct = coName.get(row.entity_id) || personCo.get(row.entity_id) || null;
    const dt = String(row.valid_from || row.computed_at || '').slice(0, 10);
    const entry = `${text}${acct ? ` [${acct}]` : ''} (${who}, ${dt})`;
    if (/pain|need|risk|challenge|problem/.test(cat)) buckets.pain.push(entry);
    else if (/objection/.test(cat)) buckets.objection.push(entry);
    else if (/competitor/.test(cat)) buckets.competitor.push(entry);
    else if (/feedback|feature|request|gap|requirement|preference/.test(cat)) buckets.feedback.push(entry);
    else if (/goal/.test(cat)) buckets.goal.push(entry);
    else if (/signal|opportun|budget|expansion/.test(cat)) buckets.signal.push(entry);
    if (m.quote && String(m.quote).trim().length >= 24) {
      buckets.quotes.push(`"${String(m.quote).trim().slice(0, 200)}" — ${who}${acct ? ` (${acct})` : ''}, ${dt}`);
    }
  }

  // Open commitments / follow-ups
  const openTasks = [];
  for (const t of tasks) {
    const v = t.value ?? {};
    if (v.status === 'done' || v.status === 'completed' || v.status === 'dismissed') continue;
    const desc = String(v.description || v.title || v.text || '').trim();
    if (!desc) continue;
    const acct = coName.get(t.entity_id) || personName.get(t.entity_id) || '';
    openTasks.push(`${desc}${acct ? ` (${acct})` : ''}${v.due_date ? ` · due ${String(v.due_date).slice(0, 10)}` : ''}`);
    if (openTasks.length >= 15) break;
  }

  // Existing Brain sections summary
  const brainByFolder = {};
  for (const f of brainFiles) {
    const key = f.folder || 'top';
    brainByFolder[key] = brainByFolder[key] ?? [];
    brainByFolder[key].push(f.title || f.path);
  }

  // Latest previous intelligence report date (for recurring diff window)
  const prevReports = brainFiles
    .filter(f => f.folder === 'reports' && /intelligence/i.test(f.path || ''))
    .sort((a, b) => String(b.path || '').localeCompare(String(a.path || '')));
  const lastReportPath = prevReports[0]?.path ?? null;

  return {
    stats: { conversations: convs.length, facts: notes.length, companies: companies.length, contacts: contacts.length },
    topAccounts,
    buckets,
    openTasks,
    brainByFolder,
    lastReportPath,
  };
}

/**
 * Generate, persist into `brain/reports/YYYY-MM-DD-intelligence-report.md`, and optionally email
 * the workspace's Founder Intelligence Report.
 */
export async function generateIntelligenceReport(supabase, workspaceId, {
  now = Date.now(),
  days = 180,
  sinceIso = null,
  periodLabel = 'Historical Backfill',
  sendEmailReport = true,
  appUrl = process.env.APP_URL || 'https://app.useroothq.com',
  ask = null,
  send = sendEmail,
} = {}) {
  const endDate = isoDate(now);
  const startIso = sinceIso || new Date(now - days * DAY_MS).toISOString();
  const startDate = isoDate(startIso);

  const [{ workspaceName, emails }, ev] = await Promise.all([
    resolveOwnerEmails(supabase, workspaceId),
    gatherWorkspaceEvidence(supabase, workspaceId, { sinceIso: startIso }),
  ]);

  if (ev.stats.conversations === 0 && ev.stats.facts === 0) {
    return { status: 'skipped', reason: 'no_evidence', path: null, emailed: 0 };
  }

  const prompt = [
    `You are writing the ${periodLabel} Intelligence Report for ${workspaceName} (${startDate} to ${endDate}).`,
    `Write crisp, concrete, evidence-backed Markdown for a founder. No filler, no generic advice, no em dashes.`,
    `Distinguish independent companies so repeated calls with one person never inflate a pattern.`,
    ``,
    `Workspace stats: ${ev.stats.conversations} conversations, ${ev.stats.facts} extracted facts, ${ev.stats.companies} companies, ${ev.stats.contacts} people.`,
    ev.topAccounts.length ? `Most active accounts: ${ev.topAccounts.map(([n, c]) => `${n} (${c})`).join(', ')}` : '',
    ``,
    `Pain points & risks (${ev.buckets.pain.length}):`,
    ...ev.buckets.pain.slice(0, 35).map(x => `- ${x}`),
    ``,
    `Objections (${ev.buckets.objection.length}):`,
    ...ev.buckets.objection.slice(0, 25).map(x => `- ${x}`),
    ``,
    `Competitors (${ev.buckets.competitor.length}):`,
    ...ev.buckets.competitor.slice(0, 20).map(x => `- ${x}`),
    ``,
    `Product feedback & requests (${ev.buckets.feedback.length}):`,
    ...ev.buckets.feedback.slice(0, 25).map(x => `- ${x}`),
    ``,
    `Buying signals & goals (${ev.buckets.signal.length + ev.buckets.goal.length}):`,
    ...[...ev.buckets.signal, ...ev.buckets.goal].slice(0, 25).map(x => `- ${x}`),
    ``,
    `Verbatim buyer quotes (${ev.buckets.quotes.length}):`,
    ...ev.buckets.quotes.slice(0, 20).map(x => `- ${x}`),
    ``,
    `Open commitments / follow-ups (${ev.openTasks.length}):`,
    ...ev.openTasks.map(x => `- ${x}`),
    ``,
    `Existing GTM Brain folders: ${Object.entries(ev.brainByFolder).map(([k, v]) => `${k} (${v.length})`).join(', ')}`,
    ``,
    `Output Markdown with these exact sections:`,
    `# Intelligence Report (${endDate})`,
    `## Network snapshot`,
    `## Top recurring problems (ranked by independent companies)`,
    `## Exact buyer language`,
    `## Objections, competitors & product feedback`,
    `## Relationship opportunities & open commitments`,
    `## Recommended next actions`,
  ].filter(Boolean).join('\n');

  let reportBody;
  if (typeof ask === 'function') {
    reportBody = await ask(prompt);
  } else {
    const msg = await createMessage({
      meter: { workspaceId },
      feature: 'intelligence-report',
      model: insightBoardModel(),
      max_tokens: 8000,
      messages: [{ role: 'user', content: prompt }],
    });
    reportBody = messageText(msg);
  }

  const body = String(reportBody ?? '').trim();
  if (!body) return { status: 'failed', reason: 'empty_model_output', path: null, emailed: 0 };

  const path = `brain/reports/${endDate}-intelligence-report.md`;
  const frontMatter = [
    '---',
    `title: Intelligence Report (${endDate})`,
    'kind: intelligence',
    `period_start: ${startDate}`,
    `period_end: ${endDate}`,
    `updated: ${endDate}`,
    '---',
    '',
  ].join('\n');
  const fullText = body.startsWith('---') ? body : `${frontMatter}${body}\n`;

  await gtmBrain.writeFile(
    supabase,
    workspaceId,
    { path, text: fullText, title: `Intelligence Report (${endDate})` },
    { kind: 'system', userId: null },
    { note: `${periodLabel} intelligence report (${startDate} to ${endDate})` },
  );

  let emailed = 0;
  if (sendEmailReport && emails.length) {
    const html = markdownToEmailHtml(body, appUrl);
    for (const to of emails) {
      try {
        const res = await send({
          to,
          subject: `${workspaceName} — Your Root Intelligence Report (${endDate})`,
          html,
          text: body,
        });
        if (res?.sent !== false) emailed++;
      } catch (err) {
        console.warn(`[INTELLIGENCE_REPORT] email to ${to} failed:`, err?.message || err);
      }
    }
  }

  return {
    status: 'ok',
    path,
    period_start: startDate,
    period_end: endDate,
    previous_report: ev.lastReportPath,
    emailed,
    stats: ev.stats,
  };
}
