// The app's top bar (GET-598, interface refresh): one 48px bar above every standard page,
// breadcrumb on the left and page-owned actions on the right. The breadcrumb comes from the
// route; a page that knows better (an account's name, a deal's name) passes its own with
// useTopBarCrumbs, and it is cleared when that page unmounts.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import {
  BarChart3, Building2, FileText, Inbox, Home as HomeIcon, KeyRound, Plug, Radio, Webhook, Workflow, UserRound, Brain,
} from "lucide-react";
import { PageTopBar, type Crumb } from "@/components/ui/page-top-bar";
import { apiTopBarRoute } from "@/components/shell/ApiTopBar";
import { railTintFor } from "@/components/shell/rail";
import { shellLabel } from "@/components/shell/labels";

type Override = { crumbs: Crumb[] } | null;
const TopBarContext = createContext<{
  override: Override; set: (o: Override) => void;
  /** The spot right after the breadcrumb, for a page to portal into (the record navigator). */
  slot: HTMLElement | null; setSlot: (el: HTMLElement | null) => void;
  actionsSlot: HTMLElement | null; setActionsSlot: (el: HTMLElement | null) => void;
} | null>(null);

export function TopBarProvider({ children }: { children: ReactNode }) {
  const [override, set] = useState<Override>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ override, set, slot, setSlot, actionsSlot, setActionsSlot }), [override, slot, actionsSlot]);
  return <TopBarContext.Provider value={value}>{children}</TopBarContext.Provider>;
}

/** The element right after the breadcrumb, for createPortal; null outside the app shell. */
export function useTopBarSlot(): HTMLElement | null {
  return useContext(TopBarContext)?.slot ?? null;
}

/** The top-right action slot, for page-owned controls. */
export function useTopBarActionsSlot(): HTMLElement | null {
  return useContext(TopBarContext)?.actionsSlot ?? null;
}

/** For a page that draws its own header instead of the top bar (the Brain, GET-1630): a ref for the
 *  element its actions portal into, so the page's own controls still land in one place. */
export function useOwnTopBarActions(): ((el: HTMLElement | null) => void) | undefined {
  return useContext(TopBarContext)?.setActionsSlot;
}

export function useActiveRecordCrumb(): string | null {
  const crumbs = useContext(TopBarContext)?.override?.crumbs;
  if (!crumbs || crumbs.length < 2) return null;
  const last = crumbs[crumbs.length - 1]?.label;
  return typeof last === "string" && last.trim() ? last.trim() : null;
}

/** Pages with no legacy sub-bar (our unified Notion × Dovetail top header owns every route). */
export const ownsHeader = (pathname: string) =>
  pathname === "/" ||
  pathname === "/voice" ||
  pathname.startsWith("/voice/") ||
  pathname === "/inbox" ||
  pathname.startsWith("/inbox/") ||
  pathname === "/documents" ||
  pathname.startsWith("/documents/") ||
  pathname === "/workflows" ||
  pathname.startsWith("/workflows/") ||
  pathname === "/activities" ||
  pathname.startsWith("/activities/") ||
  pathname === "/brain" ||
  pathname.startsWith("/brain/") ||
  pathname === "/relationships" ||
  pathname.startsWith("/relationships/") ||
  pathname === "/companies" ||
  pathname.startsWith("/companies/") ||
  pathname === "/people" ||
  pathname.startsWith("/people/") ||
  pathname === "/data" ||
  pathname.startsWith("/data/") ||
  pathname === "/changelog" ||
  pathname.startsWith("/changelog/") ||
  pathname === "/agents" ||
  pathname.startsWith("/agents/");

