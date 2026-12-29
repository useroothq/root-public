// The workspace's GitHub repo (GET-1441): where the GTM Brain (brain/, GET-1415) and the company's
// shared files (GET-1037) live as the company's own. The API is /api/context/repo (connect, status,
// sync now, disconnect); Settings › Repository draws it and the GTM Brain's "…" menu links to it.
// Pure on purpose: no React, so `node --test` pins the links.

/** The connection as GET /api/context/repo returns it (lib/contextRepo.mjs repoOut). Never the token. */
export type WorkspaceRepo = {
  repo: string; branch: string; base_path: string; auto_sync: boolean; webhook: boolean;
  sync_status: string; last_error: string | null; last_synced_at: string | null; last_synced_via: string | null; connected_at: string;
};
/** One surfaced GitHub sync conflict awaiting human resolution (GET-1977). */
export type WorkspaceRepoConflict = {
  proposal_id: string;
  path: string;
  authoritative: "brain" | "repo";
  commit_sha?: string | null;
  commit_author?: string | null;
  commit_message?: string | null;
  commit_at?: string | null;
  app_revision?: string | null;
  repo_revision?: string | null;
  detected_at?: string | null;
  reason?: string | null;
};
export type SyncAuthority = "app_review" | "repo_tracked" | "app_mirror";
export type WorkspaceRepoState = {
  repo: WorkspaceRepo | null;
  can_manage: boolean;
  conflicts?: WorkspaceRepoConflict[];
  sync_authority?: SyncAuthority;
};

/** Settings › Repository's `?section=` id, and its address. */
export const REPOSITORY_SECTION = "repository";
export const REPOSITORY_HREF = `/settings?section=${REPOSITORY_SECTION}`;

/** The react-query key the page and the Brain menu share, so a connect shows in both. */
export const workspaceRepoKey = (ws: string | undefined) => ["context-repo", ws ?? ""] as const;

const clean = (p: string | null | undefined) => String(p ?? "").replace(/^\/+|\/+$/g, "");

/** The repo on GitHub, or a folder in it on the connected branch. */
export function repoUrl(r: Pick<WorkspaceRepo, "repo" | "branch">, folder?: string | null): string {
  const f = clean(folder);
  return f ? `https://github.com/${r.repo}/tree/${encodeURIComponent(r.branch)}/${f.split("/").map(encodeURIComponent).join("/")}` : `https://github.com/${r.repo}`;
}

/** The folder the company files sync to (base_path, Playbooks by default). */
export const companyFolder = (r: Pick<WorkspaceRepo, "base_path">) => clean(r.base_path) || "Playbooks";

/** The GTM Brain menu's repo item: open brain/ in GitHub when connected, else go connect one. */
export function brainRepoLink(r: WorkspaceRepo | null | undefined): { label: string; href: string; external: boolean } {
  return r
    ? { label: "Open in GitHub", href: repoUrl(r, "brain"), external: true }
    : { label: "Sync with GitHub", href: REPOSITORY_HREF, external: false };
}

/** How the repo keeps up: a webhook is every push, else the poll (contextRepo.mjs reads it hourly). */
export const syncModeOf = (r: Pick<WorkspaceRepo, "webhook" | "auto_sync">): "push" | "hourly" | "manual" =>
  !r.auto_sync ? "manual" : r.webhook ? "push" : "hourly";

// ── A clean home for the Brain (GET-1543) ──────────────────────────────────────────────────────────

/** GitHub's own new-repo page, private and named for the company, so no token ever needs to create repos. Pure. */
export function newRepoUrl(company: string | null | undefined): string {
  const slug = String(company ?? "").toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  const q = new URLSearchParams({ name: slug ? `${slug}-gtm-brain` : "gtm-brain", visibility: "private", description: "Our GTM Brain, kept in sync by Root" });
  return `https://github.com/new?${q.toString()}`;
}

/** What connecting did, as POST /api/context/repo returns it (first_sync.brain, lib/brainRepo.mjs). */
export type FirstSync = { brain?: { folder?: "empty" | "brain" | "other"; pushed?: number; suggested?: number; kept_both?: number } } | null | undefined;

/** The first sync in one line: pushed into an empty folder, joined a Brain already there, or put next to files already there. Pure. */
export function firstSyncLine(first: FirstSync): string {
  const b = first?.brain;
  if (!b?.folder) return "Repo connected";
  const review = (b.suggested ?? 0) + (b.kept_both ?? 0);
  if (b.folder === "empty") return `Your Brain is in the repo: ${b.pushed ?? 0} ${b.pushed === 1 ? "file" : "files"} under brain/.`;
  if (b.folder === "brain") return review ? `Joined the Brain already in the repo. ${review} ${review === 1 ? "difference is a suggestion" : "differences are suggestions"} to review.` : "Joined the Brain already in the repo.";
  return review ? `Your Brain is in brain/. ${review} ${review === 1 ? "file already there is a suggestion" : "files already there are suggestions"} to review.` : "Your Brain is in brain/.";
}
