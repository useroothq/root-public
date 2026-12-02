// /connect/:slug — connect one source from a link the user's agent handed them in the chat (GET-1676).
// Full screen, outside the app shell, and open before /welcome is finished (the first-run gate lets it
// through). The connect flow itself is the Integrations page's, mounted chromeless: the same dialog,
// the same OAuth / Composio / API-key paths. This page only frames it and says how it ended.
import { Suspense, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Check, Loader2 } from "lucide-react";
import { lazyWithErrorBoundary } from "@/components/shell/routeKit";
import { resolveConnectSlug, type ConnectSource } from "@/lib/connectSources";

const Integrations = lazyWithErrorBoundary(() => import("@/pages/Integrations"));

const primaryBtn = "inline-flex items-center justify-center rounded-md bg-foreground px-4 py-2 text-[13px] font-semibold text-background hover:opacity-90";
const quietLink = "text-[13px] font-medium text-muted-foreground hover:text-foreground";

function Card({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-6">
      <div className="w-full max-w-md rounded-2xl border border-border p-8 text-center">
        <h1 className="text-lg font-semibold tracking-tight text-foreground">{title}</h1>
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">{body}</p>
        {children && <div className="mt-6 flex flex-col items-center gap-3">{children}</div>}
      </div>
    </div>
  );
}

type Phase = "connecting" | "connected" | "closed";

function ConnectOne({ source }: { source: ConnectSource }) {
  const [phase, setPhase] = useState<Phase>("connecting");
  // Bumped on "Try again", so the connect flow mounts fresh and opens its dialog again.
  const [attempt, setAttempt] = useState(0);

  if (phase === "connected") {
    return (
      <Card title={`${source.label} is connected`} body="Return to your chat. Your agent sees it the next time it checks your setup.">
        <span aria-hidden className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600">
          <Check className="h-5 w-5" />
        </span>
        <Link to="/" className={quietLink}>Open Root instead</Link>
      </Card>
    );
  }

  if (phase === "closed") {
    return (
      <Card title={`${source.label} isn't connected`} body="The connection was closed before it finished. Try again, or go back to your chat and ask for a new link.">
        <button type="button" className={primaryBtn} onClick={() => { setAttempt((n) => n + 1); setPhase("connecting"); }}>
          Try again
        </button>
        <Link to="/" className={quietLink}>Open Root</Link>
      </Card>
    );
  }

  return (
    <>
      <Card title={`Connect ${source.label}`} body="Finish the steps in the window that opened. This page tells you when it's done." >
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </Card>
      <Suspense fallback={null}>
        <Integrations
          key={attempt}
          chromeless
          connectProvider={source.provider}
          // A real success runs onConnected first, then onClose; a closed dialog runs onClose alone.
          onConnected={() => setPhase("connected")}
          onClose={() => setPhase((p) => (p === "connected" ? p : "closed"))}
        />
      </Suspense>
    </>
  );
}

export default function ConnectSource() {
  const { slug } = useParams();
  const target = resolveConnectSlug(slug);

  if (!target) {
    return (
      <Card title="That link doesn't name a source we know" body={`"${slug ?? ""}" isn't something Root connects. Ask your agent for a new link, or connect it from Integrations in Root.`}>
        <Link to="/settings?section=integrations" className={primaryBtn}>Open Integrations</Link>
      </Card>
    );
  }

  if (target.kind === "group") {
    return (
      <Card title={`Connect your ${target.label}`} body="Pick the one you use.">
        <div className="flex w-full flex-col gap-2">
          {target.choices.map((c) => (
            <Link key={c.slug} to={`/connect/${c.slug}`}
              className="rounded-md border border-border px-4 py-2.5 text-[13px] font-medium text-foreground hover:bg-muted/60">
              {c.label}
            </Link>
          ))}
        </div>
      </Card>
    );
  }

  return <ConnectOne key={target.slug} source={target} />;
}
