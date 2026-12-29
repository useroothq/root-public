// Settings › Repository (GET-1441, was Settings › Repo, GET-668): the workspace's GitHub repo, where the
// GTM Brain (brain/, GET-1415) and the company's shared files (GET-1037) live as the company's own.
// Drawn with the settings kit like every page. Connected: the repo, branch and folders linked to GitHub,
// the last sync, Sync now, and what syncs and what never does. Not connected: one Connect GitHub (a
// fine-grained token, the shared popup) and a one-line hint. Members read it; an owner or admin
// connects and disconnects. The API is /api/context/repo (lib/workspaceRepo).
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowUpRight, Clock, FolderGit2, GitBranch, Github, RefreshCw, ShieldCheck } from "lucide-react";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { SettingsBadge, SettingsGroup, SettingsRow } from "@/components/settings/SettingsKit";
import { knowledgeRequest } from "@/lib/knowledge";
import { brainFileHref } from "@/lib/brain";
import { companyFolder, firstSyncLine, newRepoUrl, repoUrl, syncModeOf, workspaceRepoKey, type FirstSync, type WorkspaceRepoConflict, type WorkspaceRepoState } from "@/lib/workspaceRepo";
import { useAuth } from "@/contexts/AuthContext";
import { when } from "@/lib/format";
import { useT } from "@/i18n";

const TOKEN_HELP = "https://github.com/settings/personal-access-tokens/new";

