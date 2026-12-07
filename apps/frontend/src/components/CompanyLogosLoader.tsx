// Reads the workspace's company logos once (GET-1814) into the store every company avatar reads
// (lib/companyLogos). Renders nothing.
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { setCompanyLogos } from "@/lib/companyLogos";

const apiUrl = import.meta.env.VITE_API_URL ?? "";

export function CompanyLogosLoader() {
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = userData?.workspace?.id ?? "";
  const { data } = useQuery<Record<string, string>>({
    queryKey: ["company-logos", workspaceId],
    enabled: !!token && !!workspaceId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await fetch(`${apiUrl}/api/companies/logos?workspaceId=${encodeURIComponent(workspaceId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) return {};
      const d = await r.json().catch(() => ({}));
      return d && typeof d.logos === "object" && d.logos ? d.logos : {};
    },
  });
  useEffect(() => { setCompanyLogos(data); }, [data]);
  return null;
}
