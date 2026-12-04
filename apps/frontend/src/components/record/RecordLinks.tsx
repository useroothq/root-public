// The records around an account, on its Overview (GET-1358): its deals, each opening the deal's page,
// and its people, each opening their page. Read-only: deals are the CRM's, people are resolved.
import { useState } from "react";
import { PersonAvatar } from "@/components/ui/owner-filter";
import { ArrowUpRight } from "lucide-react";
import { ListCard, ListEmpty, ListText } from "@/components/ui/list";
import { PaneItem } from "@/components/record/RecordLayout";
import { AccountDealsSection } from "@/components/account/AccountDealsTab";
import { useT } from "@/i18n";

/** The account's deals: open ones listed, closed behind "N closed". A row opens the deal. */
export function DealsCard({ companyId, accountName }: { companyId: string; accountName: string }) {
  return (
    <ListCard className="min-w-0 p-0 pt-1">
      <AccountDealsSection companyId={companyId} accountName={accountName} />
    </ListCard>
  );
}

type Person = { id: string; name: string; title: string | null; photo_url?: string | null };

/** Everyone at the account, each a link to their page. The first eight, then all on a click. */
/** `title`: another heading (Former, GET-1360); a person's `label` shows under the name in place of their title. */
export function PeopleCard({ people, onOpen, title }: { people: (Person & { label?: string | null })[]; onOpen: (id: string) => void; title?: string }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all ? people : people.slice(0, 8);
  return (
    <ListCard className="min-w-0 p-0 pt-1">
      <div className="px-3 pb-3 pt-1">
        <div className="flex min-h-7 items-center gap-1.5 px-2 text-[11.5px] font-medium text-muted-foreground/60">
          <span>{title ?? t("recordPage.links.people")}</span>
          <span className="flex-1" />
          {people.length > 8 && !all && (
            <button type="button" onClick={() => setAll(true)} className="font-normal tabular-nums hover:text-foreground">+{people.length - 8}</button>
          )}
          <span className="font-normal tabular-nums text-muted-foreground/50">{people.length}</span>
        </div>
        {!people.length && <ListEmpty className="text-[12.5px]">{t("recordPage.links.noPeople")}</ListEmpty>}
        {shown.map(p => (
          <PaneItem key={p.id} onClick={() => onOpen(p.id)} title={p.name}>
            <PersonAvatar person={{ id: p.id, name: p.name }} size={22} />
            <ListText title={p.name} sub={p.label ?? p.title ?? undefined} />
            <ArrowUpRight className="size-3.5 flex-shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" />
          </PaneItem>
        ))}
      </div>
    </ListCard>
  );
}
