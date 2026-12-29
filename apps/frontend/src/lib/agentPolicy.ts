// Per-key Agent Governance policy: what an MCP/API agent can read and whether writes require approval.
// Persisted per key in localStorage until backed by a workspace key policy column; pure helpers so
// Home's right sidebar and KeyDetail stay in sync.
import type { Capability } from "@/lib/apiKeys";

export type WriteMode = "none" | "propose" | "direct";

export interface AgentPolicy {
  reads: {
    brain: true;
    records: boolean;
    conversations: boolean;
    privateMail: boolean;
  };
  writeMode: WriteMode;
}

const KEY_PREFIX = "root.agent.policy:";
export const POLICY_CHANGED_EVENT = "root:agent-policy-changed";

export function defaultAgentPolicy(capability?: Capability | string | null): AgentPolicy {
  const ro = capability === "read_only";
  return {
    reads: {
      brain: true,
      records: true,
      conversations: !ro,
      privateMail: false,
    },
    writeMode: ro ? "none" : "propose",
  };
}

export function loadAgentPolicy(keyId: string, capability?: Capability | string | null): AgentPolicy {
  const base = defaultAgentPolicy(capability);
  try {
    const raw = localStorage.getItem(`${KEY_PREFIX}${keyId}`);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<AgentPolicy>;
    const ro = capability === "read_only";
    return {
      reads: {
        brain: true,
        records: typeof parsed.reads?.records === "boolean" ? parsed.reads.records : base.reads.records,
        conversations: typeof parsed.reads?.conversations === "boolean" ? parsed.reads.conversations : base.reads.conversations,
        privateMail: typeof parsed.reads?.privateMail === "boolean" ? parsed.reads.privateMail : base.reads.privateMail,
      },
      writeMode: ro
        ? "none"
        : parsed.writeMode === "direct" || parsed.writeMode === "propose" || parsed.writeMode === "none"
          ? parsed.writeMode
          : base.writeMode,
    };
  } catch {
    return base;
  }
}

export function saveAgentPolicy(keyId: string, policy: AgentPolicy): void {
  try {
    localStorage.setItem(`${KEY_PREFIX}${keyId}`, JSON.stringify(policy));
    window.dispatchEvent(new CustomEvent(POLICY_CHANGED_EVENT, { detail: { keyId } }));
  } catch {
    // Private window or storage quota
  }
}

export function summarizeAgentPolicy(policy: AgentPolicy): string {
  const scopes = ["Brain"];
  if (policy.reads.records) scopes.push("CRM");
  if (policy.reads.conversations) scopes.push("Calls");
  const writeLabel =
    policy.writeMode === "direct"
      ? "Direct write"
      : policy.writeMode === "propose"
        ? "Proposes only"
        : "Read-only";
  return `Reads ${scopes.join(", ")} · ${writeLabel}`;
}
