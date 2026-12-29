import React, { useEffect, useState } from "react";
import {
  AtSign,
  CalendarClock,
  Check,
  ChevronDown,
  GitBranch,
  Globe,
  Link2,
  Play,
  Share2,
  Wand2,
  X,
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { type RootWorkflow, type TriggerType } from "@/lib/workflowsStore";
import { cn } from "@/lib/utils";

const ROOT_ACTIVITY_TAGS = [
  "Sales calls",
  "Internal calls",
  "Networking calls",
  "Support tickets",
  "Discovery calls",
  "Emails",
  "Deal desk",
  "Voice of Customer",
  "Create doc",
  "Send to Slack",
];

const ROOT_EVENTS = [
  "New Sales Call transcribed",
  "New Internal Call transcribed",
  "New Networking Call transcribed",
  "New Support Ticket logged",
  "CRM-vs-Call drift detected",
  "Deal enters Commit stage",
  "Voice Theme spikes > 50%",
];

const CONNECTORS: { id: string; name: string; desc: string; logo?: string }[] = [
  { id: "web_search", name: "Web search", desc: "Research accounts & market signals" },
  { id: "linear", name: "Linear", desc: "Create & link product issues", logo: "/provider-logos/linear.svg" },
  { id: "notion", name: "Notion", desc: "Publish briefs & playbooks", logo: "/provider-logos/notion.svg" },
  { id: "hubspot", name: "HubSpot", desc: "Read deals & propose CRM diffs", logo: "/provider-logos/hubspot.svg" },
  { id: "slack", name: "Slack", desc: "Post alerts & summaries to channels", logo: "/provider-logos/slack.svg" },
];

const TRIGGER_CARDS: { id: TriggerType; label: string; icon: React.ElementType }[] = [
  { id: "on_demand", label: "On-demand", icon: AtSign },
  { id: "on_schedule", label: "On schedule", icon: CalendarClock },
  { id: "on_root_event", label: "On Root event", icon: GitBranch },
  { id: "on_external_event", label: "External event", icon: Globe },
];

export function CompactWorkflowModal({
  workflow,
  open,
  onOpenChange,
  onSave,
  onRun,
}: {
  workflow: RootWorkflow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (wf: RootWorkflow) => void;
  onRun?: (wf: RootWorkflow) => void;
}) {
  const [draft, setDraft] = useState<RootWorkflow | null>(workflow);
  const [shareMode, setShareMode] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [slackChannel, setSlackChannel] = useState("#revops");
  const [emailDest, setEmailDest] = useState("");
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState("");
  const [mentionStart, setMentionStart] = useState<number | null>(null);
  const promptRef = React.useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setDraft(workflow);
    setShareMode(false);
  }, [workflow, open]);

  if (!draft) return null;

  const patch = (p: Partial<RootWorkflow>) => setDraft((prev) => (prev ? { ...prev, ...p } : prev));

  const toggleTag = (tag: string) => {
    const mention = `@${tag}`;
    const inPrompt = draft.prompt.toLowerCase().includes(tag.toLowerCase());
    if (inPrompt) {
      const cleaned = draft.prompt
        .replace(new RegExp(`\\s*@?${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "gi"), "")
        .replace(/\s{2,}/g, " ")
        .trim();
      patch({
        attachedChips: draft.attachedChips.filter((c) => c !== tag),
        prompt: cleaned,
      });
    } else {
      patch({
        attachedChips: draft.attachedChips.includes(tag) ? draft.attachedChips : [...draft.attachedChips, tag],
        prompt: `${draft.prompt}${draft.prompt.trim() ? " " : ""}${mention}`,
      });
    }
  };

  const handleRefine = () => {
    const base = draft.prompt.trim() || "Monitor customer calls and surface key revenue risks.";
    const tags = draft.attachedChips.length > 0 ? draft.attachedChips.map((t) => `@${t}`).join(", ") : "@Sales calls, @Emails";
    const refined = base.startsWith("You are a")
      ? `${base}\n\nGuardrails: cite exact quote + account ARR for every claim, automatically pull relevant repo definitions, and propose CRM diffs for human approval.`
      : `You are a Senior RevOps Analyst operating on the Root repo.\n\nMonitor ${tags} and:\n${base}\n\nOutput rules:\n1. Ground every finding in verified customer quotes weighted by Sum of ARR.\n2. Automatically reference relevant repo definitions and flag any CRM-vs-Call drift.`;
    patch({ prompt: refined });
    setSavedNotice("Prompt refined");
    window.setTimeout(() => setSavedNotice(null), 1800);
  };

  const mentionMatches = ROOT_ACTIVITY_TAGS.filter((t) =>
    t.toLowerCase().includes(mentionQuery.trim().toLowerCase()),
  );

  const handlePromptChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    const pos = e.target.selectionStart ?? val.length;
    patch({ prompt: val });
    const before = val.slice(0, pos);
    const match = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (match) {
      setMentionOpen(true);
      setMentionQuery(match[1] ?? "");
      setMentionStart(pos - match[1].length - 1);
    } else {
      setMentionOpen(false);
      setMentionStart(null);
    }
  };

  const insertMention = (tag: string) => {
    if (!draft) return;
    const el = promptRef.current;
    const pos = el?.selectionStart ?? draft.prompt.length;
    const start = mentionStart ?? pos;
    const nextPrompt = `${draft.prompt.slice(0, start)}@${tag} ${draft.prompt.slice(pos)}`;
    patch({
      prompt: nextPrompt,
      attachedChips: draft.attachedChips.includes(tag) ? draft.attachedChips : [...draft.attachedChips, tag],
    });
    setMentionOpen(false);
    setMentionStart(null);
    setMentionQuery("");
    window.requestAnimationFrame(() => {
      if (el) {
        const nextPos = start + tag.length + 2;
        el.focus();
        el.setSelectionRange(nextPos, nextPos);
      }
    });
  };

  const handleSave = () => {
    onSave(draft);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[86vh] max-w-[640px] overflow-hidden rounded-2xl p-0">
        <DialogTitle className="sr-only">{draft.name}</DialogTitle>

        {/* Clean Header — NO lightning icon, pr-11 so Save never touches Dialog's X */}
        <div className="flex items-center justify-between border-b border-hairline py-3 pl-5 pr-11">
          <input
            type="text"
            value={draft.name}
            onChange={(e) => patch({ name: e.target.value })}
            placeholder="Workflow name"
            className="min-w-0 flex-1 bg-transparent text-[15px] font-semibold tracking-[-0.015em] text-foreground focus:outline-none"
          />

          <div className="flex shrink-0 items-center gap-1.5 pl-3">
            <button
              type="button"
              onClick={() => setShareMode((s) => !s)}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-[12px] font-medium transition-colors",
                shareMode
                  ? "border-[#066B39]/40 bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                  : "border-hairline bg-card text-foreground hover:bg-hover",
              )}
            >
              <Share2 className="size-3" />
              <span>Share</span>
            </button>
            {onRun && (
              <button
                type="button"
                onClick={() => {
                  onSave(draft);
                  onRun(draft);
                  setSavedNotice("Run started");
                  window.setTimeout(() => setSavedNotice(null), 1800);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-card px-2.5 text-[12px] font-medium text-foreground hover:bg-hover"
              >
                <Play className="size-3 text-emerald-600" />
                <span>Run</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleSave}
              className="inline-flex h-7 items-center rounded-md bg-[#1A1A1A] px-3 text-[12px] font-medium text-white hover:opacity-90 dark:bg-white dark:text-black"
            >
              Save
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="max-h-[calc(86vh-56px)] overflow-y-auto px-5 py-4">
          {shareMode ? (
            <div className="space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!inviteEmail.trim()) return;
                  patch({ members: [...draft.members, { name: inviteEmail.trim(), role: "Can run" }] });
                  setInviteEmail("");
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="Add names, groups, or emails…"
                  className="h-8 flex-1 rounded-lg border border-hairline bg-background px-3 text-[12.5px] focus:outline-none"
                />
                <button
                  type="submit"
                  className="h-8 rounded-lg bg-[#1A1A1A] px-3 text-[12px] font-medium text-white dark:bg-white dark:text-black"
                >
                  Invite
                </button>
              </form>

              <div className="space-y-2.5">
                {draft.members.map((m, idx) => (
                  <div key={m.name + idx} className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      {m.avatar ? (
                        <img src={m.avatar} alt={m.name} className="size-7 rounded-full object-cover" />
                      ) : (
                        <span className="flex size-7 items-center justify-center rounded-lg bg-emerald-500/15 text-[11px] font-semibold text-emerald-700">
                          R
                        </span>
                      )}
                      <div>
                        <div className="text-[12.5px] font-medium text-foreground">{m.name}</div>
                        {m.subtitle && <div className="text-[11px] text-muted-foreground">{m.subtitle}</div>}
                      </div>
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px] font-medium text-foreground/85 hover:bg-hover"
                        >
                          <span>{m.role}</span>
                          <ChevronDown className="size-3 text-muted-foreground" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-32 rounded-xl">
                        {(["Full access", "Can run", "View only"] as const).map((r) => (
                          <DropdownMenuItem
                            key={r}
                            onSelect={() =>
                              patch({ members: draft.members.map((mem, i) => (i === idx ? { ...mem, role: r } : mem)) })
                            }
                          >
                            {r}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                ))}
              </div>

              <div className="flex justify-end border-t border-hairline pt-3">
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(window.location.href);
                    setSavedNotice("Link copied");
                    window.setTimeout(() => setSavedNotice(null), 1600);
                  }}
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-foreground hover:opacity-80"
                >
                  <Link2 className="size-3.5" />
                  Copy link
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* 4-Card Trigger Picker */}
              <div>
                <div className="mb-2 text-[12px] font-medium text-muted-foreground">Trigger</div>
                <div className="grid grid-cols-4 gap-2">
                  {TRIGGER_CARDS.map((card) => {
                    const active = draft.trigger === card.id;
                    const Icon = card.icon;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => patch({ trigger: card.id })}
                        className={cn(
                          "flex flex-col items-center justify-center gap-1.5 rounded-lg border px-2 py-2.5 text-[11.5px] font-medium transition-all",
                          active
                            ? "border-[#066B39] bg-[#EAF6EE]/60 text-[#066B39] dark:border-[#3DD68C] dark:bg-[#3DD68C]/10 dark:text-[#3DD68C]"
                            : "border-hairline bg-background/50 text-foreground/80 hover:bg-hover",
                        )}
                      >
                        <Icon className="size-4" strokeWidth={1.7} />
                        <span>{card.label}</span>
                      </button>
                    );
                  })}
                </div>

                {draft.trigger === "on_schedule" && (
                  <div className="mt-2.5 grid grid-cols-3 gap-2">
                    <select
                      value={draft.scheduleFreq}
                      onChange={(e) => patch({ scheduleFreq: e.target.value })}
                      className="h-8 rounded-lg border border-hairline bg-background px-2.5 text-[12px] focus:outline-none"
                    >
                      <option>Weekly, Mondays</option>
                      <option>Weekly, Fridays</option>
                      <option>Daily, Weekdays</option>
                    </select>
                    <input
                      type="time"
                      value={draft.scheduleTime}
                      onChange={(e) => patch({ scheduleTime: e.target.value })}
                      className="h-8 rounded-lg border border-hairline bg-background px-2.5 text-[12px] focus:outline-none"
                    />
                    <select
                      value={draft.scheduleTz}
                      onChange={(e) => patch({ scheduleTz: e.target.value })}
                      className="h-8 rounded-lg border border-hairline bg-background px-2.5 text-[12px] focus:outline-none"
                    >
                      <option>CET (UTC+1)</option>
                      <option>EST (UTC-5)</option>
                      <option>UTC</option>
                    </select>
                  </div>
                )}

                {draft.trigger === "on_root_event" && (
                  <select
                    value={draft.rootEvent}
                    onChange={(e) => patch({ rootEvent: e.target.value })}
                    className="mt-2.5 h-8 w-full rounded-lg border border-hairline bg-background px-2.5 text-[12px] focus:outline-none"
                  >
                    {ROOT_EVENTS.map((ev) => (
                      <option key={ev}>{ev}</option>
                    ))}
                  </select>
                )}
              </div>

              {/* Resizable Prompt Box with Live Inline @ Mention Picker + Refine */}
              <div className="relative rounded-xl border border-hairline bg-background focus-within:border-[#066B39]/50">
                <textarea
                  ref={promptRef}
                  rows={5}
                  value={draft.prompt}
                  onChange={handlePromptChange}
                  onKeyDown={(e) => {
                    if (mentionOpen && mentionMatches.length > 0 && (e.key === "Enter" || e.key === "Tab")) {
                      e.preventDefault();
                      insertMention(mentionMatches[0]);
                    } else if (mentionOpen && e.key === "Escape") {
                      setMentionOpen(false);
                    }
                  }}
                  placeholder="Type @ to reference Root activities (e.g. @Sales calls, @Internal calls, @Networking calls) or actions (@Send to Slack, @Create doc)…"
                  className="min-h-[120px] max-h-[420px] w-full resize-y rounded-t-xl bg-transparent p-3 text-[13px] leading-relaxed text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
                />
                {/* Live @ Mention Autocomplete Dropdown */}
                {mentionOpen && mentionMatches.length > 0 && (
                  <div className="absolute left-3 top-[72px] z-30 w-56 overflow-hidden rounded-xl border border-hairline bg-popover p-1 shadow-xl">
                    <div className="px-2 py-1 text-[10.5px] font-medium text-muted-foreground">
                      Reference in prompt
                    </div>
                    {mentionMatches.map((tag) => (
                      <button
                        key={tag}
                        type="button"
                        onMouseDown={(e) => {
                          e.preventDefault();
                          insertMention(tag);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-[#EAF6EE] hover:text-[#066B39] dark:hover:bg-[#3DD68C]/15 dark:hover:text-[#3DD68C]"
                      >
                        <span>@{tag}</span>
                        {draft.prompt.toLowerCase().includes(tag.toLowerCase()) && (
                          <Check className="size-3 text-[#066B39] dark:text-[#3DD68C]" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-b-xl border-t border-hairline bg-muted/20 px-2.5 py-2">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="mr-0.5 text-[10.5px] font-medium text-muted-foreground/75">Type @ or click:</span>
                    {ROOT_ACTIVITY_TAGS.map((tag) => {
                      const active = draft.prompt.toLowerCase().includes(tag.toLowerCase());
                      return (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => toggleTag(tag)}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors",
                            active
                              ? "bg-[#EAF6EE] text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                              : "text-muted-foreground hover:bg-hover hover:text-foreground",
                          )}
                        >
                          <span>@{tag}</span>
                          {active && <Check className="size-2.5" />}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={handleRefine}
                    className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-[#EAF6EE] px-2 text-[11.5px] font-medium text-[#066B39] hover:bg-[#DCF0E3] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]"
                  >
                    <Wand2 className="size-3" />
                    <span>Refine</span>
                  </button>
                </div>
              </div>

              {/* Delivery / Output Destination (where @Send to Slack / Email goes) */}
              {(draft.connectors.slack || draft.prompt.toLowerCase().includes("slack") || draft.prompt.toLowerCase().includes("email")) && (
                <div className="rounded-xl border border-hairline bg-muted/15 px-3.5 py-2.5">
                  <div className="mb-2 text-[12px] font-medium text-foreground">Delivery destination</div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] text-muted-foreground">Slack channel</label>
                      <input
                        type="text"
                        value={slackChannel}
                        onChange={(e) => setSlackChannel(e.target.value)}
                        placeholder="#revops or #deal-desk"
                        className="h-8 w-full rounded-lg border border-hairline bg-background px-2.5 text-[12px] text-foreground focus:border-[#066B39]/45 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] text-muted-foreground">Email recipient (optional)</label>
                      <input
                        type="email"
                        value={emailDest}
                        onChange={(e) => setEmailDest(e.target.value)}
                        placeholder="team@company.com"
                        className="h-8 w-full rounded-lg border border-hairline bg-background px-2.5 text-[12px] text-foreground focus:border-[#066B39]/45 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Collapsible Connected Tools Section */}
              <div className="overflow-hidden rounded-xl border border-hairline">
                <button
                  type="button"
                  onClick={() => setToolsOpen((v) => !v)}
                  className="flex w-full items-center justify-between px-3.5 py-2.5 text-left transition-colors hover:bg-hover/50"
                >
                  <div className="flex items-center gap-2">
                    <span className="text-[12.5px] font-semibold text-foreground">Connected tools</span>
                    <span className="rounded-full bg-[#EAF6EE] px-2 py-0.5 text-[10.5px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                      {Object.values(draft.connectors).filter(Boolean).length} active
                    </span>
                  </div>
                  <ChevronDown className={cn("size-3.5 text-muted-foreground transition-transform", toolsOpen && "rotate-180")} />
                </button>
                {toolsOpen && (
                  <div className="divide-y divide-hairline border-t border-hairline px-3.5">
                    {CONNECTORS.map((conn) => {
                      const on = !!draft.connectors[conn.id];
                      return (
                        <div key={conn.id} className="flex items-center justify-between py-2">
                          <div className="flex items-center gap-2.5">
                            {conn.logo ? (
                              <img src={conn.logo} alt="" className="size-4 object-contain" />
                            ) : (
                              <Globe className="size-4 text-muted-foreground" />
                            )}
                            <div>
                              <div className="text-[12.5px] font-medium text-foreground">{conn.name}</div>
                              <div className="text-[11px] text-muted-foreground">{conn.desc}</div>
                            </div>
                          </div>
                          <Switch
                            checked={on}
                            onCheckedChange={(v) => patch({ connectors: { ...draft.connectors, [conn.id]: v } })}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {savedNotice && (
                <div className="flex items-center gap-1.5 text-[12px] font-medium text-emerald-600 dark:text-emerald-400">
                  <Check className="size-3.5" />
                  <span>{savedNotice}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