/** A page's own breadcrumb, e.g. [{label:"Companies", href:"/companies"}, {label: company.name}]. */
export function useTopBarCrumbs(crumbs: Crumb[] | null) {
  const ctx = useContext(TopBarContext);
  const key = JSON.stringify(crumbs?.map((c) => [typeof c.label === "string" ? c.label : "", c.href ?? ""]));
  useEffect(() => {
    if (!ctx || !crumbs) return;
    ctx.set({ crumbs });
    return () => ctx.set(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

// Most specific first. The icon is the section's; the label its rail name.
const SECTIONS: { prefix: string; icon: typeof HomeIcon; label: string }[] = [
  { prefix: "/companies", icon: Building2, label: "Organizations" },
  { prefix: "/people", icon: UserRound, label: "People" },
  { prefix: "/brain", icon: Brain, label: "Brain" },
  { prefix: "/inbox", icon: Inbox, label: "Inbox" },
  { prefix: "/documents", icon: FileText, label: "Documents" },
  { prefix: "/workflows", icon: Workflow, label: "Workflows" },
  { prefix: "/integrations", icon: Plug, label: "Integrations" },
  // The pages both plans share (GET-660): the API plan's bar names them the same way.
  { prefix: "/company-sources", icon: Plug, label: "Integrations" },
  { prefix: "/events", icon: Radio, label: "Events" },
  { prefix: "/webhooks", icon: Webhook, label: "Webhooks" },
  { prefix: "/keys", icon: KeyRound, label: "API keys" },
  { prefix: "/usage", icon: BarChart3, label: "Usage and billing" },
  { prefix: "/billing", icon: BarChart3, label: "Usage and billing" },
];

export function AppTopBar() {
  const ctx = useContext(TopBarContext);
  const { pathname } = useLocation();
  const [params] = useSearchParams();

  const section = SECTIONS.find((s) => pathname === s.prefix || pathname.startsWith(s.prefix + "/"));
  const Icon = section?.icon ?? HomeIcon;
  // Home says Companies and People; Company Brain (?space=company) says Organizations and Contacts.
  const personal = params.get("space") !== "company";
  // Translated here (GET-1216); a page's own crumbs (an account's name) are its data and are not.
  const label = shellLabel(personal && section?.prefix === "/companies" ? "Companies" : personal && section?.prefix === "/people" ? "People" : section?.label ?? "");
  const fallback: Crumb[] = section
    ? pathname === section.prefix
      ? [{ label }]
      : [{ label, href: section.prefix }, { label: shellLabel(pathname.includes("/deals/") ? "Deal" : "Details") }]
    : [{ label: pathname === "/" ? shellLabel("Home") : "Root" }];
  const crumbs = ctx?.override?.crumbs ?? fallback;
  // The API plan's pages draw their own bar (ApiTopBar, GET-621) with the same title; two bars
  // naming the page twice is one too many (polish pass, GET-657). Its other paths keep this one.
  const apiBar = !!apiTopBarRoute(pathname);

  // The browser tab names the page (GET-1357): the breadcrumb's last name, e.g. "Rhea Sethi · Root".
  // When the API plan's own bar stands in for this one, its title names the page instead.
  const apiTitle = !ctx?.override && apiBar ? apiTopBarRoute(pathname)?.title : undefined;
  const last = apiTitle ? shellLabel(apiTitle) : crumbs[crumbs.length - 1]?.label;
  useDocumentTitle(typeof last === "string" ? last : null);

  if (apiBar || ownsHeader(pathname)) return null;
  return (
    <PageTopBar
      icon={<Icon className={railTintFor(pathname) ?? undefined} />}
      crumbs={crumbs}
      after={ctx ? <span ref={ctx.setSlot} className="contents" /> : undefined}
      actions={ctx ? <span ref={ctx.setActionsSlot} className="contents" /> : undefined}
    />
  );
}

/** Sets the browser tab's title to "<name> · Root", or "Root" alone with no name (GET-1357). */
export function useDocumentTitle(name: string | null) {
  useEffect(() => {
    document.title = name && name !== "Root" ? `${name} · Root` : "Root";
    return () => { document.title = "Root"; };
  }, [name]);
}
