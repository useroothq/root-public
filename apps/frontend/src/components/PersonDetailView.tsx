// PersonDetailView — Phase 2 person record.
//
// Tabs: Overview · Activity · Tasks · Meetings · Intel.
//   Overview — record details on the LEFT; "Who they are" (AI summary, no icon) sitting
//              ABOVE the activity heatmap on the RIGHT.
//   Activity — the full-width interaction feed.
//   Tasks    — action items owed on THIS person.
//   Meetings — the per-meeting summaries (documents) for this person.
//   Intel    — the person-scoped claims: Role (authority), How to approach (preference),
//              Relationships, and everything else.
//
// Reads the existing /api/contacts/:id payload ({contact, prediction, company,
// activities, memories, signals}).
import { RecordTasks } from "@/components/record/RecordTasks";
import { useEffect, useState } from "react";
import { EntityAvatar } from "./EntityAvatar";
import { FileText } from "lucide-react";
import { relTime } from "@/components/mind/shared";
import { FeatureRequestsCard } from "@/components/record/FeatureRequestsCard";
import { RecordOverview, ActivityYear } from "@/components/RecordOverview";
import { useAuth } from "@/contexts/AuthContext";
import { ALL_PIPELINE_STAGES, DEFAULT_STAGE, normalizeStage } from "@/config/pipeline";
import { toast } from "@/components/ui/sonner";
import { ActivityFeed, TaskList, useTaskToggle, SectionLabel, intelChips, taskSections, type TaskListState } from "@/components/record/RecordParts";
import { Profile } from "@/components/record/Profile";
import { RecordHeader, ReachIcons, RecordMenu } from "@/components/record/RecordHeader";
import { cn } from "@/lib/utils";

/** One job change as the contact API returns it (GET-1359). */
type Affiliation = { company_id: string | null; company_name: string | null; status: "current" | "former"; role: string | null;
  started_at: string | null; ended_at: string | null; changed_at: string | null; label: string;
  source: { fact_id: string | null; said_at: string | null; source_title?: string | null } | null };
import { SharePicker } from "@/components/record/SharePicker";
import { MemberAvatar } from "@/components/ui/member-avatar";
import { RelationshipPicker } from "@/components/record/RelationshipPicker";
import { TeammatePicker } from "@/components/record/TeammatePicker";
import { RelationshipIntel, relationshipCountOf, type Relationship, type WrittenSections } from "@/components/record/RelationshipIntel";
import { isPersonalList } from "@/components/shell/spaces";
import { useLocation } from "react-router-dom";
import { MemoryTab } from "@/components/record/MemoryTab";
import { OverviewWork } from "@/components/record/OverviewWork";
import { TopicsProfile } from "@/components/record/TopicsProfile";
import { EditPersonDialog } from "@/components/record/EditRecordDialog";
import { NewTaskDialog } from "@/components/tasks/NewTaskDialog";
import { usePlan } from "@/hooks/usePlan";
import { PaneItem, PaneSection, RecordShell, RecordTabs, TabBody, type RecordTab } from "@/components/record/RecordLayout";
import { Tile, TileStrip } from "@/components/record/OverviewParts";
import { ListCard, ListEmpty, ListHeader, ListMeta, ListText, ListTile, listRowClass } from "@/components/ui/list";
import { toolLogo, toolOfRef } from "@/lib/toolLogo";
import { AccountLogo } from "@/components/pipeline/DealBits";
import { EmptyState } from "@/components/ui/empty-state";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { when } from "@/lib/format";
import { appLocale } from "@/i18n/languages";
import { useT, t as tt, type TKey } from "@/i18n";

/** A person's product usage from PostHog (GET-751), as the record's API sends it. */
type PersonProductUsage = { user: boolean; last_seen_at: string | null; active_days_30d: number | null; events_30d: number | null };
const usageTitle = (u: PersonProductUsage) =>
  [u.last_seen_at ? tt("recordPage.person.lastUsed", { date: new Date(u.last_seen_at).toLocaleDateString(appLocale("en-US"), { month: "short", day: "numeric" }) }) : null,
   u.active_days_30d != null ? tt("recordPage.person.activeDays", { days: u.active_days_30d }) : null].filter(Boolean).join(", ") || tt("recordPage.person.usesProduct");

