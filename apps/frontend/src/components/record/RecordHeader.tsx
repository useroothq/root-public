// The record's header (replaces the left pane): who it is in one row, then the work full width.
// No property column: the stored fields stay in the database and are not shown here.
import { useState, type ReactNode } from "react";
import { Linkedin, Mail, MoreHorizontal, Pencil, Phone } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useT } from "@/i18n";

export function RecordHeader({ avatar, name, tag, sub, right, onEdit }: {
  avatar: ReactNode; name: string; tag?: ReactNode; sub?: ReactNode; right?: ReactNode;
  /** Clicking the name opens the record's Edit dialog (GET-1358). */
  onEdit?: () => void;
}) {
  const t = useT();
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3 px-4 pb-4 pt-6 sm:px-7">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {avatar}
        <div className="min-w-0">
          <div className="flex min-w-0 items-baseline gap-2">
            <h1 className="min-w-0 truncate text-[20px] font-semibold tracking-[-0.015em] text-foreground">
              {onEdit
                ? <button type="button" onClick={onEdit} title={t("recordPage.edit.edit")} className="max-w-full truncate rounded-md text-left decoration-border underline-offset-4 hover:underline">{name}</button>
                : name}
            </h1>
            {tag && <span className="flex-shrink-0 text-[12.5px] text-ink-2">{tag}</span>}
          </div>
          {sub && <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-[12.5px] text-muted-foreground/70">{sub}</div>}
        </div>
      </div>
      {right && <div className="flex flex-shrink-0 items-center gap-2">{right}</div>}
    </div>
  );
}

const ICON_BTN = "inline-flex size-8 items-center justify-center rounded-md text-muted-foreground/70 shadow-[inset_0_0_0_1px_hsl(var(--border)/0.7)] transition-colors duration-fast hover:bg-hover hover:text-foreground";

/** Email, LinkedIn, phone as icons, only the ones we have. */
export function ReachIcons({ email, linkedin, phone }: { email?: string | null; linkedin?: string | null; phone?: string | null }) {
  const items = [
    email && { href: `mailto:${email}`, title: email, icon: <Mail className="size-3.5" /> },
    linkedin && { href: linkedin, title: "LinkedIn", icon: <Linkedin className="size-3.5" /> },
    phone && { href: `tel:${phone}`, title: phone, icon: <Phone className="size-3.5" /> },
  ].filter(Boolean) as { href: string; title: string; icon: ReactNode }[];
  return <>{items.map(i => (
    <a key={i.title} href={i.href} title={i.title} target={i.href.startsWith("http") ? "_blank" : undefined} rel="noreferrer" className={ICON_BTN}>{i.icon}</a>
  ))}</>;
}

/** The few settings a record has (who they are to us, teammate), behind "…". Edit first (GET-1358). */
export function RecordMenu({ children, onEdit }: { children?: ReactNode; onEdit?: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label="More" className={ICON_BTN}><MoreHorizontal className="size-4" /></button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[320px] p-2">
        {onEdit && (
          <button type="button" onClick={() => { setOpen(false); onEdit(); }}
            className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-foreground hover:bg-hover">
            <Pencil className="size-3.5 text-muted-foreground" />{t("recordPage.edit.edit")}
          </button>
        )}
        {children}
      </PopoverContent>
    </Popover>
  );
}
