import { useEffect, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { useT } from "@/i18n";

// The quiet row kebab. Handoffs are automatic, so this is the manual layer the model
// can't decide: is this a client, a personal contact, or not a real account (delete). Home's
// contacts ask one thing instead (GET-1087): is this person on my team.
// Delete asks for a second click inline — no native confirm dialog.
export function RowMenu({ onMarkClient, onMarkPersonal, onDelete, isPersonal = false, share, team }: {
  /** Home's contacts: mark a teammate, in place of client and network. A teammate is never shared. */
  team?: { isTeam: boolean; onChange: (on: boolean) => void };
  /** Home's lists (GET-1139). A record from the CRM is the company's already, so it has nothing to undo. */
  share?: { shared: boolean; inCrm: boolean; onChange: (on: boolean) => void };
 onMarkClient?: () => void; onMarkPersonal?: (on: boolean) => void; onDelete: () => void; isPersonal?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) { setConfirming(false); return; }
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);
  // The search popup's look: hairline border, 13px rows, the soft hover band.
  const item = "flex w-full items-center rounded-lg px-2 py-1.5 text-left text-[13px] text-foreground transition-colors duration-fast hover:bg-hover";
  return (
    <div ref={ref} className="relative" onClick={(e) => e.stopPropagation()}>
      <button onClick={() => setOpen((o) => !o)} aria-label={t("records.rowMenu.accountActions")}
        className={`flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground/50 transition-colors hover:bg-muted/60 hover:text-foreground ${open ? "bg-muted/60 text-foreground" : "opacity-0 group-hover:opacity-100"}`}>
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-44 overflow-hidden rounded-xl border border-border/70 bg-popover p-1 shadow-pop">
          {share && !share.inCrm && !team?.isTeam && <button className={item} onClick={() => { setOpen(false); share.onChange(!share.shared); }}>{share.shared ? t("records.rowMenu.undoShare") : t("records.rowMenu.shareWithCompany")}</button>}
          {share?.inCrm && <div className="px-2 py-1.5 text-[13px] text-muted-foreground">{t("records.rowMenu.inCompanyFromCrm")}</div>}
          {share && !team?.isTeam && <div className="-mx-1 my-1 h-px bg-hairline" />}
          {team && <button className={item} onClick={() => { setOpen(false); team.onChange(!team.isTeam); }}>{team.isTeam ? t("records.rowMenu.removeFromTeam") : t("records.rowMenu.markAsTeam")}</button>}
          {!team && onMarkClient && <button className={item} onClick={() => { setOpen(false); onMarkClient(); }}>{t("records.rowMenu.markAsClient")}</button>}
          {/* Network is reversible (GET-1018): one already in it can be taken back out. */}
          {!team && onMarkPersonal && <button className={item} onClick={() => { setOpen(false); onMarkPersonal(!isPersonal); }}>{isPersonal ? t("records.rowMenu.removeFromNetwork") : t("records.rowMenu.markAsNetwork")}</button>}
          <div className="-mx-1 my-1 h-px bg-hairline" />
          {confirming ? (
            <button className="flex w-full items-center rounded-lg px-2 py-1.5 text-left text-[13px] font-medium text-risk transition-colors duration-fast hover:bg-risk/10"
              onClick={() => { setOpen(false); onDelete(); }}>{t("records.rowMenu.confirmDelete")}</button>
          ) : (
            <button className="flex w-full items-center rounded-lg px-2 py-1.5 text-left text-[13px] text-risk transition-colors duration-fast hover:bg-risk/10"
              onClick={() => setConfirming(true)}>{t("records.rowMenu.delete")}</button>
          )}
        </div>
      )}
    </div>
  );
}
