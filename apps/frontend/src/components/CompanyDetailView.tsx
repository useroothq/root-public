// CompanyDetailView — the account page (interface refresh, GET-608). The left pane is the refresh's;
// the Overview and Intel tabs are the workspace redesign's, restored 2026-10-06 at the founder's ask.
//
// Tabs: Overview · Activity · Org chart (GET-1804).
//
//   Overview  — the brief: the written briefs (Where it stands, then one per topic), then the
//               account's health, its fields, every fact by kind and what was heard about them
//               elsewhere. No summary card, no CRM numbers, no deal or people cards: the brief names
//               them as chips, and the org chart has the people.
//
// Since GET-800 the Overview shows ACCOUNT health (engagement, decision makers covered, open
// blockers, risk signals, adoption for a customer; packages/core accountHealthScore), not deal
// health: deal health belongs to a deal and lives on the deal page. The next step is read off the
// latest conversation, and the Qualification panel lists every decision maker, named or not.
//   Activity  — the feed, the account's pages (call summaries, documents) and its public signals in
//               one list, cut by filter chips.
//   Tasks / Org chart — as before.
//
// Reads the existing /companies/:id/detail payload plus the account's deals and tasks.
//
// Every edition renders it, self-host included (GET-947): the open-source app shows the same account
// page as the Cloud API plan. What only Cloud serves (tasks, follow-ups) is off on self-host.
import { RecordTasks } from "@/components/record/RecordTasks";
import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/sonner";
import { RelationshipPill, RELATIONSHIP_BY_KIND, normalizeRelationshipKind, type PersonRelationshipKind } from "@/components/RowMenu";
import { RecordHeader, RecordMenu } from "@/components/record/RecordHeader";
import { EditCompanyDialog } from "@/components/record/EditRecordDialog";
import { DealsCard, PeopleCard } from "@/components/record/RecordLinks";
import { AccountLogo } from "@/components/pipeline/DealBits";
import { MemberAvatar } from "@/components/ui/member-avatar";
import { AccountHealthTag } from "@/components/account/parts";
import { EntityAvatar } from "@/components/EntityAvatar";
import { RecordShell, RecordTabs, TabBody, type RecordTab } from "@/components/record/RecordLayout";
import ShareMenu from "@/components/ShareMenu";
import { AiOverviewCard } from "@/components/account/classic/AiOverviewCard";
import { RecordBrief, RecordPlaybook, type RecordBriefView } from "@/components/record/RecordBrief";
import { ActivityYear } from "@/components/RecordOverview";
import { ListCard } from "@/components/ui/list";
import { RelationshipIntel, relationshipCountOf, type Relationship, type RelationshipNotes, type WrittenSections } from "@/components/record/RelationshipIntel";
import { isPersonalList } from "@/components/shell/spaces";
import { useLocation } from "react-router-dom";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { relTime, tierFromScore } from "@/components/mind/shared";
import { useAuth } from "@/contexts/AuthContext";
import OrgChartFlow from "@/components/OrgChartFlow";
import { FeatureRequestsCard, type FeatureRequest } from "@/components/record/FeatureRequestsCard";
import { TaskList, taskSections, useTaskToggle, bandOf, intelChips, type IntelTopic, type TaskListState, type Note, type DealSignal, type DealHealth } from "@/components/record/RecordParts";
import { useAccountDeals } from "@/components/deals/AccountDeals";
import { DealHealthCard } from "@/components/record/DealHealthCard";
import { NextStepCard, type NextStep } from "@/components/account/NextStepCard";
import type { DecisionMaker } from "@/components/account/AccountPane";
import { CustomerStrip } from "@/components/account/CustomerStrip";
import { ProductUsageCard, type ProductUsage } from "@/components/account/ProductUsageCard";
import { useAccountHealthTrend } from "@/components/account/useAccountHealthTrend";
import { AccountActivityTab, RecentActivity, buildAccountFeed } from "@/components/account/AccountActivity";
import { FollowUpReady, useAccountFollowUps } from "@/components/account/AccountFollowUps";
import { customerKind, num, type CsBag } from "@/components/account/parts";
import { NewTaskDialog } from "@/components/tasks/NewTaskDialog";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

type Tab = "overview" | "playbook" | "activity" | "orgchart";

