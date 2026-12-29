// Settings › Approvals (GET-1966): the workspace's Company Brain approval policy.
// Built strictly from SettingsKit (CLAUDE.md: one kit, no one-offs). Every member can read the
// enforced rules; authorized members propose changes to brain/GOVERNANCE.md, which go through
// the mutual review loop before taking effect.
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { SettingsBadge, SettingsGroup, SettingsRow, SettingsSelect, fieldCls, wideFieldCls } from "@/components/settings/SettingsKit";
import { brainDecisionErrorMessage, proposalGovernanceSummary } from "@/lib/brain";
import { freshAccessToken } from "@/lib/freshToken";
import { workspaceRepoKey } from "@/lib/workspaceRepo";
import { useT } from "@/i18n";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

export type ApprovalMode = "other_reviewer" | "both_reviewers" | "owner_within_scope" | "single_reviewer";
export type DisputeHandling = "keep_previous" | "escalate_meeting" | "pause_until_agreed";
export type SyncAuthority = "app_review" | "repo_tracked" | "app_mirror";
export type LinearSyncMode = "off" | "recommend" | "auto_high_confidence";

interface LinearSyncPolicyResponse {
  policy: {
    mode: LinearSyncMode;
    auto_close_threshold: number;
    recommend_threshold: number;
    table_ready?: boolean;
  };
  linear: { connected: boolean; reason?: string };
  jev_configured: boolean;
}

export interface ApprovalPolicy {
  shared_update: ApprovalMode;
  new_shared_file: ApprovalMode;
  core_governance: ApprovalMode;
  agent_shared_change: ApprovalMode;
  skill_owner_update: ApprovalMode;
  turnaround_hours: number;
  dispute_handling: DisputeHandling;
  dispute_notes: string;
  auto_accept_setup: boolean;
  sync_authority: SyncAuthority;
  silence_is_approval: false;
}

interface PendingPolicyProposal {
  id: string;
  path: string;
  reason: string | null;
  revision: string;
  created_by: string | null;
  author_name: string | null;
  overdue?: boolean;
  diff?: { op: string; text: string }[];
  governance?: {
    required_approvals?: number;
    approvals?: { user_id: string; revision: string; superseded?: boolean }[];
  } | null;
}

interface PolicyResponse {
  policy: ApprovalPolicy;
  defaults: ApprovalPolicy;
  source_path: string;
  has_custom_file: boolean;
  pending_proposal: PendingPolicyProposal | null;
  can_propose: boolean;
  can_decide: boolean;
  current_user_id: string | null;
  reviewer_count: number;
}

const RULE_KEYS: {
  key: keyof Pick<ApprovalPolicy, "shared_update" | "new_shared_file" | "core_governance" | "agent_shared_change" | "skill_owner_update">;
  allowed: ApprovalMode[];
}[] = [
  { key: "shared_update", allowed: ["other_reviewer", "both_reviewers", "single_reviewer"] },
  { key: "new_shared_file", allowed: ["other_reviewer", "both_reviewers", "single_reviewer"] },
  { key: "core_governance", allowed: ["both_reviewers", "other_reviewer"] },
  { key: "agent_shared_change", allowed: ["both_reviewers", "other_reviewer", "single_reviewer"] },
  { key: "skill_owner_update", allowed: ["owner_within_scope", "other_reviewer", "both_reviewers"] },
];

