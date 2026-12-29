import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { MCP_URL } from "@/config/agentEndpoints";
import { ClientLogo, KeyPicker, useChosenKey, useWorkspaceKeys } from "@/components/connect/shared";
import { KEY_PLACEHOLDER, keyStatus } from "@/lib/connectSnippets";
import { mcpClientSetup, type HomeMcpClient } from "@/lib/mcpClientSetup";
import { cn } from "@/lib/utils";

const CLIENTS: { id: HomeMcpClient; label: string }[] = [
  { id: "claude", label: "Claude" },
  { id: "chatgpt", label: "ChatGPT" },
  { id: "grokbot", label: "Grokbot" },
  { id: "other", label: "Any MCP" },
];

function SetupLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noreferrer" className="font-medium text-foreground underline decoration-border underline-offset-4 transition-colors hover:decoration-foreground">{children}</a>;
}

/** A quiet copy field for both the connector URL and the first message. */
function CopyField({ value, label, mono = false }: { value: string; label: string; mono?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch { /* Keep the value selectable if clipboard access is unavailable. */ }
  };
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-lg border border-border bg-muted/30 py-1.5 pl-3 pr-2">
      <span className={cn("min-w-0 flex-1 select-all break-all text-[13px] leading-relaxed text-foreground", mono && "font-mono text-[12px]")}>{value}</span>
      <button type="button" onClick={() => void copy()} aria-label={`Copy ${label}`} className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
        <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
      </button>
    </div>
  );
}

/** Connect your agent, inline on Home (GET-1868). `connected`: the client that has connected ("" when not
 * known), or null when no agent has yet. */
export function HomeAgentSetup({ connected = null }: { connected?: string | null } = {}) {
  const [client, setClient] = useState<HomeMcpClient>("claude");
  const usesKey = client === "grokbot" || client === "other";
  const { data: keys } = useWorkspaceKeys(usesKey ? 5000 : false);
  const { key, setKey } = useChosenKey(keys);
  const status = keyStatus(key?.last_used_at);
  const setup = mcpClientSetup(client, MCP_URL);
  const steps: ReactNode[] = client === "claude" ? [
    <>Open <SetupLink href="https://claude.ai/customize/connectors">Customize</SetupLink> → Connectors → + Add → Add custom connector.</>,
    <>Name it <strong className="font-medium text-foreground">Root</strong>, paste the connector URL above, and continue with OAuth. Choose automatic registration if asked.</>,
    <>Sign in with your Root account, finish adding the connector, then enable Root in your conversation.</>,
  ] : client === "chatgpt" ? [
    <>Open <SetupLink href="https://chatgpt.com/plugins">Plugins in ChatGPT</SetupLink> → + → Add custom MCP server.</>,
    <>Name it <strong className="font-medium text-foreground">Root</strong>, paste the connector URL above, and select OAuth.</>,
    <>Choose Create as a plugin, sign in with your Root account, and install it. In a new chat, type @ and select Root.</>,
  ] : client === "grokbot" ? [
    <>In Grokbot, open Connect apps → Add a custom connector.</>,
    <>Name it <strong className="font-medium text-foreground">Root</strong>, select Remote HTTPS, and paste the connector URL above.</>,
    <><span>Add your workspace key as the Authorization header, then choose Add plugin. In your chat, attach Root with @.</span><div className="mt-2"><CopyField value={`Bearer ${KEY_PLACEHOLDER}`} label="authorization header" mono /></div><span className="mt-1.5 block text-[12px] text-muted-foreground">Replace {KEY_PLACEHOLDER} with the key you saved when creating it.</span></>,
  ] : [
    <>In your MCP client, add a remote server named <strong className="font-medium text-foreground">Root</strong>.</>,
    <>Choose Streamable HTTP and paste the connector URL above.</>,
    <><span>Add this header with your workspace API key. Save the server and reload its tools.</span><div className="mt-2"><CopyField value={`Authorization: Bearer ${KEY_PLACEHOLDER}`} label="authorization header" mono /></div><span className="mt-1.5 block text-[12px] text-muted-foreground">Replace {KEY_PLACEHOLDER} with the key you saved when creating it.</span></>,
  ];

  return (
    <section aria-labelledby="agent-setup-title" className="mt-4 overflow-hidden rounded-xl border border-border bg-card">
      <div className="px-5 py-4">
        <h2 id="agent-setup-title" className="text-[14px] font-semibold tracking-[-0.01em] text-foreground">Set up your agent</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">Bring your go-to-market strategy into the agents you already use.</p>
        {connected !== null && <p className="mt-2 inline-flex items-center gap-1.5 text-[12.5px] text-positive"><Check className="h-3.5 w-3.5" />{connected ? `Connected with ${connected}.` : "Connected."}</p>}
        <div role="radiogroup" aria-label="Choose your agent" className="mt-4 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {CLIENTS.map((c) => <button key={c.id} type="button" role="radio" aria-checked={client === c.id} onClick={() => setClient(c.id)} className={cn("inline-flex h-9 items-center justify-center gap-2 rounded-lg border px-3 text-[13px] font-medium transition-colors", client === c.id ? "border-foreground/25 bg-hover text-foreground" : "border-border text-muted-foreground hover:bg-hover hover:text-foreground")}>
            <ClientLogo id={c.id} size={15} />{c.label}
          </button>)}
        </div>
        <div className="mt-4">
          <p className="mb-2 text-[12px] font-medium text-muted-foreground">Connector URL</p>
          <CopyField value={MCP_URL} label="connector URL" mono />
        </div>
        {usesKey && <div className="mt-4"><p className="mb-2 text-[12px] font-medium text-muted-foreground">Workspace API key</p><KeyPicker keys={keys ?? []} value={key?.id ?? null} onChange={setKey} onNew={() => {}} /></div>}
      </div>
      <div className="border-t border-hairline px-5 py-4">
        <ol className="space-y-4 text-[13px] leading-[1.6] text-ink-2" aria-label={`${CLIENTS.find(c => c.id === client)?.label} setup`}>
          {steps.map((step, i) => <SetupStep key={`${client}-${i}`} number={i + 1}>{step}</SetupStep>)}
          <SetupStep key={`${client}-prompt`} number={4}>
            <span>Send your first message.</span>
            <div className="mt-2"><CopyField value="Get me started with Root" label="first message" /></div>
          </SetupStep>
        </ol>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-hairline pt-3 text-[12px] text-muted-foreground">
          {usesKey ? <span className="inline-flex items-center gap-2"><span className={cn("h-1.5 w-1.5 rounded-full", status.connected ? "bg-positive" : "bg-warning-dot")} />{key ? status.text : "Choose a key to check the connection"}</span> : <span>Connect with your Root account. No API key needed.</span>}
          <a href={setup.docs} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-foreground">Setup guide ↗</a>
        </div>
      </div>
    </section>
  );
}

function SetupStep({ number, children }: { number: number; children: ReactNode }) {
  return <li className="flex gap-3"><span aria-hidden className="mt-0.5 flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-medium text-muted-foreground">{number}</span><div className="min-w-0 flex-1">{children}</div></li>;
}