export function RepositoriesPane({ token, workspaceId }: { token: string; workspaceId: string }) {
  const t = useT();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const key = workspaceRepoKey(workspaceId);
  const q = useQuery({
    queryKey: key, enabled: !!workspaceId && !!token,
    // A plan without the repo, or an API that cannot read it, reads as not connected.
    queryFn: () => knowledgeRequest<WorkspaceRepoState>(workspaceId, token, "/repo").catch(() => ({ repo: null, can_manage: false, conflicts: [], sync_authority: "app_review" as const })),
  });
  const [form, setForm] = useState({ repo: "", branch: "", token: "" });
  // A clean home for the Brain (GET-1543): a new private repo (made on GitHub's own page), or an existing
  // one where we only ever write inside brain/ and the company folder.
  const [kind, setKind] = useState<"new" | "existing">("new");
  const company = String((useAuth().userData as { workspace?: { name?: string } } | null)?.workspace?.name ?? "");
  const [busy, setBusy] = useState<null | "connect" | "sync" | "disconnect">(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const repo = q.data?.repo ?? null;
  const manage = !!q.data?.can_manage;
  const conflicts: WorkspaceRepoConflict[] = q.data?.conflicts ?? [];
  const syncAuthority = q.data?.sync_authority ?? "app_review";
  const refresh = () => cache.invalidateQueries({ queryKey: key });
  const req = <T,>(path: string, method: string, body?: unknown) =>
    knowledgeRequest<T>(workspaceId, token, path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

  const connect = async () => {
    setBusy("connect");
    try {
      const r = await req<{ first_sync?: FirstSync & { background?: boolean } }>("/repo", "POST", { repo: form.repo.trim(), token: form.token.trim(), branch: form.branch.trim() || null });
      setForm({ repo: "", branch: "", token: "" });
      setConnectOpen(false);
      await refresh();
      if (r?.first_sync?.background) {
        toast.success("Connected — syncing your repo in the background.");
      } else {
        toast.success(firstSyncLine(r?.first_sync ?? null));
      }
    } catch (e) { toast.error((e as Error).message || t("settings.repository.connectFailed")); }
    finally { setBusy(null); }
  };
  const syncNow = async () => {
    setBusy("sync");
    try {
      const r = await req<{ conflicts?: WorkspaceRepoConflict[] }>("/repo/sync", "POST");
      await refresh();
      const count = r?.conflicts?.length ?? 0;
      if (count > 0) {
        toast.error(t("settings.repository.syncConflictToast", { count }));
      } else {
        toast.success(t("settings.repository.synced"));
      }
    } catch (e) { toast.error((e as Error).message || t("settings.repository.syncFailedToast")); }
    finally { setBusy(null); }
  };
  const disconnect = async () => {
    setBusy("disconnect");
    try { await req("/repo", "DELETE"); await refresh(); toast.success(t("settings.repository.disconnected")); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(null); setConfirmOpen(false); }
  };

  const validRepo = /^[^/\s]+\/[^/\s]+$/.test(form.repo.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\/$/, ""));
  const folder = repo ? companyFolder(repo) : "Playbooks";
  const mode = repo ? syncModeOf(repo) : null;
  const modeLine = mode === "push" ? t("settings.repository.modePush") : mode === "hourly" ? t("settings.repository.modeHourly") : mode === "manual" ? t("settings.repository.modeManual") : undefined;
  const link = (href: string, label: ReactNode) => (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[12.5px] text-foreground hover:underline">
      {label}<ArrowUpRight className="h-3 w-3 text-muted-foreground" strokeWidth={1.8} />
    </a>
  );

  return (
    <>
      <SettingsGroup title={t("settings.repository.title")} description={t("settings.repository.line")}
        action={repo && manage ? (
          <Button size="sm" variant="ghost" className="text-muted-foreground" disabled={!!busy} onClick={() => setConfirmOpen(true)}>{t("settings.repository.disconnect")}</Button>
        ) : undefined}>
        {q.isLoading ? (
          <SettingsRow label={t("common.loading")} />
        ) : repo ? (
          <>
            <SettingsRow icon={<Github />} label={link(repoUrl(repo), repo.repo)}
              hint={repo.sync_status === "error"
                ? <span className="text-risk">{t("settings.repository.syncFailed", { error: repo.last_error ?? t("settings.repository.unknownError") })}</span>
                : repo.sync_status === "conflict" || conflicts.length > 0
                  ? <span className="text-amber-700 dark:text-amber-300">{repo.last_error || t("settings.repository.conflictHint", { count: conflicts.length })}</span>
                  : t("settings.repository.connectedHint")}>
              <div className="flex items-center gap-2">
                {repo.sync_status === "error" && <SettingsBadge tone="risk">{t("settings.repository.statusFailed")}</SettingsBadge>}
                {(repo.sync_status === "conflict" || conflicts.length > 0) && repo.sync_status !== "error" && (
                  <SettingsBadge tone="warning">{t("settings.repository.statusConflict")}</SettingsBadge>
                )}
                {repo.sync_status === "ok" && conflicts.length === 0 && (
                  <SettingsBadge tone="positive">{t("settings.repository.statusOk")}</SettingsBadge>
                )}
                <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void syncNow()}>
                  <RefreshCw className={busy === "sync" ? "animate-spin" : undefined} />
                  {busy === "sync"
                    ? t("settings.repository.syncing")
                    : repo.sync_status === "error" || repo.sync_status === "conflict"
                      ? t("settings.repository.retrySync")
                      : t("settings.repository.syncNow")}
                </Button>
              </div>
            </SettingsRow>
            <SettingsRow icon={<GitBranch />} label={t("settings.repository.branch")}>
              <span className="font-mono text-[12.5px] text-ink-2">{repo.branch}</span>
            </SettingsRow>
            <SettingsRow icon={<ShieldCheck />} label={t("settings.repository.authorityLabel")} hint={t("settings.repository.authorityHint")}>
              <span className="text-[12.5px] font-medium text-ink-2">
                {t(`settings.approvals.syncAuthorities.${syncAuthority}`)}
              </span>
            </SettingsRow>
            <SettingsRow icon={<FolderGit2 />} label={t("settings.repository.folders")}>
              <span className="flex flex-wrap items-center gap-3">{link(repoUrl(repo, "brain"), "brain/")}{link(repoUrl(repo, folder), `${folder}/`)}</span>
            </SettingsRow>
            <SettingsRow icon={<Clock />} label={t("settings.repository.lastSync")} hint={modeLine}>
              <span className="text-[13px] text-ink-2">{repo.last_synced_at ? when(repo.last_synced_at) : t("settings.repository.notYet")}</span>
            </SettingsRow>
          </>
        ) : (
          <SettingsRow icon={<Github />} label={t("settings.repository.notConnected")}
            hint={manage ? t("settings.repository.connectHint") : t("settings.repository.adminConnects")}>
            {manage && <Button size="sm" onClick={() => setConnectOpen(true)}>{t("settings.repository.connect")}</Button>}
          </SettingsRow>
        )}
      </SettingsGroup>

      {conflicts.length > 0 && (
        <SettingsGroup
          title={t("settings.repository.conflictsTitle")}
          description={t("settings.repository.conflictsDesc")}
          action={<SettingsBadge tone="warning">{conflicts.length}</SettingsBadge>}
        >
          {conflicts.map((c) => (
            <SettingsRow
              key={c.proposal_id}
              icon={<AlertTriangle className="text-amber-600 dark:text-amber-400" />}
              label={<span className="font-mono text-[12.5px]">{c.path.replace(/^brain\//, "")}</span>}
              hint={
                <span>
                  {c.commit_author ? `${c.commit_author}: ` : ""}
                  {c.commit_message || t("settings.repository.conflictDefaultMsg")}
                  {" · "}
                  {t("settings.repository.conflictAuthoritative", { side: c.authoritative === "repo" ? "GitHub" : "Brain" })}
                </span>
              }
            >
              <Button size="sm" variant="outline" onClick={() => navigate(brainFileHref(c.path))}>
                {t("settings.repository.resolveConflict")}
              </Button>
            </SettingsRow>
          ))}
        </SettingsGroup>
      )}

      {/* Connect: the shared popup. A fine-grained token for this one repo. */}
      <Dialog open={connectOpen} onOpenChange={(o) => { if (!busy) setConnectOpen(o); }}>
        <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-[480px]">
          <DialogHeader className="border-b border-hairline px-5 py-3.5 text-left">
            <DialogTitle className="flex items-center gap-2"><Github className="h-4 w-4" strokeWidth={1.8} />{t("settings.repository.connectTitle")}</DialogTitle>
            <DialogDescription className="sr-only">{t("settings.repository.connectDesc")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 px-5 py-4">
            <div role="radiogroup" aria-label={t("settings.repository.whereTitle")} className="grid grid-cols-2 gap-2">
              {(["new", "existing"] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)}
                  className={`rounded-lg border px-3 py-2.5 text-left transition-colors ${kind === k ? "border-foreground/40 bg-card" : "border-hairline hover:bg-hover"}`}>
                  <span className="block text-[13px] font-medium">{k === "new" ? t("settings.repository.modeNew") : t("settings.repository.modeExisting")}</span>
                  <span className="mt-0.5 block text-[11.5px] leading-snug text-muted-foreground">{k === "new" ? t("settings.repository.modeNewHint") : t("settings.repository.modeExistingShort")}</span>
                </button>
              ))}
            </div>
            {kind === "new" ? (
              <p className="text-[12px] leading-relaxed text-muted-foreground">
                {t("settings.repository.newSteps")}{" "}
                <a href={newRepoUrl(company)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-ink-2 underline underline-offset-2 hover:text-foreground">
                  {t("settings.repository.createOnGitHub")}<ArrowUpRight className="h-3 w-3" />
                </a>
              </p>
            ) : (
              <p className="text-[12px] leading-relaxed text-muted-foreground">{t("settings.repository.modeExistingHint", { folder: "Playbooks" })}</p>
            )}
            <Field id="repo-name" label={t("settings.repository.repository")}>
              <Input id="repo-name" autoFocus value={form.repo} onChange={(e) => setForm({ ...form, repo: e.target.value })}
                placeholder="owner/name" className="h-9 rounded-lg bg-card font-mono text-[12.5px]" />
            </Field>
            <Field id="repo-branch" label={t("settings.repository.branch")} hint={t("settings.repository.optional")}>
              <Input id="repo-branch" value={form.branch} onChange={(e) => setForm({ ...form, branch: e.target.value })}
                placeholder={t("settings.repository.defaultBranch")} className="h-9 rounded-lg bg-card font-mono text-[12.5px]" />
            </Field>
            <Field id="repo-token" label={t("settings.repository.token")}>
              <Input id="repo-token" type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })}
                placeholder="github_pat_…" className="h-9 rounded-lg bg-card font-mono text-[12.5px]" />
              <p className="mt-1.5 text-[11.5px] text-muted-foreground/70">
                {t("settings.repository.tokenHint")}{" "}
                <a href={TOKEN_HELP} target="_blank" rel="noopener noreferrer" className="text-ink-2 underline underline-offset-2 hover:text-foreground">{t("settings.repository.createOne")}</a>
              </p>
            </Field>
          </div>
          <DialogFooter className="flex items-center gap-2 border-t border-hairline px-5 py-3 sm:justify-end">
            <Button variant="ghost" onClick={() => setConnectOpen(false)} disabled={!!busy}>{t("common.cancel")}</Button>
            <Button onClick={() => void connect()} disabled={!!busy || !validRepo || form.token.trim().length < 20}>
              {busy === "connect" ? t("settings.repository.connecting") : t("settings.repository.connect")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Disconnect: the shared alert. The files stay in both places. */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="sm:max-w-[420px]">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.repository.disconnectTitle", { repo: repo?.repo ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.repository.disconnectBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!busy}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={(e) => { e.preventDefault(); void disconnect(); }} disabled={!!busy}>{t("settings.repository.disconnect")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[12px] font-medium text-ink-2">
        {label}{hint && <span className="font-normal text-muted-foreground/60"> {hint}</span>}
      </label>
      {children}
    </div>
  );
}
