import { importWindow } from '@useroothq/core';

export function historyStart(policy, now = new Date()) {
  return Date.parse(importWindow(policy.read_from, now).start);
}

export function approvedStart(policy, approval) {
  const start = Date.parse(approval.start);
  const end = new Date(approval.end);
  if (!(start <= +end)) throw Error('Invalid approved import window');
  return Math.max(start, historyStart({read_from: policy.read_from || approval.start.slice(0,10)}, end));
}

export async function importPolicy(db, workspaceId) {
  const { data, error } = await db.from('import_history_settings').select('*').eq('workspace_id', workspaceId).maybeSingle();
  if (error) throw error;
  return data ?? {};
}

export function allowedConnections(connections, policy) {
  const result = { ...connections };
  const groups = {
    mail: ['gmail_oauth', 'gmail_mailboxes', 'smtp'],
    meetings: ['fireflies', 'fathom', 'granola', 'wispr', 'fellow'],
    scheduling: ['calendly', 'cal_com'],
    communication: ['linkedin'],
  };
  for (const [key, names] of Object.entries(groups)) {
    if (policy[key] === false) for (const name of names) delete result[name];
  }
  return result;
}