type Stakeholder = {
  id: string; name: string; title: string | null; seniority: string | null;
  pipeline_stage: string; deal_health_score: number | null; icp_score: number | null;
  deal_value: number | null; photo_url: string | null;
  last_activity_at: string | null; signal_count: number;
  sentiment?: "supporter" | "detractor" | "neutral" | null;
  role?: string | null;
};
type CompanyDetail = {
  company: Record<string, any>;
  /** Someone we know, not an account we sell to (GET-1017): no pipeline, deals, health or ICP. */
  network?: boolean;
  /** Who they are to us, from the latest call with their people (GET-1147). Shapes the personal page only. */
  relationship?: Relationship | null;
  /** For a relationship that isn't a sale: what we owe them and what they said about us. */
  relationship_notes?: RelationshipNotes | null;
  /** Its Intel in the agent's own headings, once written (GET-1147). */
  intel_sections?: WrittenSections | null;
  /** What they asked us to build (claims about us, GET-969). */
  feature_requests?: FeatureRequest[];
  icp: { score: number; reason: string | null } | null;
  stakeholders: Stakeholder[];
  /** People who left (GET-1359): their role, when, and the line it came from. */
  former_people?: (Stakeholder & { label?: string | null; left_at?: string | null })[];
  edges: { subject_id: string; relationship: string; object_id: string | null; object_label: string | null; confidence?: number | null; source_memory_id?: string | null; metadata?: any }[];
  activity: any[];
  notes: Note[];
  intel_topics?: IntelTopic[] | null;
  /** The written briefs (GET-1800). */
  briefs?: RecordBriefView[] | null;
  /** Which of the facts happened because of which (GET-1801). */
  fact_links?: { from: string; to: string }[] | null;
  /** Our team's position on the account (GET-1805): the briefs may rest on these. */
  team_positions?: any[] | null;
  signals: any[];
  deal_health?: DealHealth | null;
  /** The account's own health (GET-800), with the decision makers behind its coverage factor. */
  account_health?: (DealHealth & { decision_makers?: DecisionMaker[] }) | null;
  /** The next step from the latest conversation (GET-800). */
  next_step?: NextStep | null;
  /** The account's own pages, and its calls kept apart from them (GET-349). */
  documents?: any[];
  calls?: any[];
  /** The CRM's customer-health bag (status, MRR, CS owner, its own health score). Null on a prospect or an older server. */
  cs?: CsBag | null;
  /** Product usage from PostHog (GET-751). Null until the daily pull has read this account. */
  product_usage?: ProductUsage | null;
  /** The account's record in HubSpot, when it has one. */
  hubspot_url?: string | null;
};