async function brainPolicyRequest<T>(workspaceId: string, token: string, path: string, init?: RequestInit): Promise<T> {
  const fresh = (await freshAccessToken().catch(() => null)) || token;
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${apiUrl}/api/brain${path}${sep}workspaceId=${encodeURIComponent(workspaceId)}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(fresh ? { Authorization: `Bearer ${fresh}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.detail || body?.error || `HTTP ${res.status}`);
  return body as T;
}

export function ApprovalsPane({ token, workspaceId }: { token: string; workspaceId: string }) {
  const t = useT();
  const cache = useQueryClient();
  const queryKey = ["brain-approval-policy", workspaceId];

  const q = useQuery({
    queryKey,
    enabled: !!workspaceId && !!token,
    queryFn: () => brainPolicyRequest<PolicyResponse>(workspaceId, token, "/policy"),
  });

  const active = q.data?.policy ?? null;
  const [draft, setDraft] = useState<ApprovalPolicy | null>(null);
  const [reason, setReason] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [busy, setBusy] = useState<null | "propose" | "accept" | "dismiss">(null);
  const [linearBusy, setLinearBusy] = useState(false);

  const linearQ = useQuery({
    queryKey: ["linear-sync-policy", workspaceId],
    enabled: !!workspaceId && !!token,
    queryFn: async () => {
      const fresh = (await freshAccessToken().catch(() => null)) || token;
      const res = await fetch(`${apiUrl}/api/linear-sync/policy?workspaceId=${encodeURIComponent(workspaceId)}`, {
        headers: fresh ? { Authorization: `Bearer ${fresh}` } : {},
      });
      if (!res.ok) return null;
      return (await res.json()) as LinearSyncPolicyResponse;
    },
  });

  const updateLinearMode = async (mode: LinearSyncMode) => {
    setLinearBusy(true);
    try {
      const fresh = (await freshAccessToken().catch(() => null)) || token;
      const res = await fetch(`${apiUrl}/api/linear-sync/policy?workspaceId=${encodeURIComponent(workspaceId)}`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          ...(fresh ? { Authorization: `Bearer ${fresh}` } : {}),
        },
        body: JSON.stringify({ mode }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body?.error || "Could not update Linear sync policy");
      }
      toast.success("Linear issue sync policy updated");
      await cache.invalidateQueries({ queryKey: ["linear-sync-policy", workspaceId] });
    } catch (e: any) {
      toast.error(e?.message || "Could not update Linear sync policy");
    } finally {
      setLinearBusy(false);
    }
  };

  useEffect(() => {
    if (active) setDraft(active);
  }, [active]);

  const dirty = useMemo(() => {
    if (!active || !draft) return false;
    return (
      active.shared_update !== draft.shared_update ||
      active.new_shared_file !== draft.new_shared_file ||
      active.core_governance !== draft.core_governance ||
      active.agent_shared_change !== draft.agent_shared_change ||
      active.skill_owner_update !== draft.skill_owner_update ||
      active.turnaround_hours !== draft.turnaround_hours ||
      active.dispute_handling !== draft.dispute_handling ||
      active.dispute_notes !== draft.dispute_notes ||
      active.auto_accept_setup !== draft.auto_accept_setup ||
      active.sync_authority !== draft.sync_authority
    );
  }, [active, draft]);

  const refresh = () => Promise.all([
    cache.invalidateQueries({ queryKey }),
    cache.invalidateQueries({ queryKey: ["brain", workspaceId] }),
    cache.invalidateQueries({ queryKey: ["brain-file", workspaceId] }),
    cache.invalidateQueries({ queryKey: ["brain-changelog", workspaceId] }),
    cache.invalidateQueries({ queryKey: ["brain-changelog-page", workspaceId] }),
    cache.invalidateQueries({ queryKey: workspaceRepoKey(workspaceId) }),
  ]);

  const modeLabel = (m: ApprovalMode) => {
    if (m === "other_reviewer") return t("settings.approvals.modes.other_reviewer");
    if (m === "both_reviewers") return t("settings.approvals.modes.both_reviewers");
    if (m === "owner_within_scope") return t("settings.approvals.modes.owner_within_scope");
    return t("settings.approvals.modes.single_reviewer");
  };

  const ruleText = (key: (typeof RULE_KEYS)[number]["key"]) => ({
    label: t(`settings.approvals.rules.${key}.label`),
    hint: t(`settings.approvals.rules.${key}.hint`),
  });

  const proposeChange = async () => {
    if (!draft) return;
    setBusy("propose");
    try {
      const clampedHours = Math.max(1, Math.min(720, Math.round(Number(draft.turnaround_hours) || 48)));
      const r = await brainPolicyRequest<{ skipped?: string | null; proposal?: unknown }>(workspaceId, token, "/policy/propose", {
        method: "POST",
        body: JSON.stringify({
          policy: { ...draft, turnaround_hours: clampedHours },
          reason: reason.trim() || t("settings.approvals.defaultReason"),
        }),
      });
      setReason("");
      await refresh();
      if (r?.skipped) {
        toast(t("settings.approvals.noChangeToast"));
      } else {
        toast.success(t("settings.approvals.proposedToast"));
      }
    } catch (e) {
      toast.error(brainDecisionErrorMessage(e) || t("settings.approvals.proposeFailed"));
    } finally {
      setBusy(null);
    }
  };

  const decidePending = async (decision: "accept" | "dismiss") => {
    const pending = q.data?.pending_proposal;
    if (!pending) return;
    setBusy(decision);
    try {
      const r = await brainPolicyRequest<{ pending_review?: boolean }>(
        workspaceId,
        token,
        `/proposals/${pending.id}/${decision}`,
        {
          method: "POST",
          body: JSON.stringify({ expected_revision: pending.revision }),
        },
      );
      await refresh();
      if (decision === "dismiss") {
        toast.success(t("settings.approvals.dismissedToast"));
      } else if (r.pending_review) {
        toast.success(t("settings.approvals.firstApprovalToast"));
      } else {
        toast.success(t("settings.approvals.approvedToast"));
      }
    } catch (e) {
      toast.error(brainDecisionErrorMessage(e) || t("settings.approvals.decisionFailed"));
    } finally {
      setBusy(null);
    }
  };

  const canPropose = !!q.data?.can_propose;
  const canDecide = !!q.data?.can_decide;
  const pending = q.data?.pending_proposal ?? null;
  const pendingSummary = pending ? proposalGovernanceSummary({
    revision: pending.revision,
    created_by: pending.created_by,
    governance: pending.governance ? {
      rule: "core_governance",
      mode: "both_reviewers",
      author_user_id: pending.created_by,
      author_kind: null,
      required_approvals: pending.governance.required_approvals ?? 1,
      revision: pending.revision,
      approvals: pending.governance.approvals,
    } : null,
  }) : null;
  const currentUserId = q.data?.current_user_id ?? null;
  const isAuthorOfPending = !!pending && !!currentUserId && pending.created_by === currentUserId;
  const alreadyApprovedByMe = !!currentUserId && !!pendingSummary?.activeReviewerIds.includes(currentUserId);
  const needsSecondReviewer = (isAuthorOfPending && (q.data?.reviewer_count ?? 0) >= 2) || alreadyApprovedByMe;
  const diffLines = (pending?.diff ?? []).filter((d) => d.op === "+" || d.op === "-").slice(0, 14);

  if (q.error) {
    return (
      <SettingsGroup title={t("settings.approvals.rulesTitle")} description={t("settings.approvals.rulesDescription")}>
        <SettingsRow label={t("settings.approvals.loadFailed")}>
          <Button size="sm" variant="outline" onClick={() => void q.refetch()}>{t("settings.approvals.retry")}</Button>
        </SettingsRow>
      </SettingsGroup>
    );
  }

  if (q.isLoading || !draft) {
    return (
      <SettingsGroup title={t("settings.approvals.rulesTitle")} description={t("settings.approvals.rulesDescription")}>
        <SettingsRow label={t("common.loading")} />
      </SettingsGroup>
    );
  }

  return (
    <>
      {pending && (
        <SettingsGroup
          title={t("settings.approvals.pendingTitle")}
          description={t("settings.approvals.pendingDescription", {
            author: pending.author_name || t("settings.approvals.teammate"),
          })}
          action={
            <div className="flex items-center gap-2">
              {pending.overdue && <SettingsBadge tone="warning">{t("settings.approvals.overdue")}</SettingsBadge>}
              {pendingSummary && pendingSummary.required > 1 && (
                <SettingsBadge tone="muted">{pendingSummary.activeCount}/{pendingSummary.required}</SettingsBadge>
              )}
              <SettingsBadge tone="warning">{t("settings.approvals.pendingBadge")}</SettingsBadge>
            </div>
          }
        >
          <SettingsRow
            label={pending.reason || t("settings.approvals.defaultReason")}
            hint={t("settings.approvals.revisionHint", { revision: pendingSummary?.shortRevision ?? pending.revision })}
          >
            {canDecide && !needsSecondReviewer && (
              <Button size="sm" disabled={!!busy} onClick={() => void decidePending("accept")}>
                <Check className="mr-1 h-3.5 w-3.5" />
                {busy === "accept" ? t("settings.approvals.approving") : t("settings.approvals.approve")}
              </Button>
            )}
            {needsSecondReviewer && (
              <SettingsBadge tone="muted">{t("settings.approvals.waitingOtherReviewer")}</SettingsBadge>
            )}
            {canDecide && (
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void decidePending("dismiss")}>
                <X className="mr-1 h-3.5 w-3.5" />
                {t("settings.approvals.dismiss")}
              </Button>
            )}
          </SettingsRow>
          {diffLines.length > 0 && (
            <div className="bg-muted/25 px-4 py-3 font-mono text-[11.5px] leading-relaxed">
              {diffLines.map((line, i) => (
                <div
                  key={`${line.op}-${i}`}
                  className={line.op === "+" ? "text-emerald-700 dark:text-emerald-400" : "text-risk"}
                >
                  {line.op} {line.text}
                </div>
              ))}
            </div>
          )}
        </SettingsGroup>
      )}

      <SettingsGroup
        title={t("settings.approvals.rulesTitle")}
        description="Choose who must approve Company Brain changes."
        action={
          <SettingsBadge tone="muted">
            {t("settings.approvals.reviewersCount", { count: q.data?.reviewer_count ?? 1 })}
          </SettingsBadge>
        }
      >
        {RULE_KEYS.map(({ key, allowed }) => {
          const text = ruleText(key);
          return (
            <SettingsRow key={key} label={text.label} hint={text.hint}>
              <SettingsSelect<ApprovalMode>
                label={text.label}
                value={draft[key]}
                disabled={!canPropose || !!busy}
                onChange={(v) => setDraft((prev) => (prev ? { ...prev, [key]: v } : prev))}
                options={allowed.map((m) => ({ value: m, label: modeLabel(m) }))}
              />
            </SettingsRow>
          );
        })}
      </SettingsGroup>

      <SettingsGroup
        title="Review defaults"
        description="Turnaround, disputes, and Git sync authority."
      >
        <SettingsRow
          htmlFor="approval-turnaround"
          label={t("settings.approvals.turnaroundLabel")}
          hint="Target review window before a proposal is marked overdue."
        >
          <div className="flex items-center gap-2">
            <input
              id="approval-turnaround"
              type="number"
              min={1}
              max={720}
              disabled={!canPropose || !!busy}
              value={draft.turnaround_hours}
              onChange={(e) => {
                const n = Number(e.target.value);
                setDraft((prev) => (prev ? { ...prev, turnaround_hours: Number.isFinite(n) ? n : 48 } : prev));
              }}
              className={fieldCls + " sm:w-[96px]"}
            />
            <span className="text-[12px] text-muted-foreground">{t("settings.approvals.hours")}</span>
          </div>
        </SettingsRow>

        <SettingsRow
          label={t("settings.approvals.disputeLabel")}
          hint="What happens when reviewers disagree."
        >
          <SettingsSelect<DisputeHandling>
            label={t("settings.approvals.disputeLabel")}
            value={draft.dispute_handling}
            disabled={!canPropose || !!busy}
            onChange={(v) => setDraft((prev) => (prev ? { ...prev, dispute_handling: v } : prev))}
            options={[
              { value: "keep_previous", label: t("settings.approvals.disputes.keep_previous") },
              { value: "escalate_meeting", label: t("settings.approvals.disputes.escalate_meeting") },
              { value: "pause_until_agreed", label: t("settings.approvals.disputes.pause_until_agreed") },
            ]}
          />
        </SettingsRow>

        <SettingsRow
          label={t("settings.approvals.syncAuthorityLabel")}
          hint="Where approved Brain changes are finalized."
        >
          <SettingsSelect<SyncAuthority>
            label={t("settings.approvals.syncAuthorityLabel")}
            value={draft.sync_authority ?? "app_review"}
            disabled={!canPropose || !!busy}
            onChange={(v) => setDraft((prev) => (prev ? { ...prev, sync_authority: v } : prev))}
            options={[
              { value: "app_review", label: t("settings.approvals.syncAuthorities.app_review") },
              { value: "repo_tracked", label: t("settings.approvals.syncAuthorities.repo_tracked") },
              { value: "app_mirror", label: t("settings.approvals.syncAuthorities.app_mirror") },
            ]}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title="Linear issue sync"
        description="End-of-day check comparing Slack, email, and call activity against open Linear issues with confidence scoring."
        action={
          <div className="flex items-center gap-1.5">
            <SettingsBadge tone={linearQ.data?.linear?.connected ? "positive" : "muted"}>
              {linearQ.data?.linear?.connected ? "Linear connected" : "Linear not connected"}
            </SettingsBadge>
            <SettingsBadge tone={linearQ.data?.jev_configured ? "positive" : "warning"}>
              {linearQ.data?.jev_configured ? "Scoring ready" : "Needs OPENROUTER_API_KEY"}
            </SettingsBadge>
          </div>
        }
      >
        <SettingsRow
          label="When Root detects a completed issue"
          hint="Recommendations appear in Changelog → Proposed with the exact quote and confidence %. Auto-close applies at ≥ 90% and stays reversible."
        >
          <SettingsSelect<LinearSyncMode>
            label="Linear issue sync mode"
            value={linearQ.data?.policy?.mode ?? "recommend"}
            disabled={linearBusy || !canPropose}
            onChange={(v) => void updateLinearMode(v)}
            options={[
              { value: "off", label: "Off" },
              { value: "recommend", label: "Always recommend" },
              { value: "auto_high_confidence", label: "Auto-close ≥ 90% confidence" },
            ]}
          />
        </SettingsRow>
      </SettingsGroup>

      <div className="mb-7">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-muted-foreground hover:text-foreground"
        >
          {showAdvanced ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
          Advanced policy
        </button>

        {showAdvanced && (
          <SettingsGroup className="mt-2.5">
            <SettingsRow
              htmlFor="approval-dispute-notes"
              label={t("settings.approvals.disputeNotesLabel")}
              hint={t("settings.approvals.disputeNotesHint")}
            >
              <input
                id="approval-dispute-notes"
                type="text"
                disabled={!canPropose || !!busy}
                value={draft.dispute_notes}
                onChange={(e) => setDraft((prev) => (prev ? { ...prev, dispute_notes: e.target.value } : prev))}
                className={fieldCls + " sm:w-[280px]"}
              />
            </SettingsRow>

            <SettingsRow
              label={t("settings.approvals.setupAutoAcceptLabel")}
              hint={t("settings.approvals.setupAutoAcceptHint")}
            >
              <SettingsSelect<"off" | "on">
                label={t("settings.approvals.setupAutoAcceptLabel")}
                value={draft.auto_accept_setup ? "on" : "off"}
                disabled={!canPropose || !!busy}
                onChange={(v) => setDraft((prev) => (prev ? { ...prev, auto_accept_setup: v === "on" } : prev))}
                options={[
                  { value: "off", label: t("settings.approvals.setupAutoAcceptOff") },
                  { value: "on", label: t("settings.approvals.setupAutoAcceptOn") },
                ]}
              />
            </SettingsRow>

            <SettingsRow
              label={t("settings.approvals.silenceLabel")}
              hint={t("settings.approvals.silenceHint")}
            >
              <SettingsBadge tone="positive">{t("settings.approvals.silenceBadge")}</SettingsBadge>
            </SettingsRow>

            <SettingsRow
              label={t("settings.approvals.sourceLabel")}
              hint={t("settings.approvals.sourceHint")}
            >
              <span className="font-mono text-[12px] text-muted-foreground">{q.data?.source_path ?? "brain/GOVERNANCE.md"}</span>
            </SettingsRow>
          </SettingsGroup>
        )}
      </div>

      {dirty && canPropose && (
        <SettingsGroup
          title={t("settings.approvals.reviewSubmitTitle")}
          description={t("settings.approvals.reviewSubmitHint")}
        >
          <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center">
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("settings.approvals.reasonPlaceholder")}
              className={wideFieldCls + " flex-1"}
            />
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => { setDraft(active); setReason(""); }}>
                {t("common.cancel")}
              </Button>
              <Button size="sm" disabled={!!busy} onClick={() => void proposeChange()}>
                {busy === "propose" ? t("settings.approvals.proposing") : t("settings.approvals.proposeButton")}
              </Button>
            </div>
          </div>
        </SettingsGroup>
      )}
    </>
  );
}
