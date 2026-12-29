// Companies: the companies list, the same on every plan. It is the record list only; an old
// ?view= (the deal and customer views) is ignored.
import { useLocation, useNavigate } from "react-router-dom";
import { COMPANY_PARAM, isPersonalList } from "@/components/shell/spaces";
import AccountsList from "@/components/account/AccountsList";
import { recordNavState } from "@/components/record/listOrder";

export default function AccountsIndex({ hideSidebar = false }: { hideSidebar?: boolean } = {}) {
  const navigate = useNavigate();
  const { search } = useLocation();

  // A Company Brain record keeps its space (GET-1147): the personal page is shaped by who the
  // account is to you, the Company Brain one stays as it is. Its prev/next order keeps it too.
  const suffix = isPersonalList(search) ? "" : `?${COMPANY_PARAM}`;
  const openCompany = (id: string, name?: string, order?: string[]) => {
    if (!id) return;
    const path = `/companies/${id}${suffix}`;
    navigate(path, { state: { ...(name ? { accountName: name } : {}), ...recordNavState((order ?? []).map((p) => `${p}${suffix}`), path) } });
  };
  return (
    <div className="h-full flex flex-col bg-background overflow-hidden">
      <AccountsList onOpen={openCompany} only={["accounts"]} personal={isPersonalList(search)} company={!isPersonalList(search)} hideSidebar={hideSidebar} />
    </div>
  );
}