export default function CompanyDetailView({
  cd, onOpenPerson, onPatch, getVal, saving, onRefresh,
}: {
  cd: CompanyDetail;
  onOpenPerson: (id: string) => void;
  onPatch: (key: string, value: string) => void;
  /** Kept for the caller's sake. A deal's value is the CRM's to set, so this page no longer edits it. */
  onSetDealValue?: (value: number | null) => void;
  getVal: (key: string, fallback: string | null | undefined) => string | null;
  saving: boolean;
  onRefresh?: () => void;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const tr = useT();
  const co = cd.company || {};
  // The personal page is shaped by who the account is to you (GET-1147): an investor, a partner or a
  // network contact loses the sales parts as Network does, and Intel reads in its own sections. The
  // Company Brain page (?space=company) stays as it is, and so do prospects and customers.
  const { search } = useLocation();
  const relationship = isPersonalList(search) && cd.relationship && !["prospect", "customer"].includes(cd.relationship.group)
    ? cd.relationship : null;
  const network = cd.network === true || !!relationship;
  // A new account opens on its Overview, not on whichever tab the last one was left on.
  const [editing, setEditing] = useState(false);
  useEffect(() => { setTab("overview"); setEditing(false); }, [co.id]);

  const name = getVal("name", co.name) ?? co.name ?? "—";
  useTopBarCrumbs(co.id ? [isPersonalList(search) ? { label: tr("recordPage.company.companies"), href: "/companies" } : { label: tr("recordPage.company.organizations"), href: "/companies?space=company" }, { label: name }] : null);
  const domain = getVal("domain", co.domain) ?? co.domain ?? null;
  const icpScore: number | null = co.icp_score ?? cd.icp?.score ?? null;
  const tier = icpScore != null && !network ? tierFromScore(icpScore) : null;
  const cs: CsBag | null = (cd.cs ?? co.cs ?? null) as CsBag | null;
  const kind = customerKind(cs);
  // The AE is the account's owner; the CS owner is the CRM's separate field. Two people.
  const owners: { name: string | null }[] = co.owners ?? [];
  const ae: string | null = owners[0]?.name ?? co.owner_name ?? null;
  const csOwner: string | null = (cs?.owner_name as string | null | undefined) ?? null;

  // The worker rewrites the summary as facts arrive (summaryRefresh), so the card only shows it.
  const summaryText: string | null = co.memory_summary ?? null;
  const summaryAt = co.summary_generated_at ?? null;

  // Every extracted fact on this account, whoever wrote it. This used to test
  // `source === "signal_extraction"`, which reads as "extracted" but actually means "extracted by
  // the worker" — so a fact the revenue plugin recorded (source 'fellow'/'agent') or a health read
  // produced ('fellow:health') was filed on the right account and rendered nowhere: on a large
  // account that hid over a thousand company facts. What belongs off
  // this page is a DOCUMENT, and a document is what carries a doc_type.
  const intel = useMemo(
    // Intel only (GET-417): not documents, not the health read's adoption paragraph, not the
    // "Linked this meeting by speaker name" bookkeeping. The API says which with `intel`; the
    // metadata checks cover a payload from before it did.
    () => (cd.notes ?? []).filter(n => {
      const m = (n.metadata ?? {}) as { doc_type?: string; summary?: boolean; flag?: string; signal_type?: string };
      if ((n as { intel?: boolean }).intel === false) return false;
      return !m.doc_type && m.summary !== true && m.flag !== "speaker_name_link" && m.signal_type !== "health_adoption";
    }),
    [cd.notes],
  );
  const byCat = (c: string) => intel.filter(n => (n.category || "").toLowerCase() === c);
  // A company fact carries who voiced it (metadata.voiced_by_contact_id); resolve that
  // to a name so the claim popover can say "Voiced by <person>".
  const nameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of cd.stakeholders) m.set(s.id, s.name);
    return m;
  }, [cd.stakeholders]);
  const voicedByName = (cid?: string | null) => (cid ? (nameById.get(cid) ?? null) : null);

  const acts = cd.activity ?? [];
  // One list for the Activity tab and the Overview's recent rows: activity, pages and signals.
  const feed = useMemo(
    () => buildAccountFeed({ acts, calls: cd.calls, documents: cd.documents, signals: cd.signals }),
    [acts, cd.calls, cd.documents, cd.signals],
  );

  // Tasks for this account (company + every contact), read by ACCOUNT (GET-400). This used to
  // fetch the whole workspace's list and keep this account's rows in the browser — on a large
  // workspace, ~700 rows paged five times to show ten — while the tab said "No tasks" until they arrived and
  // said the same after a timeout. The state is now explicit: loading, failed, or loaded.
  const { session, userData } = useAuth();
  const token = session?.access_token;
  const wsId = (userData as any)?.workspace?.id;
  const [tasks, setTasks] = useState<{ open: any[]; done: any[] }>({ open: [], done: [] });
  const [tasksState, setTasksState] = useState<TaskListState>("loading");
  const [creatingTask, setCreatingTask] = useState(false);
  const toggleTask = useTaskToggle(setTasks);
  // A record's own tasks are on every plan and on self-host (GET-785, GET-1722).
  // Tasks stay saved, but the record page no longer shows them (GET-1775): no Tasks tab, no
  // outstanding tasks or meetings on the Overview.
  const tasksOn = false;
  useEffect(() => {
    if (!token || !wsId || !co.id) return;
    let cancelled = false;
    setTasksState("loading");
    fetch(`${apiUrl}/api/tasks/account/${co.id}?workspaceId=${wsId}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(d => { if (cancelled) return; setTasks({ open: d.commitments ?? [], done: d.completed ?? [] }); setTasksState("ready"); })
      .catch(() => { if (!cancelled) setTasksState("error"); });
    return () => { cancelled = true; };
  }, [token, wsId, co.id]);
  // Upcoming meetings with anyone at the account (GET-1279): the worklist reads the calendar's next
  // two weeks, as the person page does. Best-effort: the card says so when there are none.
  type Meeting = { id?: string; title?: string | null; when?: string | null; status?: string | null; entity_id?: string | null; attendees?: { entity_id?: string | null }[] };
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  useEffect(() => {
    if (!token || !wsId || !co.id) return;
    let cancelled = false;
    const people = new Set([co.id, ...(cd.stakeholders ?? []).map(s => s.id)]);
    fetch(`${apiUrl}/api/tasks?workspaceId=${wsId}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : null))
      .then((d: { meetings?: Meeting[] } | null) => { if (!cancelled && d) setMeetings((d.meetings ?? []).filter(m => people.has(m.entity_id ?? "") || (m.attendees ?? []).some(a => people.has(a.entity_id ?? "")))); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [token, wsId, co.id, cd.stakeholders]);

  // The account's deals, for when they became a customer. Each deal's own health is on its page.
  const dealsQ = useAccountDeals(co.id);
  const allDeals = dealsQ.data?.deals ?? [];
  // When they became a customer: the first deal they signed, as the CRM dates it.
  const customerSince = allDeals
    .filter(d => d.status === "won" && !d.implied && d.close_date)
    .map(d => d.close_date as string)
    .sort()[0] ?? null;

  // Follow-ups are drafted by Cloud's engine; self-host has no /api/follow-ups.
  const followUps = useAccountFollowUps(co.id, cd.stakeholders.map(s => s.id), true);

  // The agent's headings over this account's Intel (GET-1147), written when missing or stale.
  const writeSections = async (): Promise<WrittenSections | null> => {
    const r = await fetch(`${apiUrl}/api/companies/${co.id}/intel-sections?workspaceId=${wsId}`, {
      method: "POST", headers: { Authorization: `Bearer ${token}` },
    });
    return r.ok ? r.json() : null;
  };

  // ── Account health (GET-800): computed in core from the account's facts and activity; this view
  // renders it in the health card's shape and expands each factor's evidence into its claims. ──
  const ah = cd.account_health ?? null;
  const health: number | null = ah?.score ?? null;
  // The trend under it (GET-804): backfilled weekly points and stored daily snapshots, always shown.
  const trendQ = useAccountHealthTrend(co.id ?? null);
  const accountHealth: DealHealth | null = ah ? { score: ah.score, band: ah.band, smart: ah.smart ?? [], numeric: ah.numeric ?? [], history: trendQ.data ?? [] } : null;
  const decisionMakers: DecisionMaker[] = ah?.decision_makers ?? [];
  // The header badge says whose number it is and the weakest factor behind it.
  const smartOf: DealSignal[] = accountHealth?.smart ?? [];
  const weakest = smartOf.find(s => s.tone === "bad") ?? smartOf.find(s => s.tone === "warn") ?? null;
  const rootTitle = `${tr("recordPage.company.accountHealth")}: ${bandOf(health, accountHealth?.band ?? null)}${weakest ? `. ${weakest.label}: ${weakest.level}` : ""}`;

  const orgPlaceholders = useMemo(
    () => decisionMakers.filter(d => d.unnamed).map(d => ({ key: d.key, title: d.title, role: d.role, status: d.status, tier: d.tier ?? null, quote: d.quote ?? null })),
    [decisionMakers],
  );

  // Overview · How they work · Activity · Org chart (GET-1804).
  const TABS: RecordTab<Tab>[] = [
    { id: "overview", label: tr("recordPage.tabs.overview") },
    { id: "playbook", label: "How they work" },
    { id: "activity", label: tr("recordPage.activity.activity"), count: feed.length },
    { id: "orgchart", label: tr("recordPage.company.orgChart") },
  ];

  const queryClient = useQueryClient();
  const [relOverride, setRelOverride] = useState<PersonRelationshipKind | null>(null);
  const currentRelationship: PersonRelationshipKind =
    relOverride
    ?? normalizeRelationshipKind(co.relationship_group)
    ?? normalizeRelationshipKind(relationship?.group)
    ?? (network ? "network" : "prospect");
  const handleRelationshipChange = async (next: PersonRelationshipKind) => {
    if (!co.id || !token || next === currentRelationship) return;
    const prev = currentRelationship;
    setRelOverride(next);
    try {
      const r = await fetch(`${apiUrl}/api/companies/${co.id}/relationship?workspaceId=${wsId}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ relationship: next }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      toast.success(`${name} marked as ${RELATIONSHIP_BY_KIND[next].label} — updating brief & syncing people`);
      await fetch(`${apiUrl}/api/companies/${co.id}/refresh-brief?workspaceId=${wsId}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      }).catch(() => {});
      queryClient.invalidateQueries({ queryKey: ["companies-list"] });
      queryClient.invalidateQueries({ queryKey: ["contacts"] });
      onRefresh();
    } catch {
      setRelOverride(prev);
      toast.error("Could not update relationship");
    }
  };

  return (
    <RecordShell narrow>
      {/* One row for who they are (no property column, so the page doesn't read as a CRM). */}
      <RecordHeader
        avatar={<AccountLogo name={name} domain={domain} size={40} />}
        name={name}
        onEdit={co.id ? () => setEditing(true) : undefined}
        tag={
          <span className="inline-flex items-center gap-2">
            {co.id && <RelationshipPill current={currentRelationship} onChange={(next) => void handleRelationshipChange(next)} />}
            {!network && (currentRelationship === "prospect" || currentRelationship === "client") && health != null && (
              <AccountHealthTag score={health} band={accountHealth?.band ?? null} title={rootTitle} />
            )}
          </span>
        }
        sub={domain && <a href={`https://${domain}`} target="_blank" rel="noreferrer" className="truncate hover:text-foreground">{domain}</a>}
        right={<>
          {/* The people, as faces; each opens their page. */}
          {cd.stakeholders.length > 0 && (
            <div className="flex items-center -space-x-1.5">
              {cd.stakeholders.slice(0, 5).map(p => (
                <button key={p.id} type="button" title={p.name} onClick={() => onOpenPerson(p.id)} className="rounded-full ring-2 ring-background">
                  <EntityAvatar kind="person" name={p.name} photoUrl={p.photo_url} className="h-[26px] w-[26px] rounded-full" textClassName="text-[10px] font-semibold" />
                </button>
              ))}
              {cd.stakeholders.length > 5 && <span className="pl-3 text-[12px] text-muted-foreground">+{cd.stakeholders.length - 5}</span>}
            </div>
          )}
          {ae && <span title="Account owner"><MemberAvatar name={ae} size={24} /></span>}
          {/* Edit the name and website (GET-1358). */}
          {/* Edit, and Share with a teammate (GET-1775: off the tab row, into the menu). */}
          {co.id && (
            <RecordMenu onEdit={() => setEditing(true)}>
              <ShareMenu row entityId={co.id} entityKind="company" entityName={name} label={tr("recordPage.brief.shareAccount")} />
            </RecordMenu>
          )}
        </>}
      />
      {co.id && <EditCompanyDialog open={editing} onOpenChange={setEditing} name={name} domain={domain} onPatch={onPatch} />}
      <RecordTabs<Tab> tabs={TABS} value={tab} onChange={setTab} />

      <TabBody>
        {tab === "activity" ? (
          <AccountActivityTab items={feed} />
        ) : tab === "playbook" ? (
          <RecordPlaybook
            object="company"
            name={name}
            recordId={co.id ?? null}
            briefs={cd.briefs}
            links={cd.fact_links}
            positions={cd.team_positions}
            facts={intel}
            nameOf={id => nameById.get(id) ?? null}
          />
        ) : tab === "orgchart" ? (
          <div className="min-w-0">
            {/* Unnamed decision roles ("the CEO", nobody met yet) as dashed placeholder nodes (GET-800). */}
            <OrgChartFlow stakeholders={cd.stakeholders} edges={cd.edges} companyId={co.id} companyName={co.name} onOpenPerson={onOpenPerson} onRefresh={onRefresh}
              placeholders={orgPlaceholders} />
          </div>
        ) : relationship && ["friend", "candidate"].includes(relationship.group) ? (
          // A friend or a candidate (GET-1147): nothing is kept from their calls, so only what happened.
          <RecentActivity items={feed} onAll={() => setTab("activity")} />
        ) : (
          // The Overview is the brief (GET-1804): the written briefs, then health, fields, every fact
          // and what was heard about them elsewhere, one click each.
          <RecordBrief object="company" recordId={co.id ?? null} briefs={cd.briefs} links={cd.fact_links} positions={cd.team_positions} facts={intel} nameOf={id => nameById.get(id) ?? null} companyId={co.id ?? null}
            activityCount={feed.length}
            relationshipLabel={RELATIONSHIP_BY_KIND[currentRelationship].shortLabel}
            ours={cd.relationship_notes?.ours} aboutUs={cd.relationship_notes?.about_us}
            empty={tr("recordPage.company.nothingLearned")}
            health={network || !(accountHealth || cd.product_usage) ? null : (
              <>
                {/* The account's health, not a deal's (GET-800). Each deal's health is on its own page. */}
                {accountHealth && <DealHealthCard title={tr("recordPage.company.accountHealth")}
                  pillTitle={tr("recordPage.company.healthPillTitle")}
                  health={accountHealth} notes={cd.notes ?? []} voicedByName={voicedByName} />}
                {/* Product usage from PostHog (GET-751), under the account's health. */}
                <ProductUsageCard usage={cd.product_usage} />
              </>
            )} />
        )}
      </TabBody>
    </RecordShell>
  );
}
