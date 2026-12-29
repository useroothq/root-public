// The ask the theme passes use (GET-1845): one call through the model door, at temperature 0.
import { createMessage } from './llm.mjs';

/** The reader mode's ask: one call through the model door, counted as the workspace's (its runner when it has one). */
export function themesAsker(workspaceId, { door = createMessage, onError = null } = {}) {
  const model = (process.env.MEMORY_TOPICS_MODEL || '').trim() || undefined;
  return async (prompt, feature) => {
    try {
      const msg = await door({ meter: { workspaceId }, feature, model, max_tokens: 6000, accept: (t) => t.includes('{'), messages: [{ role: 'user', content: prompt }] });
      return msg.content?.find?.(b => b.type === 'text')?.text || null;
    } catch (err) {
      const status = err?.status ?? null;
      console.warn(`[THEMES] ${feature} failed${status ? ` (${status})` : ''}:`, err.message);
      onError?.({ feature, status, message: err.message, model: err?.model ?? model ?? null });
      return null;
    }
  };
}
