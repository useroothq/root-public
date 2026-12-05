// Email thread cards, read (GET-1813). Every few minutes, the unread email cards whose last message
// has settled are read by the brief writer's model and written with a summary, a next step, who owes
// the reply and their tags. The rules live in core (services/threadCards.mjs); this is the worker's
// model door, credit gate and "who we are".

import { createMessage, insightBoardModel, readSettledThreadCards } from '@useroothq/core';
import { mayReadWorkspace } from '../lib/creditGate.mjs';

const text = (msg) => msg?.content?.find?.((b) => b.type === 'text')?.text ?? '';

export async function threadCardAsk(prompt, workspaceId, { door = createMessage } = {}) {
  const msg = await door({
    meter: { workspaceId }, workspaceId,
    feature: 'thread-card', model: insightBoardModel(), max_tokens: 900,
    accept: (t) => String(t ?? '').includes('"summary"'),
    messages: [{ role: 'user', content: prompt }],
  });
  return text(msg);
}

async function companyName(supabase, workspaceId) {
  const { data } = await supabase.from('workspaces').select('name').eq('id', workspaceId).maybeSingle();
  return data?.name ?? null;
}

let running = false;

/** One pass. Never two at once. */
export async function runThreadCards(supabase, { limit = 20 } = {}) {
  if (running) return null;
  running = true;
  try {
    return await readSettledThreadCards(supabase, {
      limit,
      ask: (prompt, ws) => threadCardAsk(prompt, ws),
      mayRead: async (ws) => (await mayReadWorkspace(ws)).allowed !== false,
      companyOf: (ws) => companyName(supabase, ws),
    });
  } finally { running = false; }
}
