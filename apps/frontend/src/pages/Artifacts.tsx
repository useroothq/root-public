// Artifacts (GET-1249, GET-1324): Dashboards, Reports and Skills, the base layer people and their agents read and
// write. Each splits into Private and Workspace (?scope=): dashboards since GET-1253.
//
// No Pages tab since GET-1416: what an agent knows for good (ICP, personas, objections, competitors,
// messaging, the market) lives in the GTM Brain, and one-off outputs are reports. An old Pages link
// still lands: ?tab=pages&page=<id> opens that page read-only in its reader over Reports (a report
// opens in the report view), ?tab=pages&file=<id> opens the file in the GTM Brain, ?tab=pages alone
// shows Reports.
import { Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { RequiresFeature } from '@/components/shell/routeKit';
import { PageToolbar } from '@/components/ui/page-top-bar';
import { SegmentedControl, ViewTabs } from '@/components/ui/view-tabs';
import { SkillsLibrary } from '@/components/artifacts/SkillsLibrary';
import { PagePanel } from '@/components/artifacts/PagePanel';
import Dashboards from '@/pages/Dashboards';
import { ARTIFACT_TABS, SCOPES, artifactTabOf, scopeOf, type ArtifactScope, type ArtifactTab } from '@/lib/artifactScope';

/** Cloud's own pages on this tab are a plain word (?page=icp); a document's id never is. */
const CLOUD_PAGE = /^[a-z_]+$/;

export default function Artifacts() {
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const tab = artifactTabOf(params.get('tab'), pathname);
  const scope = scopeOf(params.get('scope'));
  // A tab opens on its list: the open page or skill belongs to the tab it was opened from.
  const setTab = (next: ArtifactTab) => setParams(scope === 'all' ? { tab: next } : { tab: next, scope });
  const setScope = (next: ArtifactScope) => setParams(p => { const n = new URLSearchParams(p); if (next === 'all') n.delete('scope'); else n.set('scope', next); n.delete('file'); n.delete('skill'); n.delete('page'); return n; });
  // A page an agent wrote opens in the side panel, as a skill does (GET-1386). ?page= also names Cloud's
  // own pages (icp), which are not documents: only an id opens the panel.
  const pageParam = params.get('page');
  const pageId = (tab === 'pages' || tab === 'reports') && pageParam && !CLOUD_PAGE.test(pageParam) ? pageParam : null;
  const fileParam = tab === 'pages' ? params.get('file') : null;
  const closePage = () => setParams(p => { const n = new URLSearchParams(p); n.delete('page'); return n; });
  if (fileParam) return <Navigate to={`/brain?id=${encodeURIComponent(fileParam)}`} replace />;
  // The tab shown: an old Pages link shows Reports, with the page in its reader.
  const shown: ArtifactTab = tab === 'pages' ? 'reports' : tab;
  // Skills and an open page keep their list and side panel in view, so they fill the page height; the others grow as before.
  return <div className={shown === 'skills' || pageId ? 'flex h-full flex-col' : 'flex min-h-full flex-col'}>
    <PageToolbar>
      <ViewTabs<ArtifactTab> aria-label="Artifacts" value={shown} onChange={setTab} options={ARTIFACT_TABS} />
      <span className="flex-1" />
      <SegmentedControl<ArtifactScope> aria-label="Who can see it" value={scope} onChange={setScope} options={SCOPES} />
    </PageToolbar>
    <div className="min-h-0 flex-1">
      {shown === 'reports' ? <RequiresFeature feature="knowledge">{pageId
          ? <div className="relative flex h-full min-h-0">
              <div className="min-h-0 min-w-0 flex-1 overflow-auto"><Dashboards key="reports" kind="report" /></div>
              <PagePanel key={pageId} id={pageId} onClose={closePage} readOnly />
            </div>
          : <Dashboards key="reports" kind="report" />}</RequiresFeature>
        : tab === 'skills' ? <SkillsLibrary />
        : <RequiresFeature feature="dashboards"><Dashboards key={tab} kind="dashboard" /></RequiresFeature>}
    </div>
  </div>;
}
