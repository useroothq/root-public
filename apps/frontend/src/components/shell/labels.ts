// The shell's fixed names, translated where they are drawn (GET-1216). The tables that hold them
// (the bar's routes, the breadcrumb sections, the shortcut sheet in lib/hotkeys.ts) stay English
// data; this turns one of those names into the reader's language. A name not listed is shown as
// it is, so a workspace's own data (an object's name, a record's) is never translated here.
import { t } from "@/i18n/i18n";
import type { TKey } from "@/i18n/keys";

const NAMES: Record<string, TKey> = {
  "Home": "shell.pages.home",
  "Activity": "shell.pages.activity",
  "Inbox": "shell.pages.inbox",
  "Priorities": "shell.pages.priorities",
  "Accounts": "shell.pages.accounts",
  "Account": "shell.pages.account",
  "Companies": "shell.pages.companies",
  "People": "shell.pages.people",
  "Contacts": "shell.pages.contacts",
  "Organizations": "shell.pages.organizations",
  "Memory": "shell.pages.memory",
  "Context Graph": "shell.pages.memory",
  "Contact": "shell.pages.contact",
  "Events": "shell.pages.events",
  "Insights": "shell.pages.insights",
  "Insight": "shell.pages.insight",
  "Integrations": "shell.pages.integrations",
  "Personal": "shell.pages.personal",
  "Shared": "shell.pages.shared",
  "Webhooks": "shell.pages.webhooks",
  "API keys": "shell.pages.apiKeys",
  "Key": "shell.pages.key",
  "Workflows": "shell.pages.workflows",
  "Plays": "shell.pages.workflows",
  "Artifacts": "shell.pages.artifacts",
  "Workflow": "shell.pages.workflow",
  "Play": "shell.pages.workflow",
  "Context": "shell.pages.context",
  "Usage and billing": "shell.pages.usageBilling",
  "Pipeline": "shell.pages.pipeline",
  "Reporting": "shell.pages.reporting",
  "Reports": "shell.pages.reports",
  "Coaching": "shell.pages.coaching",
  "Win/loss": "shell.pages.winLoss",
  "Graph": "shell.pages.graph",
  "Wiki": "shell.pages.wiki",
  "Chats": "shell.pages.chats",
  "Deal": "shell.pages.deal",
  "Deals": "shell.pages.deals",
  "Details": "shell.pages.details",
  "Settings": "shell.pages.settings",
  // The shortcut sheet (lib/hotkeys.ts SHORTCUTS).
  "Anywhere": "shell.shortcuts.anywhere",
  "Go to": "shell.shortcuts.goTo",
  "In a list": "shell.shortcuts.inAList",
  "On a record": "shell.shortcuts.onARecord",
  "Search": "shell.search",
  "Keyboard shortcuts": "shell.shortcuts.title",
  "Next row": "shell.shortcuts.nextRow",
  "Previous row": "shell.shortcuts.previousRow",
  "Open": "common.open",
  "Mark done": "shell.shortcuts.markDone",
  "Next record": "shell.shortcuts.nextRecord",
  "Previous record": "shell.shortcuts.previousRecord",
};

/** One of the shell's fixed names in the reader's language; anything else unchanged. */
export function shellLabel(english: string): string {
  const key = NAMES[english];
  return key ? t(key) : english;
}
