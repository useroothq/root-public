import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { GitBranch, ArrowUpCircle, CheckCircle2, ExternalLink, Globe, Scale, Github, HelpCircle } from "lucide-react";

// The public mirror, which is what a self-hosted build tracks. The private repo is no use here:
// an operator's browser cannot read it, and its shas never appear in public history.
const REPO = "useroothq/root-public";
const SITE_URL = "https://useroothq.com";
const REPO_URL = `https://github.com/${REPO}`;
// The server is AGPL-3.0. (The CLI and MCP client are Apache-2.0, but that is not what runs here.)
const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;

type Commit = { sha: string; message: string };

// Self-host-only widget: compares the running build (api reports app_commit,
// set by update.sh) against GitHub's latest main, and shows a concise changelog
// so the operator can decide whether to run ./update.sh.
export function VersionWidget({ collapsed = false }: { collapsed?: boolean }) {
  const { userData } = useAuth();
  const u = userData as { self_hosted?: boolean; app_commit?: string | null } | null;
  const selfHosted = u?.self_hosted === true;
  const built = (u?.app_commit || "").slice(0, 7);

  const [commits, setCommits] = useState<Commit[] | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!selfHosted) return;
    let alive = true;
    fetch(`https://api.github.com/repos/${REPO}/commits?per_page=15&sha=main`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!alive || !Array.isArray(data)) return;
        setCommits(
          data.map((c: { sha: string; commit?: { message?: string } }) => ({
            sha: String(c.sha).slice(0, 7),
            message: String(c.commit?.message || "").split("\n")[0],
          })),
        );
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [selfHosted]);

  if (!selfHosted) return null;

  const latest = commits?.[0]?.sha;
  const known = !!latest && !!built;
  const upToDate = known && latest === built;
  const at = commits && built ? commits.findIndex((c) => c.sha === built) : -1;
  // A build we cannot find in the fetched history tells us nothing about how far behind it is.
  // It happens on a --source build from the private repo (whose shas are never public), on a
  // build ahead of the mirror, and on one further back than the page we fetched. Saying
  // "15+ updates available" in those cases was a guess dressed as a fact (GET-1564).
  const placed = at >= 0;
  const unknown = known && !placed;
  const behind = placed ? at : 0;

  if (collapsed) {
    return (
      <div className="px-2.5 pb-1 flex justify-center" title={upToDate ? "Up to date" : known ? "Update available" : "Checking…"}>
        <span className={`h-2 w-2 rounded-full ${upToDate ? "bg-emerald-500" : known ? "bg-amber-500" : "bg-muted-foreground/40"}`} />
      </div>
    );
  }

  const linkCls = "rounded-md p-1 text-muted-foreground/60 hover:text-foreground hover:bg-muted/50 transition-colors";

  return (
    <div className="px-2.5 pb-1 relative">
      <div className="flex items-center gap-0.5">
        <button
          onClick={() => setOpen((o) => !o)}
          className="flex flex-1 min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 hover:bg-muted/50 transition-colors"
        >
          <span className="flex items-center gap-2 min-w-0">
            <GitBranch className="h-3.5 w-3.5 text-muted-foreground/70 flex-shrink-0" strokeWidth={1.75} />
            <span className="text-[11px] text-muted-foreground truncate font-mono">{built ? built : "version"}</span>
          </span>
          {known && (upToDate ? (
            <span className="flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-3 w-3" /> up to date
            </span>
          ) : unknown ? (
            <span className="flex items-center gap-1 text-[10px] font-medium text-muted-foreground/70">
              <HelpCircle className="h-3 w-3" /> unknown
            </span>
          ) : (
            <span className="flex items-center gap-1 text-[10px] font-medium text-amber-600 dark:text-amber-400">
              <ArrowUpCircle className="h-3 w-3" /> update
            </span>
          ))}
        </button>
        {/* Where an operator goes when something is off: the site, the licence, the source. */}
        <a href={SITE_URL} target="_blank" rel="noreferrer" className={linkCls} title="Root website" aria-label="Root website">
          <Globe className="h-3.5 w-3.5" strokeWidth={1.75} />
        </a>
        <a href={LICENSE_URL} target="_blank" rel="noreferrer" className={linkCls} title="Licence (AGPL-3.0)" aria-label="Licence (AGPL-3.0)">
          <Scale className="h-3.5 w-3.5" strokeWidth={1.75} />
        </a>
        <a href={REPO_URL} target="_blank" rel="noreferrer" className={linkCls} title="View on GitHub" aria-label="View on GitHub">
          <Github className="h-3.5 w-3.5" strokeWidth={1.75} />
        </a>
      </div>

      {open && (
        <div className="absolute bottom-full left-2.5 right-2.5 mb-1 z-50 rounded-lg border border-border bg-background shadow-lg p-3 text-[12px]">
          {!known ? (
            <p className="text-muted-foreground">Checking for updates…</p>
          ) : upToDate ? (
            <p className="text-foreground">You're on the latest version (<code className="font-mono text-[11px]">{built}</code>).</p>
          ) : unknown ? (
            <>
              <p className="font-semibold text-foreground mb-1">Can't tell</p>
              <p className="text-muted-foreground">
                Your build (<code className="font-mono">{built}</code>) isn't in the public history, so there's no
                saying how far behind it is. That's normal for a build from source, or one that's ahead of the
                public tree.
              </p>
            </>
          ) : (
            <>
              <p className="font-semibold text-foreground mb-1">
                {behind >= commits!.length ? `${behind}+ updates available` : `${behind} update${behind === 1 ? "" : "s"} available`}
              </p>
              <p className="text-muted-foreground mb-2">
                You're on <code className="font-mono">{built}</code>, latest is <code className="font-mono">{latest}</code>.
              </p>
              <ul className="space-y-1 mb-2 max-h-40 overflow-y-auto">
                {commits!.slice(0, behind >= commits!.length ? 6 : behind).map((c) => (
                  <li key={c.sha} className="text-foreground/80 leading-snug">
                    <span className="font-mono text-[10px] text-muted-foreground">{c.sha}</span> {c.message}
                  </li>
                ))}
              </ul>
              <p className="text-muted-foreground">
                To update: <code className="font-mono bg-muted px-1 rounded">npx @useroothq/cli update</code> on your
                server (or <code className="font-mono bg-muted px-1 rounded">./update.sh</code> in the stack folder).
              </p>
            </>
          )}
          <a
            href={`https://github.com/${REPO}/commits/main`}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
          >
            View all on GitHub <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}
    </div>
  );
}
