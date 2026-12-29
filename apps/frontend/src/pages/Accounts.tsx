// Accounts — the list of everyone we're in touch with, and a way into any one record.
//
// Opening a person is a real navigation: clicking a row goes to /people/:id, exactly the
// way clicking a company goes to /companies/:id. That's what makes the workspace tab bar
// behave — Back returns here, and every record you open is a real, persistent tab.
//
// The deal board is its own page now (/pipeline), and the relationship graph is a global
// shortcut on the tab bar (top-right of every page), so neither lives here anymore.
import { useLocation, useNavigate } from "react-router-dom";
import { COMPANY_PARAM, isPersonalList } from "@/components/shell/spaces";
import People from "./People";

export default function Accounts({ hideSidebar = false }: { hideSidebar?: boolean } = {}) {
  const navigate = useNavigate();
  const { search } = useLocation();
  // A Company Brain record keeps its space (GET-1147), so its page stays as it is.
  const openPerson = (id: string) => { if (id) navigate(`/people/${id}${isPersonalList(search) ? "" : `?${COMPANY_PARAM}`}`); };

  return (
    <div className="h-full flex flex-col bg-background overflow-hidden">
      <People embedded hideSidebar={hideSidebar} personal={isPersonalList(search)} company={!isPersonalList(search)} onOpen={c => openPerson(c.id)} />
    </div>
  );
}