const apiUrl = import.meta.env.VITE_API_URL ?? "";

// The panel's patch keys are the API's; the record's columns are snake_case.
const PATCH_COLUMN: Record<string, string> = {
  firstName: "first_name", lastName: "last_name", jobTitle: "job_title", linkedinUrl: "linkedin_url",
  dealStage: "deal_stage", dealValue: "deal_value",
};
const SAVE_ERROR: Record<string, TKey> = {
  invalid_email_format: "recordPage.person.invalidEmail",
  invalid_pipeline_stage: "recordPage.person.invalidStage",
  contact_already_exists: "recordPage.person.emailTaken",
};
type Tab = "overview" | "activity" | "tasks" | "pages" | "intel" | "memory";
// The whole funnel, terminals included — this feeds the record's Stage select, which is
// the manual override. Copied into a mutable array because that's what RecordOverview's
// `pipelineStages` prop takes.
const STAGES: string[] = [...ALL_PIPELINE_STAGES];

export default function PersonDetailView({
  data, onOpenCompany,
}: {
  data: any;
  onOpenCompany: (id: string) => void;
}) {
  const [tab, setTab] = useState<Tab>("overview");
  const tr = useT();
  // Edits made on this page, shown at once. The record behind them is a projection that
  // catches up within a minute, so without this an edit looked like it hadn't saved.
  const [edits, setEdits] = useState<Record<string, any>>({});
  const [editing, setEditing] = useState(false);
  useEffect(() => { setEdits({}); setEditing(false); }, [data?.contact?.id]);

  const c = { ...(data?.contact ?? {}), ...edits };
  const prediction = data?.prediction ?? null;
  const company = data?.company ?? null;
  // The newest job change memory heard (GET-1359, GET-1360), current or former.
  const change = (() => {
    const all = [...(data?.affiliations?.current ?? []), ...(data?.affiliations?.former ?? [])] as Affiliation[];
    return all.sort((a, b) => String(b.changed_at ?? b.ended_at ?? b.started_at ?? "").localeCompare(String(a.changed_at ?? a.ended_at ?? a.started_at ?? "")))[0] ?? null;
  })();
  const acts: any[] = (data?.activities ?? []).filter((a: any) => a.activity_type !== "icp_scored");
  const mems: any[] = data?.memories ?? [];
  const facts = mems.filter((m: any) => !m.metadata?.doc_type && m.intel !== false);
  const documents = mems.filter((m: any) => m.metadata?.doc_type);
  const meetingDocs = documents.filter((d: any) =>
    /meeting|call/i.test(d.metadata?.doc_type || "") || /meeting|call|sync|1:1/i.test(d.metadata?.title || ""));
  // Everything else written about this person — briefs, plans, objection prep. It used to be
  // reachable only from the Pages index, which is now a reports index (GET-349), so without this
  // it is reachable from nowhere.
  const otherDocs = documents.filter((d: any) => !meetingDocs.includes(d));

  // An edited first or last name wins over a stored full name, so adding a last name shows up.
  const editedName = "first_name" in edits || "last_name" in edits;
  const joined = [c.first_name, c.last_name].filter(Boolean).join(" ");
  const name = (editedName ? joined : "") || c.name || joined || c.email || "—";
  const title = c.job_title || null;
  const usage = (c as { product_usage?: PersonProductUsage | null }).product_usage ?? null;
  // The top bar names the person under their account, as the account page names itself under Accounts.
  const { search } = useLocation();
  useTopBarCrumbs(c.id ? [
    isPersonalList(search) ? { label: tr("recordPage.person.people"), href: "/contacts" } : { label: tr("recordPage.person.contacts"), href: "/contacts?space=company" },
    ...(company?.name && c.company_id ? [{ label: company.name as string, href: `/companies/${c.company_id}${isPersonalList(search) ? "" : "?space=company"}` }] : []),
    { label: name },
  ] : null);
  // Normalize on read: rows written before the funnel change still hold aware/
  // evaluating/proposal/client, and the Stage select has no option for those — it would
  // render blank and the first edit would silently overwrite the real stage.
  const stage = normalizeStage(c.pipeline_stage) ?? DEFAULT_STAGE;
  const icpScore: number | null = prediction?.score ?? c.icp_score ?? null;

  // Who they are to you, on the personal page only (GET-1147): an investor's or a partner's Intel
  // reads in its own sections. The Company Brain page (?space=company), prospects and customers stay as they are.
  // A teammate is ours on every page (GET-1159): no sales fields, and Intel is their memory summary
  // and what was said about them, since their calls with us file no facts.
  const isTeammate = c.relationship?.group === "teammate";
  const rel: Relationship | null = (isPersonalList(search) || isTeammate) && c.relationship && !["prospect", "customer"].includes(c.relationship.group)
    ? c.relationship : null;
  const relFacts = isTeammate ? [...facts, ...((c.teammate_mentions ?? []) as any[])] : facts;
  const teammateSummary: { text: string; at: string | null } | null = isTeammate ? (c.teammate_summary ?? null) : null;

  // Tasks owed on THIS person. Fetched on mount (not just when the tab opens) so the
  // tab can show a count, the way Activity does.
  const { session, userData } = useAuth();
  const token = session?.access_token;
  const wsId = (userData as any)?.workspace?.id;
  const [tasks, setTasks] = useState<{ open: any[]; done: any[]; meetings: any[] }>({ open: [], done: [], meetings: [] });
  const [tasksState, setTasksState] = useState<TaskListState>("loading");
  const [creatingTask, setCreatingTask] = useState(false);
  const meId = (userData as any)?.user?.id ?? null;
  // A record's own tasks are on every Cloud plan, the API plan included (GET-785): the Tasks tab and
  // Add task live here, while the Tasks PAGE (the worklist) stays the Workspace plan's. Self-host has
  // no tasks API (CLOUD_ONLY_FEATURES), so there is no tab rather than one that can only fail.
  const { selfHosted } = usePlan();
  const tasksOn = !selfHosted;
  // The person's state also carries meetings; the toggle only moves rows between open and done.
  const toggleTask = useTaskToggle(f => setTasks(t => ({ ...t, ...f({ open: t.open, done: t.done }) })));
  useEffect(() => {
    if (!token || !wsId || !c.id || !tasksOn) return;
    let cancelled = false;
    const headers = { Authorization: `Bearer ${token}` };
    // A task is this person's when it hangs on them OR is for them — "Avery to send Lena the
    // signup steps" sits on the account and belongs on Lena's page too (GET-400).
    const theirs = (arr: any[]) => (arr ?? []).filter((i: any) => i.entity_id === c.id || i.for_entity_id === c.id);
    // Read by account when the person has one: one small request instead of the workspace's
    // whole list. Without an account, the workspace list is the only reader there is.
    const taskReq = c.company_id
      ? fetch(`${apiUrl}/api/tasks/account/${c.company_id}?workspaceId=${wsId}`, { headers })
      : fetch(`${apiUrl}/api/tasks?workspaceId=${wsId}`, { headers });
    setTasksState("loading");
    taskReq
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then(d => { if (cancelled) return; setTasks(t => ({ ...t, open: theirs(d.commitments), done: theirs(d.completed) })); setTasksState("ready"); })
      .catch(() => { if (!cancelled) setTasksState("error"); });
    // Upcoming meetings come from the worklist, which is the one place the calendar is read for
    // the next two weeks. Best-effort: the Next-meeting highlight, not the tab, depends on it.
    fetch(`${apiUrl}/api/tasks?workspaceId=${wsId}`, { headers })
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (!d || cancelled) return;
        // A meeting is one per event now, so this person may be any attendee, not only the lead.
        const theirMeetings = (d.meetings ?? []).filter((m: any) => m.entity_id === c.id || (m.attendees ?? []).some((a: any) => a.entity_id === c.id));
        setTasks(t => ({ ...t, meetings: theirMeetings }));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [token, wsId, c.id, c.company_id, tasksOn]);

  const patchContact = async (key: string, value: string) => {
    if (!token || !c.id) return;
    const col = PATCH_COLUMN[key] ?? key;
    const next = key === "dealValue" ? (value === "" ? null : Number(value)) : (value?.trim() || null);
    const had = col in edits;
    const before = edits[col];
    setEdits(e => ({ ...e, [col]: next }));
    const undo = () => setEdits(e => {
      const copy = { ...e };
      if (had) copy[col] = before; else delete copy[col];
      return copy;
    });
    try {
      const r = await fetch(`${apiUrl}/api/contacts/${c.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ [key]: next }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        undo();
        toast.error(SAVE_ERROR[body?.error] ? tr(SAVE_ERROR[body.error]) : tr("recordPage.person.couldNotSaveChange"));
      }
    } catch {
      undo();
      toast.error(tr("recordPage.person.couldNotSaveChange"));
    }
  };

  // Upcoming highlights.
  const now = Date.now();
  // Next interaction = the next SCHEDULED meeting. Prefer the meetings feed (getMeetings
  // reads the meeting-scheduled observations directly and is reliable), and fall back to
  // a future meeting sitting in the raw activity feed.
  const nextMeetingRow = [...(tasks.meetings ?? [])]
    .filter((m: any) => m.status !== "cancelled" && m.when && new Date(m.when).getTime() > now)
    .sort((a: any, b: any) => new Date(a.when).getTime() - new Date(b.when).getTime())[0] || null;
  const nextMeetingAct = acts
    .filter((a: any) => /meeting/.test((a.activity_type || "").toLowerCase()) && (a.occurred_at || a.created_at) && new Date(a.occurred_at || a.created_at).getTime() > now)
    .sort((x: any, y: any) => new Date(x.occurred_at || x.created_at).getTime() - new Date(y.occurred_at || y.created_at).getTime())[0] || null;
  const nextInteraction = nextMeetingRow
    ? { when: nextMeetingRow.when as string, label: nextMeetingRow.title || tr("recordPage.person.meeting") }
    : nextMeetingAct
      ? { when: (nextMeetingAct.occurred_at || nextMeetingAct.created_at) as string, label: nextMeetingAct.title || nextMeetingAct.description || tr("recordPage.person.meeting") }
      : null;
  const nextTask = [...tasks.open].filter(t => t.due_at).sort((a, b) => new Date(a.due_at).getTime() - new Date(b.due_at).getTime())[0] || tasks.open[0] || null;

  const TABS: RecordTab<Tab>[] = [
    { id: "overview", label: tr("recordPage.tabs.overview") },
    // Overview · Activity · Profile · Memory · Tasks, as on the account (GET-1279).
    { id: "activity", label: tr("recordPage.activity.activity"), count: acts.length },
    { id: "intel", label: tr("recordPage.profile.profile") },
    { id: "memory", label: tr("recordPage.memory.memory") },
    ...(tasksOn ? [{ id: "tasks" as const, label: tr("recordPage.tasks.tasks"), count: tasksState === "ready" ? tasks.open.length : undefined }] : []),
  ];

  // The record's two panes, as the account and the deal draw them (record/RecordLayout).
  return (
    <RecordShell>
      {/* One row for who they are (no property column, so the page doesn't read as a CRM). */}
      <RecordHeader
        avatar={<EntityAvatar kind="person" name={name} email={c.email}
          photoUrl={c.photo_url || c.avatar_url || c.profile_picture_url}
          className="h-10 w-10 flex-shrink-0 rounded-full" textClassName="text-[13px] font-semibold text-muted-foreground" />}
        name={name}
        onEdit={c.id ? () => setEditing(true) : undefined}
        tag={rel?.label}
        sub={<>
          {title && <span className="truncate">{title}</span>}
          {title && company?.name && <span aria-hidden className="text-border">·</span>}
          {/* Where they stand, as memory heard it (GET-1360): "Former co-founder · left Nov 2026". */}
          {change && (
            <span title={change.source ? [change.source.source_title, change.source.said_at ? new Date(change.source.said_at).toLocaleDateString() : null].filter(Boolean).join(" · ") : undefined}
              className={cn("truncate", change.status === "former" && "text-amber-700 dark:text-amber-400")}>
              {change.label}{change.status === "former" && change.company_name && change.company_name !== company?.name ? ` · ${change.company_name}` : ""}
            </span>
          )}
          {change && company?.name && <span aria-hidden className="text-border">·</span>}
          {company?.name && (
            <button type="button" onClick={c.company_id ? () => onOpenCompany(c.company_id) : undefined}
              className="inline-flex items-center gap-1.5 text-ink-2 underline-offset-2 hover:text-foreground hover:underline">
              <AccountLogo name={company.name} domain={company.domain ?? null} size={14} className="rounded-[3px]" />{company.name}
            </button>
          )}
        </>}
        right={<>
          {c.owner_name && <span title={tr("recordPage.preview.owner")}><MemberAvatar name={c.owner_name} size={24} /></span>}
          <ReachIcons email={c.email} linkedin={c.linkedin_url} phone={c.phone} />
          {c.id && (
            <RecordMenu onEdit={() => setEditing(true)}>
              {/* Who they are to you (GET-1174) and a teammate's other address (GET-1228). */}
              <RelationshipPicker contactId={c.id} current={c.relationship ?? null} />
              <TeammatePicker contactId={c.id} meId={meId} />
              {/* Only you, or your team (GET-1346). Not for a CRM record: the CRM shares it. */}
              {c.in_crm !== true && <SharePicker contactId={c.id} shared={c.is_shared === true} />}
            </RecordMenu>
          )}
        </>}
      />
      {c.id && (
        // Name, title, company and email addresses (GET-1358). The saved fields show at once.
        <EditPersonDialog open={editing} onOpenChange={setEditing}
          person={{ id: c.id, first_name: c.first_name, last_name: c.last_name, job_title: c.job_title,
            company: c.company_id && company?.name ? { id: c.company_id, name: company.name, domain: company.domain ?? null } : null }}
          onSaved={(fields) => setEdits(e => ({ ...e, ...fields }))} />
      )}
      <RecordTabs<Tab> tabs={TABS} value={tab} onChange={setTab} label={tr("recordPage.person.tabs")} />
      <TabBody>
        {tab === "activity" ? <ActivityFeed acts={acts} />
          : tab === "tasks" ? (
              <>
                <RecordTasks
                  state={tasksState}
                  sections={taskSections(tasks.open, tasks.done)}
                  empty={tr("recordPage.person.noTasks")}
                  onToggle={toggleTask}
                  onAdd={token && wsId ? () => setCreatingTask(true) : undefined}
                  recordName={company?.name ?? name} recordDomain={company?.domain ?? null}
                />
                {token && wsId && (
                  // A task typed here hangs on this person: the API files one on a person as on a
                  // company, so it shows on their page and, through their account, on the account's.
                  <NewTaskDialog open={creatingTask} onOpenChange={setCreatingTask} token={token} workspaceId={wsId}
                    meId={meId} meName={(userData as any)?.user?.name ?? null}
                    accounts={[{ id: c.id, name, kind: "person", photoUrl: c.photo_url || c.avatar_url || c.profile_picture_url || null }]}
                    onCreated={(task, created) => { if (created) setTasks(t => ({ ...t, open: [task, ...t.open.filter(x => x.id !== task.id)] })); }} />
                )}
              </>
            )
          : tab === "pages" ? <PagesPanel documents={otherDocs} meetings={meetingDocs} />
          // One Intel for every record (GET-793): the account's and the deal's board.
          // One Intel for every record (GET-805): Current state, then Headwinds / Tailwinds / About.
          // One Profile for every record (GET-1170): what we learned from them, as a file.
          // GET-1275: by topic first (what we talk about), the facts file one click away.
          : tab === "intel" ? <TopicsProfile entityId={c.id} title={name} facts={
              <Profile title={name} recordId={c.id} object="person" facts={rel ? relFacts : facts} nameOf={id => (id === c.id ? name : null)}
                companyId={c.company_id ?? null}
                ours={c.relationship_notes?.ours} aboutUs={c.relationship_notes?.about_us} empty={tr("recordPage.person.nothingLearned")} />} />
          : tab === "memory" ? <MemoryTab entityId={c.id} />
          : (
            <div className="min-w-0 space-y-4">
              <ListCard className="min-w-0">
                <ListHeader title={tr("recordPage.rel.summary")} />
                {/* One summary per record, here on Overview (GET-1170); a teammate's is their internal one. */}
                {(c.memory_summary || teammateSummary?.text)
                  ? <p className="px-2 pb-1.5 text-[13px] leading-[1.6] text-foreground [overflow-wrap:anywhere]">{c.memory_summary || teammateSummary?.text}</p>
                  : <ListEmpty>{tr("recordPage.person.noSummary")}</ListEmpty>}
              </ListCard>
              {/* What is still to do with them, and what is coming up (GET-1279). */}
              {tasksOn && <OverviewWork name={name} tasks={tasks.open} meetings={tasks.meetings ?? []} onAllTasks={() => setTab("tasks")}
                onAddTask={token && wsId ? () => { setTab("tasks"); setCreatingTask(true); } : undefined} />}
              <FeatureRequestsCard requests={data?.feature_requests} />
              <ListCard className="min-w-0 px-4 pb-4 pt-3">
                <ActivityYear acts={acts} />
              </ListCard>
            </div>
          )}
      </TabBody>
    </RecordShell>
  );
}

/**
 * Everything written about this person: their documents, and their meeting summaries kept apart
 * because there are far more of the latter and a brief buried under them is a brief nobody finds.
 * The same shape the account page uses, for the same reason (GET-349).
 */
function PagesPanel({ documents, meetings }: { documents: any[]; meetings: any[] }) {
  const t = useT();
  if (!documents.length && !meetings.length) return <EmptyState title={t("recordPage.person.noPages")} />;
  return (
    <ListCard>
      {documents.length > 0 && (
        <>
          <SectionLabel label={t("recordPage.person.documents")} count={documents.length} />
          <MeetingsPanel docs={documents} />
        </>
      )}
      {meetings.length > 0 && (
        <>
          <SectionLabel label={t("recordPage.health.meetings")} count={meetings.length} />
          <MeetingsPanel docs={meetings} />
        </>
      )}
    </ListCard>
  );
}

function MeetingsPanel({ docs }: { docs: any[] }) {
  const t = useT();
  return (
    <>
      {docs.map((m: any) => {
        const logo = toolLogo(m.source ?? m.metadata?.source) ?? toolLogo(toolOfRef(m.metadata?.source_ref ?? m.metadata?.source_url));
        return (
          <button key={m.id} type="button" onClick={() => window.open(`/note/${m.id}`, "_blank")} className={listRowClass}>
            <ListTile>{logo ? <img src={logo} alt="" className="h-3.5 w-3.5 object-contain" /> : <FileText className="h-[13px] w-[13px]" strokeWidth={1.75} />}</ListTile>
            <ListText title={m.metadata?.title || t("recordPage.person.meeting")} />
            <ListMeta>{when(m.metadata?.date || m.created_at)}</ListMeta>
          </button>
        );
      })}
    </>
  );
}
