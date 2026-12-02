import { Workflow } from "lucide-react";

// What /workflows, /workflows/:id and /plays/:id show while Plays is behind PLAYS_COMING_SOON (GET-1658).
export function PlaysComingSoon() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
      <span className="mb-4 grid h-11 w-11 place-items-center rounded-xl border border-border bg-card">
        <Workflow className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
      </span>
      <span className="mb-3 rounded-full border border-border px-2.5 py-0.5 text-[11.5px] font-medium text-muted-foreground">Coming soon</span>
      <h1 className="text-[20px] font-medium tracking-[-0.01em] text-foreground">Plays</h1>
      <p className="mt-2 max-w-[380px] text-[14px] leading-relaxed text-muted-foreground">
        Plays put your Brain to work on a schedule, with a person approving what goes out. They are on their way.
      </p>
    </div>
  );
}
