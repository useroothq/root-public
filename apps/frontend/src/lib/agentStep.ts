// How an AI step names itself on its card and which mark it wears (GET-1179). Pure, so
// tests/agentStep.test.ts can pin it.
//
// An AI step with your own instructions reads "AI · Your instructions" with the sparkles, whatever
// model it runs on by default: a step saved before you could pick a model is set to Root's
// (flows.ts flowFromRow), and that was showing as "Root · Your instructions". The model stays
// "root" as a value; only what the step says changes. A picked Root job ("Root · Call
// summary") keeps Root's name and mark, and a step on your own Claude or ChatGPT key keeps
// that provider's.

export const AI_LABEL = "AI";

type AgentConfig = { mode?: string; model?: string | null };

/** The model whose logo the step shows; none means the sparkles. */
export function agentMarkModel(c: AgentConfig): string | undefined {
  if (!c.model) return undefined;
  if (c.model === "root" && c.mode !== "pick") return undefined;
  return c.model;
}

/** The name before the dot on the card: "AI", "Claude", "ChatGPT", or "Root" for its jobs. */
export function agentVendor(c: AgentConfig, labels: Record<string, string>): string {
  const m = agentMarkModel(c);
  return m && labels[m] ? labels[m] : AI_LABEL;
}

/** Any step's mark model: an AI step's as above, the rest as saved. */
export function stepMarkModel(s: { type: string; config: AgentConfig }): string | undefined {
  return s.type === "agent" ? agentMarkModel(s.config) : s.config.model ?? undefined;
}
