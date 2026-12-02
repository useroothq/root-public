// Import on the company brain's accounts (GET-1190): bring the CRM in (HubSpot, Salesforce, Attio,
// kept in sync from then on) or upload a CSV of contacts and their companies. The first time an admin
// opens the list, a short guide points at the button, once.
//
// GET-1197: the guide shows as soon as the button does. It used to wait for the whole onboarding
// checklist (5 to 7 seconds on a new signup) just to learn whether a CRM was connected; now the
// last answer is remembered per workspace and the fresh one only hides the guide if a CRM turns
// out to be connected. Importing is its own job: the CRM's import status, or the CSV's own result.
import { lazy, Suspense, useEffect, useState } from "react";
import { Upload, X } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { ToolRow } from "@/components/connect/ToolRow";
import { PeopleImportModal } from "@/components/contacts/PeopleImportModal";
import { useOnboardingChecklist } from "@/hooks/useOnboardingChecklist";
import { CRMS } from "@/lib/getStarted";
import { useT, type TFn } from "@/i18n";

const Integrations = lazy(() => import("@/pages/Integrations"));

export const importGuideKey = (userId: string) => `root.guide.import-accounts:${userId}`;
/** Set by the first-run preview: show the guide next time even with a CRM connected. */
export const IMPORT_GUIDE_FORCE = "root.guide.import-accounts.force";
const guideKey = importGuideKey;
/** The last known answer to "is a CRM connected here", so the guide needn't wait for the checklist. */
const crmHintKey = (workspaceId: string) => `root.crm-connected:${workspaceId}`;
const readFlag = (key: string, store: () => Storage, fallback: boolean) => { try { return store().getItem(key) === "1"; } catch { return fallback; } };

export function ImportAccountsButton({ onImported }: { onImported?: () => void }) {
  const t = useT();
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = String(userData?.workspace?.id ?? "");
  const userId = String(userData?.user?.id ?? "");
  const [open, setOpen] = useState(false);
  // While the dialog is open and a CRM import runs, follow that import's own status.
  const [following, setFollowing] = useState(false);
  const { checklist, reload } = useOnboardingChecklist(open && following ? 4_000 : 0);
  const [csv, setCsv] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [guideSeen, setGuideSeen] = useState(() => readFlag(guideKey(userId), () => localStorage, true));
  const [crmHint] = useState(() => readFlag(crmHintKey(workspaceId), () => localStorage, false));
  const crmConnected = checklist ? !!checklist.crm.done : crmHint;
  useEffect(() => {
    if (!checklist || !workspaceId) return;
    try { localStorage.setItem(crmHintKey(workspaceId), checklist.crm.done ? "1" : "0"); } catch { /* private mode */ }
  }, [checklist, workspaceId]);
  const crmImport = checklist?.crm.import?.state ?? "none";
  useEffect(() => { setFollowing(crmImport === "running"); }, [crmImport]);
  // The first-run preview arms it even with a CRM connected.
  const [forced] = useState(() => readFlag(IMPORT_GUIDE_FORCE, () => sessionStorage, false));
  const guide = !guideSeen && (!crmConnected || forced) && !open;
  const dismiss = () => { setGuideSeen(true); try { localStorage.setItem(guideKey(userId), "1"); sessionStorage.removeItem(IMPORT_GUIDE_FORCE); } catch { /* private mode */ } };

  return (
    <>
      <Popover open={guide} onOpenChange={(o) => { if (!o) dismiss(); }}>
        <PopoverAnchor asChild>
          <button type="button" onClick={() => { dismiss(); setOpen(true); }}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 text-[12.5px] font-medium text-foreground shadow-[0_1px_0_rgba(20,20,18,0.04)] transition-colors hover:bg-hover">
            <Upload className="h-3.5 w-3.5" /> {t("records.import.import")}
          </button>
        </PopoverAnchor>
        <PopoverContent align="end" sideOffset={10} className="w-[280px] p-4" onOpenAutoFocus={(e) => e.preventDefault()}>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 text-[13.5px] font-medium">{t("records.import.importCrm")}</div>
            <button type="button" aria-label={t("records.import.close")} onClick={dismiss} className="-mr-1 -mt-1 rounded p-1 text-muted-foreground hover:bg-hover hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">{t("records.import.guideBody")}</p>
          <div className="mt-3 flex items-center gap-2">
            <button type="button" onClick={() => { dismiss(); setOpen(true); }}
              className="inline-flex h-7 items-center rounded-lg bg-foreground px-3 text-[12.5px] font-medium text-background hover:opacity-90">{t("records.import.import")}</button>
            <button type="button" onClick={dismiss} className="h-7 rounded-lg px-2 text-[12.5px] text-muted-foreground hover:text-foreground">{t("records.import.later")}</button>
          </div>
        </PopoverContent>
      </Popover>

      <Dialog open={open && !connecting && !csv} onOpenChange={setOpen}>
        <DialogContent className="max-w-[440px] gap-0 rounded-2xl p-6">
          <DialogTitle className="text-[18px] font-semibold tracking-[-0.02em]">{t("records.import.importCrm")}</DialogTitle>
          <DialogDescription className="mt-1 text-[13px] text-muted-foreground">{t("records.import.dialogBody")}</DialogDescription>
          <div className="mt-5 flex flex-col gap-2">
            {CRMS.map(([id]) => (
              <ToolRow key={id} id={id} sub={checklist?.crm.provider === id ? crmImportLabel(checklist.crm.import, t) : t("records.import.crmKeptInSync")}
                connected={checklist?.crm.provider === id} onConnect={() => setConnecting(id)} />
            ))}
            <div className="flex items-center gap-3 rounded-xl border border-dashed border-border bg-card px-3.5 py-3">
              <span className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-lg border border-hairline bg-card text-muted-foreground"><Upload className="h-3.5 w-3.5" /></span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{t("records.import.csvFile")}</span>
                <span className="block truncate text-[12px] text-muted-foreground">{t("records.import.csvSub")}</span>
              </span>
              <button type="button" onClick={() => setCsv(true)}
                className="inline-flex h-7 items-center rounded-lg border border-border bg-card px-2.5 text-[12.5px] font-medium shadow-[0_1px_0_rgba(20,20,18,0.04)] transition-colors hover:bg-hover">{t("records.import.upload")}</button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {csv && (
        <PeopleImportModal workspaceId={workspaceId} token={token} importOnly title={t("records.import.uploadCsv")}
          onClose={() => setCsv(false)}
          onDone={() => { setCsv(false); setOpen(false); onImported?.(); }} />
      )}
      {connecting && (
        <Suspense fallback={null}>
          <Integrations embedded chromeless connectProvider={connecting}
            onClose={() => { reload(); onImported?.(); setTimeout(() => setConnecting(null), 350); }} />
        </Suspense>
      )}
    </>
  );
}

/** The CRM's own import, as its row says it (GET-853 keeps it as a job): never the history sync. */
function crmImportLabel(imp: { state: string; partial?: boolean } | null | undefined, t: TFn): string {
  if (imp?.state === "running") return t("records.import.importing");
  if (imp?.state === "failed") return t("records.import.importFailed");
  if (imp?.state === "done") return imp.partial ? t("records.import.importedPartly") : t("records.import.imported");
  return t("records.import.keptInSync");
}
