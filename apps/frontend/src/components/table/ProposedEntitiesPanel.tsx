import { useState, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  GitMerge,
  Globe,
  Loader2,
  Mail,
  Search,
  Sparkles,
  UserRound,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { faviconUrl } from "@/lib/externalImages";
import { mentionKindMeta } from "@/lib/mentionKinds";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

export type ProposedKind = "company" | "person";

export interface ProposedMention {
  id: string;
  kind: string;
  summary: string;
  quote: string;
  mentionedBy: string | null;
  sourceLabel: string;
  sourceRef: string | null;
  date: string | null;
}

export interface ProposedEntity {
  id: string;
  type: ProposedKind;
  name: string;
  domain: string | null;
  email: string | null;
  jobTitle: string | null;
  companyName: string | null;
  mentionKind: string;
  summary: string | null;
  quote: string | null;
  mentionedBy: string | null;
  sourceLabel: string;
  sourceRef: string | null;
  mentionCount: number;
  mentions: ProposedMention[];
  createdAt: string;
  lastMentionedAt: string;
}

const MENTION_KIND_UNUSED = null;
void MENTION_KIND_UNUSED;

function fmtDate(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(appLocale("en-US"), {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}

function endpointBase(kind: ProposedKind): string {
  return kind === "company" ? "/api/companies" : "/api/contacts";
}

export function proposedQueryKey(kind: ProposedKind, workspaceId: string) {
  return ["proposed-entities", kind, workspaceId] as const;
}

export function useProposedEntities(kind: ProposedKind, workspaceId: string, token?: string | null) {
  return useQuery<{ entities: ProposedEntity[]; total: number }>({
    queryKey: proposedQueryKey(kind, workspaceId),
    enabled: !!token && !!workspaceId,
    staleTime: 30_000,
    queryFn: async () => {
      const r = await fetch(
        `${apiUrl}${endpointBase(kind)}/proposed?workspaceId=${encodeURIComponent(workspaceId)}&limit=100`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!r.ok) return { entities: [], total: 0 };
      const data = await r.json();
      return {
        entities: Array.isArray(data?.entities) ? data.entities : [],
        total: typeof data?.total === "number" ? data.total : 0,
      };
    },
  });
}

function MergeTargetPicker({
  kind,
  workspaceId,
  token,
  proposedId,
  proposedName,
  disabled,
  onMerged,
}: {
  kind: ProposedKind;
  workspaceId: string;
  token: string;
  proposedId: string;
  proposedName: string;
  disabled: boolean;
  onMerged: (targetId: string, targetName: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [mergingId, setMergingId] = useState<string | null>(null);

  const { data: candidates = [], isFetching } = useQuery<{ id: string; name: string; sub: string | null }[]>({
    queryKey: ["proposed-merge-targets", kind, workspaceId, search],
    enabled: open && !!token && !!workspaceId,
    staleTime: 10_000,
    queryFn: async () => {
      const headers = { Authorization: `Bearer ${token}` };
      if (kind === "company") {
        const qs = new URLSearchParams({ workspaceId, limit: "15" });
        if (search.trim()) qs.set("q", search.trim());
        const r = await fetch(`${apiUrl}/api/companies/list?${qs}`, { headers });
        if (!r.ok) return [];
        const d = await r.json();
        return (d?.companies ?? [])
          .filter((c: { id?: string }) => c.id && c.id !== proposedId)
          .map((c: { id: string; name?: string | null; domain?: string | null }) => ({
            id: c.id,
            name: c.name || c.domain || "Company",
            sub: c.domain || null,
          }));
      }
      const qs = new URLSearchParams({ workspaceId, limit: "15" });
      if (search.trim()) qs.set("search", search.trim());
      const r = await fetch(`${apiUrl}/api/contacts?${qs}`, { headers });
      if (!r.ok) return [];
      const d = await r.json();
      return (d?.contacts ?? [])
        .filter((c: { id?: string }) => c.id && c.id !== proposedId)
        .map((c: { id: string; name?: string | null; first_name?: string | null; last_name?: string | null; email?: string | null; company?: string | null }) => {
          const full = c.name || [c.first_name, c.last_name].filter(Boolean).join(" ").trim() || c.email || "Person";
          return {
            id: c.id,
            name: full,
            sub: c.email || c.company || null,
          };
        });
    },
  });

  const handlePick = async (target: { id: string; name: string }) => {
    setMergingId(target.id);
    try {
      const r = await fetch(`${apiUrl}${endpointBase(kind)}/${proposedId}/proposed/merge`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ workspaceId, targetId: target.id }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.error(d?.error === "view_only" ? "You have view-only access" : "Could not merge record");
        return;
      }
      setOpen(false);
      setSearch("");
      onMerged(target.id, target.name);
    } catch {
      toast.error("Could not merge record");
    } finally {
      setMergingId(null);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-50"
        >
          <GitMerge className="size-3.5 text-muted-foreground" strokeWidth={1.7} />
          <span>Merge</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-2">
        <div className="mb-1.5 px-1 text-[11px] font-medium text-muted-foreground">
          Merge “{proposedName}” into existing {kind === "company" ? "company" : "person"}
        </div>
        <label className="mb-1.5 flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-[12.5px] focus-within:border-foreground/30">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={kind === "company" ? "Search companies…" : "Search people…"}
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/70"
            autoFocus
          />
        </label>
        <div className="max-h-56 overflow-y-auto">
          {isFetching && candidates.length === 0 ? (
            <div className="flex items-center justify-center py-6 text-[12px] text-muted-foreground">
              <Loader2 className="mr-1.5 size-3.5 animate-spin" />
              Searching…
            </div>
          ) : candidates.length === 0 ? (
            <div className="py-5 text-center text-[12px] text-muted-foreground">
              No matching {kind === "company" ? "companies" : "people"} found
            </div>
          ) : (
            candidates.map((c) => (
              <button
                key={c.id}
                type="button"
                disabled={mergingId !== null}
                onClick={() => void handlePick(c)}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[12.5px] transition-colors hover:bg-hover disabled:opacity-50"
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">{c.name}</div>
                  {c.sub && <div className="truncate text-[11px] text-muted-foreground">{c.sub}</div>}
                </div>
                {mergingId === c.id && <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />}
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ProposedEntityCard({
  entity,
  kind,
  workspaceId,
  token,
  onMutated,
  onOpenEntity,
}: {
  entity: ProposedEntity;
  kind: ProposedKind;
  workspaceId: string;
  token: string;
  onMutated: () => void;
  onOpenEntity?: (id: string, name?: string) => void;
}) {
  const [busy, setBusy] = useState<"confirm" | "dismiss" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [faviconErr, setFaviconErr] = useState(false);

  const kindMeta = mentionKindMeta(entity.mentionKind);
  const fav = kind === "company" && entity.domain && !faviconErr ? faviconUrl(entity.domain, 32) : null;
  const extraMentions = entity.mentions.slice(1);

  const handleConfirm = async () => {
    setBusy("confirm");
    try {
      const r = await fetch(`${apiUrl}${endpointBase(kind)}/${entity.id}/proposed/confirm`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ workspaceId, shared: true }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.error(d?.error === "view_only" ? "You have view-only access" : "Could not confirm record");
        return;
      }
      onMutated();
      toast.success(`Added ${entity.name} to ${kind === "company" ? "Companies" : "People"}`, {
        action: onOpenEntity
          ? { label: "Open", onClick: () => onOpenEntity(entity.id, entity.name) }
          : undefined,
      });
    } catch {
      toast.error("Could not confirm record");
    } finally {
      setBusy(null);
    }
  };

  const handleDismiss = async () => {
    setBusy("dismiss");
    try {
      const r = await fetch(`${apiUrl}${endpointBase(kind)}/${entity.id}/proposed/dismiss`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ workspaceId }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.error(d?.error === "view_only" ? "You have view-only access" : "Could not dismiss record");
        return;
      }
      onMutated();
      toast.success(`Dismissed ${entity.name}`);
    } catch {
      toast.error("Could not dismiss record");
    } finally {
      setBusy(null);
    }
  };

  return (
    <tr className="group border-b border-hairline transition-colors hover:bg-hover/60">
      <td className="py-2.5 pl-4 pr-3 align-middle">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-md border border-hairline bg-muted/40 text-[11px] font-semibold text-foreground/80">
            {fav ? (
              <img
                src={fav}
                alt=""
                referrerPolicy="no-referrer"
                onError={() => setFaviconErr(true)}
                className="size-3.5 object-contain"
              />
            ) : kind === "company" ? (
              <Building2 className="size-3.5 text-muted-foreground" strokeWidth={1.6} />
            ) : (
              <UserRound className="size-3.5 text-muted-foreground" strokeWidth={1.6} />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13px] font-medium text-foreground">{entity.name}</span>
              {entity.mentionCount > 1 && (
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{entity.mentionCount}×</span>
              )}
            </div>
            {(entity.domain || entity.email || entity.companyName || entity.jobTitle) && (
              <div className="truncate text-[11.5px] text-muted-foreground">
                {[entity.jobTitle, kind === "person" ? entity.companyName : null, entity.domain, entity.email].filter(Boolean).join(" · ")}
              </div>
            )}
          </div>
        </div>
      </td>
      <td className="px-3 py-2.5 align-middle">
        {kindMeta ? (
          <span className={cn("inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium", kindMeta.cls)}>
            {kindMeta.label}
          </span>
        ) : (
          <span className="inline-flex items-center rounded-md border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
            Proposed
          </span>
        )}
      </td>
      <td className="max-w-[360px] px-3 py-2.5 align-middle">
        <div className="truncate text-[12.5px] text-foreground/90">
          {entity.summary || (entity.quote ? `“${entity.quote}”` : "—")}
        </div>
        {entity.summary && entity.quote && (
          <div className="mt-0.5 truncate text-[11.5px] italic text-muted-foreground">“{entity.quote}”</div>
        )}
        {extraMentions.length > 0 && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
          >
            {expanded ? <ChevronUp className="size-3" /> : <ChevronDown className="size-3" />}
            <span>{expanded ? "Hide" : `+${extraMentions.length} more`}</span>
          </button>
        )}
        {expanded && extraMentions.length > 0 && (
          <div className="mt-1.5 space-y-1 border-l border-hairline pl-2.5 text-[11.5px] text-muted-foreground">
            {extraMentions.map((m) => (
              <div key={m.id} className="truncate">{m.summary || m.quote}</div>
            ))}
          </div>
        )}
      </td>
      <td className="whitespace-nowrap px-3 py-2.5 align-middle text-[12px] text-muted-foreground">
        <div>{entity.lastMentionedAt ? fmtDate(entity.lastMentionedAt) : "—"}</div>
        {(entity.mentionedBy || entity.sourceLabel) && (
          <div className="truncate text-[11px] opacity-75">
            {[entity.mentionedBy, entity.sourceLabel].filter(Boolean).join(" · ")}
          </div>
        )}
      </td>
      <td className="whitespace-nowrap py-2.5 pl-3 pr-4 text-right align-middle">
        <div className="inline-flex items-center gap-1">
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleConfirm()}
            className="inline-flex h-6 items-center gap-1 rounded-md bg-foreground px-2 text-[11.5px] font-medium text-background transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {busy === "confirm" ? <Loader2 className="size-3 animate-spin" /> : <Check className="size-3" strokeWidth={2} />}
            <span>Confirm</span>
          </button>
          <MergeTargetPicker
            kind={kind}
            workspaceId={workspaceId}
            token={token}
            proposedId={entity.id}
            proposedName={entity.name}
            disabled={busy !== null}
            onMerged={(targetId, targetName) => {
              onMutated();
              toast.success(`Merged ${entity.name} into ${targetName}`, {
                action: onOpenEntity ? { label: "Open", onClick: () => onOpenEntity(targetId, targetName) } : undefined,
              });
            }}
          />
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleDismiss()}
            title="Dismiss proposed record"
            className="inline-flex h-6 items-center rounded-md px-1.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50"
          >
            {busy === "dismiss" ? <Loader2 className="size-3 animate-spin" /> : <X className="size-3.5" />}
          </button>
        </div>
      </td>
    </tr>
  );
}

export function ProposedEntitiesPanel({
  kind,
  search = "",
  onOpenEntity,
}: {
  kind: ProposedKind;
  search?: string;
  onOpenEntity?: (id: string, name?: string) => void;
}) {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = (userData as { workspace?: { id?: string } })?.workspace?.id ?? "";
  const queryClient = useQueryClient();
  const [scanning, setScanning] = useState(false);

  const { data, isLoading } = useProposedEntities(kind, workspaceId, token);
  const entities = data?.entities ?? [];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return entities;
    return entities.filter((e) =>
      [e.name, e.domain, e.email, e.jobTitle, e.companyName, e.summary, e.quote, e.mentionedBy]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(q),
    );
  }, [entities, search]);

  const handleMutated = () => {
    void queryClient.invalidateQueries({ queryKey: proposedQueryKey(kind, workspaceId) });
    if (kind === "company") {
      void queryClient.invalidateQueries({ queryKey: ["companies-list", workspaceId] });
    } else {
      void queryClient.invalidateQueries({ queryKey: ["contacts"] });
    }
  };

  const handleScanMentions = async () => {
    if (!token || !workspaceId || scanning) return;
    setScanning(true);
    try {
      const r = await fetch(`${apiUrl}/api/voice/mentions/scan`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ workspaceId }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        toast.error("Mention scan failed");
        return;
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: proposedQueryKey("company", workspaceId) }),
        queryClient.invalidateQueries({ queryKey: proposedQueryKey("person", workspaceId) }),
      ]);
      const created = Number(d?.created || 0);
      if (created > 0) {
        const parts: string[] = [];
        if (d?.companiesCreated) parts.push(`${d.companiesCreated} ${d.companiesCreated === 1 ? "company" : "companies"}`);
        if (d?.peopleCreated) parts.push(`${d.peopleCreated} ${d.peopleCreated === 1 ? "person" : "people"}`);
        toast.success(parts.length ? `Found ${parts.join(" & ")}` : `Found ${created} new ${created === 1 ? "mention" : "mentions"}`);
      } else {
        toast.info("No new third-party mentions found in recent calls");
      }
    } catch {
      toast.error("Mention scan failed");
    } finally {
      setScanning(false);
    }
  };

  const noun = kind === "company" ? "companies" : "people";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex flex-shrink-0 items-center justify-between gap-3 border-b border-hairline bg-card/60 px-4 py-2 text-[12px] text-muted-foreground">
        <span>
          Mentioned in calls or notes without a direct interaction yet — confirm, merge, or dismiss.
        </span>
        <button
          type="button"
          disabled={scanning}
          onClick={() => void handleScanMentions()}
          className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-hover disabled:opacity-50"
        >
          {scanning ? (
            <Loader2 className="size-3 animate-spin text-muted-foreground" />
          ) : (
            <Sparkles className="size-3 text-amber-600 dark:text-amber-400" strokeWidth={1.7} />
          )}
          <span>{scanning ? "Scanning…" : "Scan recent calls"}</span>
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        {isLoading ? (
          <div className="flex items-center justify-center py-14 text-[13px] text-muted-foreground">
            <Loader2 className="mr-2 size-4 animate-spin" />
            Loading proposed {noun}…
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-16 text-center">
            <div className="text-[13.5px] font-medium text-foreground">
              {search.trim() ? `No proposed ${noun} matching “${search.trim()}”` : `No proposed ${noun} yet`}
            </div>
            <p className="mx-auto mt-1 max-w-md text-[12.5px] text-muted-foreground">
              {kind === "company"
                ? "Third-party companies mentioned on calls or in emails land here for quick review."
                : "Third-party people mentioned in conversations without a direct invite land here for quick review."}
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 z-10 border-b border-hairline bg-card text-[11.5px] font-medium text-muted-foreground">
              <tr>
                <th className="py-2 pl-4 pr-3 font-medium">{kind === "company" ? "Company" : "Name"}</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 font-medium">Context</th>
                <th className="px-3 py-2 font-medium">Last mentioned</th>
                <th className="py-2 pl-3 pr-4 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((entity) => (
                <ProposedEntityCard
                  key={entity.id}
                  entity={entity}
                  kind={kind}
                  workspaceId={workspaceId}
                  token={token}
                  onMutated={handleMutated}
                  onOpenEntity={onOpenEntity}
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
