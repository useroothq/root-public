import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { Plus, Check, Folder, Trash2, ChevronsUpDown, Pencil, Lock, LogOut } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useToast } from '@/hooks/use-toast';
import { workspaceIcons, getWorkspaceIcon } from '@/utils/workspaceIcons';
import { activeTeam, workspaceLabel } from '@/lib/activeTeam';
import { faviconUrl } from '@/lib/externalImages';
import { cleanDomain } from '@/lib/firstRun';
import { useT } from '@/i18n';

/**
 * The workspace's company logo (GET-1206): the favicon of the website it was set up with, from the
 * same source as the logos on accounts. The letter tile when there is no website or the logo fails.
 */
export function WorkspaceLogo({ name, website, icon, size = 20 }: { name: string; website?: string | null; icon?: string | null; size?: 18 | 20 | 32 }) {
  // The workspace's own app icon (Branding, GET-1231) wins; then the website's favicon; then the letter.
  const src = icon || (website ? faviconUrl(cleanDomain(website), 128) : null);
  const [broken, setBroken] = useState<string | null>(null);
  const box = size === 32 ? 'h-8 w-8 rounded-lg text-[13px]' : size === 20 ? 'h-5 w-5 rounded-md text-[10.5px]' : 'h-[18px] w-[18px] rounded-[5px] text-[9.5px]';
  if (src && broken !== src) {
    return (
      <img src={src} alt="" aria-hidden onError={() => setBroken(src)}
        className={`${box} flex-shrink-0 bg-white object-contain p-[2px] shadow-[inset_0_0_0_1px_hsl(var(--border)/0.6)]`} />
    );
  }
  return (
    <span aria-hidden className={`${box} flex flex-shrink-0 items-center justify-center bg-[#066B39] p-[3px] text-white`}>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="currentColor" className="h-full w-full">
        <rect x="5" y="5" width="14" height="14" rx="7" />
        <rect x="25" y="5" width="14" height="14" rx="7" />
        <rect x="45" y="5" width="14" height="14" rx="7" />
        <rect x="5" y="25" width="14" height="34" rx="7" />
        <rect x="25" y="25" width="14" height="14" rx="7" />
        <rect x="45" y="45" width="14" height="14" rx="7" />
      </svg>
    </span>
  );
}

interface BillingInfo {
  monthlyPrice: number;
  planName: string;
  currentWorkspaces: number;
}

interface SidebarWorkspaceSelectorProps {
  collapsed?: boolean;
  /** false: the workspace's logo and name only, no switcher menu (GET-1416). */
  picker?: boolean;
}

export function SidebarWorkspaceSelector({ collapsed = false, picker = true }: SidebarWorkspaceSelectorProps) {
  const { userData, session, refreshUserData, signOut } = useAuth();
  const { toast } = useToast();
  const t = useT();
  const navigate = useNavigate();
  const [workspaces, setWorkspaces] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newWorkspaceName, setNewWorkspaceName] = useState('');
  const [newWorkspaceIcon, setNewWorkspaceIcon] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [workspaceToDelete, setWorkspaceToDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [hoveredWorkspaceId, setHoveredWorkspaceId] = useState<string | null>(null);
  const [usageData, setUsageData] = useState<any>(null);

  // Billing confirmation state
  const [billingDialogOpen, setBillingDialogOpen] = useState(false);
  const [pendingWorkspace, setPendingWorkspace] = useState<{ name: string; icon: string | null } | null>(null);
  const [billingInfo, setBillingInfo] = useState<BillingInfo | null>(null);

  // Delete workspace with billing info
  const [deleteWorkspaceData, setDeleteWorkspaceData] = useState<any>(null);

  // Rename workspace
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [renameWorkspaceId, setRenameWorkspaceId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renaming, setRenaming] = useState(false);

  const currentWorkspace = userData?.workspace;
  // Creating additional workspaces from the top-left switcher is hidden for now.
  const ALLOW_NEW_WORKSPACE = false;
  // The rail names the WORKSPACE (teams.name — "theo's Team"), not the company.
  // workspaces.name is the COMPANY ("Root"), which the Spaces row below already
  // carries; showing it twice made the rail say the same word in both places and left
  // the workspace you're actually in unnamed anywhere.
  const railName = activeTeam(userData)?.name || currentWorkspace?.name || t('shell.workspace.fallbackName');
  // Always include the active workspace even before /api/workspaces resolves or when empty.
  const displayWorkspaces = workspaces.length > 0
    ? workspaces
    : currentWorkspace
      ? [{
          ...currentWorkspace,
          team_id: (currentWorkspace as { team_id?: string }).team_id ?? activeTeam(userData)?.id,
          team_name: activeTeam(userData)?.name ?? currentWorkspace.name,
        }]
      : [];
  // Self-host is single-workspace: no switcher, no "New workspace" — just the name.
  const selfHosted = (userData as { self_hosted?: boolean })?.self_hosted === true;

  // Check if workspace limit is reached
  const isWorkspaceLimitReached = usageData?.usage?.workspaces
    ? (usageData.usage.workspaces.current >= usageData.usage.workspaces.limit)
    : false;

  // Use refs to prevent duplicate requests
  const fetchingRef = useRef(false);
  const lastFetchRef = useRef<number>(0);
  const CACHE_DURATION = 30 * 1000; // 30 seconds cache

  useEffect(() => {
    // Wait for both a valid session AND userData from /me so we use the correct workspace ID.
    if (!session?.access_token || !userData) return;
    const now = Date.now();
    if (!fetchingRef.current && (now - lastFetchRef.current) > CACHE_DURATION) {
      fetchingRef.current = true;
      lastFetchRef.current = now;
      Promise.all([fetchWorkspaces(), fetchUsageData(currentWorkspace?.id)]).finally(() => {
        fetchingRef.current = false;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.access_token, userData]);

  const fetchUsageData = async (wsId?: string) => {
    try {
      const apiUrl = import.meta.env.VITE_API_URL ?? '';
      const workspaceIdParam = wsId || currentWorkspace?.id || localStorage.getItem('selectedWorkspaceId');
      const url = workspaceIdParam
        ? `${apiUrl}/api/usage?workspaceId=${workspaceIdParam}`
        : `${apiUrl}/api/usage`;
      const response = await fetch(url, {
        headers: {
          'Authorization': `Bearer ${session?.access_token}`,
        },
      });

      if (!response.ok) {
        if (response.status === 429) {
          console.warn('Rate limit hit for usage endpoint, will retry later');
          return;
        }
        const contentType = response.headers.get('content-type');
        if (contentType && contentType.includes('application/json')) {
          const errorData = await response.json();
          console.error('Error fetching usage data:', errorData);
        }
        return;
      }

      const data = await response.json();
      setUsageData(data);
    } catch (error) {
      console.error('Error fetching usage data:', error);
    }
  };

  const fetchWorkspaces = async () => {
    try {
      setLoading(true);
      const apiUrl = import.meta.env.VITE_API_URL ?? '';
      const response = await fetch(`${apiUrl}/api/workspaces`, {
        headers: {
          'Authorization': `Bearer ${session?.access_token}`,
        },
      });

      if (!response.ok) {
        if (response.status === 429) {
          console.warn('Rate limit hit for workspaces endpoint, will retry later');
          return;
        }
        const contentType = response.headers.get('content-type');
        if (contentType && contentType.includes('application/json')) {
          const errorData = await response.json();
          console.error('Error fetching workspaces:', errorData);
        }
        return;
      }

      const data = await response.json();
      setWorkspaces(data.workspaces || []);
    } catch (error) {
      console.error('Error fetching workspaces:', error);
    } finally {
      setLoading(false);
    }
  };

  const switchWorkspace = (workspaceId: string) => {
    if (currentWorkspace?.id === workspaceId) return;
    // A workspace switch is a HARD context boundary — different accounts, graph, plan and
    // home. Persist the choice and reload into it SYNCHRONOUSLY on the first click. The
    // old path pre-fetched /me behind a `loading` guard before reloading, so a slow or
    // failed fetch left `loading` stuck and swallowed the next clicks (which is why it
    // took 3-4). The reload re-fetches everything for the new workspace on boot and
    // validates access there, so none of that pre-work is needed here.
    try {
      localStorage.setItem('selectedWorkspaceId', workspaceId);
      localStorage.removeItem('root.tabs.v1');   // open tabs belong to the old workspace
    } catch { /* ignore */ }
    window.location.href = '/';                    // HomeRoute → the plan-appropriate home
  };

  const createWorkspace = async (confirmBilling = false) => {
    const workspaceName = pendingWorkspace?.name || newWorkspaceName;
    const workspaceIcon = pendingWorkspace?.icon || newWorkspaceIcon;

    if (!workspaceName.trim()) {
      toast({
        title: t('shell.workspace.error'),
        description: t('shell.workspace.nameRequired'),
        variant: 'destructive',
      });
      return;
    }

    try {
      setCreating(true);
      const apiUrl = import.meta.env.VITE_API_URL ?? '';
      const response = await fetch(`${apiUrl}/api/workspaces`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${session?.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: workspaceName.trim(),
          icon: workspaceIcon || null,
          confirmBilling,
        }),
      });

      if (response.status === 402) {
        const data = await response.json();
        // Partner: at the client limit, adding a workspace adds a client (+$/mo).
        // Open the confirm dialog; on confirm we bump the Stripe quantity then create.
        if (data.error === 'add_client_required' && !selfHosted) {
          setPendingWorkspace({ name: workspaceName.trim(), icon: workspaceIcon });
          setBillingInfo({
            monthlyPrice: data.per_workspace_usd ?? 100,
            planName: data.current_plan === 'scale' ? 'Partner' : (data.current_plan ?? 'Partner'),
            currentWorkspaces: data.limit ?? 0,
          });
          setCreateDialogOpen(false);
          setBillingDialogOpen(true);
          return;
        }
        if (data.error === 'billing_confirmation_required' && !selfHosted) {
          setPendingWorkspace({ name: workspaceName.trim(), icon: workspaceIcon });
          setBillingInfo(data.pricing);
          setCreateDialogOpen(false);
          setBillingDialogOpen(true);
          return;
        }
        // Flat-plan workspace cap hit — show the plan's friendly message and point at
        // Billing, not the raw error code. Custom includes more workspaces.
        if (data.error === 'workspace_limit_reached') {
          setCreateDialogOpen(false);
          const limit = data.limit ?? 1;
          toast({
            title: t('shell.workspace.limitReached'),
            description: data.message
              || t('shell.workspace.limitBody', { count: limit }),
            variant: 'destructive',
          });
          return;
        }
      }

      if (response.ok) {
        const data = await response.json();
        const newWorkspace = data.workspace;
        setWorkspaces([...workspaces, newWorkspace]);
        localStorage.setItem('selectedWorkspaceId', newWorkspace.id);
        setCreateDialogOpen(false);
        setBillingDialogOpen(false);
        setNewWorkspaceName('');
        setNewWorkspaceIcon(null);
        setPendingWorkspace(null);
        setBillingInfo(null);
        refreshUserData();
        fetchUsageData();

        if (data.billing?.added) {
          toast({
            title: t('shell.workspace.created'),
            description: t('shell.workspace.createdBilled', { name: newWorkspace.name }),
          });
        } else {
          toast({
            title: t('shell.workspace.created'),
            description: t('shell.workspace.createdSelected', { name: newWorkspace.name }),
          });
        }
      } else {
        const errorData = await response.json().catch(() => ({}));
        throw new Error(errorData.error || errorData.message || t('shell.workspace.createFailed'));
      }
    } catch (error: any) {
      console.error('Error creating workspace:', error);
      toast({
        title: t('shell.workspace.error'),
        description: error.message || t('shell.workspace.createFailed'),
        variant: 'destructive',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleBillingConfirm = async () => {
    // Partner add-client: bump the Stripe subscription quantity first (this lifts
    // the workspace limit), then create the workspace.
    try {
      setCreating(true);
      const apiUrl = import.meta.env.VITE_API_URL ?? '';
      const r = await fetch(`${apiUrl}/api/billing/add-clients`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${session?.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: 1 }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        throw new Error(e.detail || e.error || t('shell.workspace.addClientFailed'));
      }
    } catch (err: any) {
      toast({ title: t('shell.workspace.error'), description: err.message || t('shell.workspace.addClientShort'), variant: 'destructive' });
      setCreating(false);
      return;
    }
    await createWorkspace();
  };

  const handleBillingCancel = () => {
    setBillingDialogOpen(false);
    setPendingWorkspace(null);
    setBillingInfo(null);
    if (pendingWorkspace) {
      setNewWorkspaceName(pendingWorkspace.name);
      setNewWorkspaceIcon(pendingWorkspace.icon);
    }
  };

  const handleRenameClick = (e: React.MouseEvent, workspace: any) => {
    e.stopPropagation();
    setRenameWorkspaceId(workspace.id);
    setRenameValue(workspaceLabel(workspace, userData));
    setDropdownOpen(false);
    setRenameDialogOpen(true);
  };

  const renameWorkspace = async () => {
    if (!renameWorkspaceId || !renameValue.trim()) return;
    try {
      setRenaming(true);
      const apiUrl = import.meta.env.VITE_API_URL ?? '';
      // The name shown is the team's (GET-1235), so that is what renaming changes. A workspace
      // without a team falls back to its own name.
      const target = displayWorkspaces.find(w => w.id === renameWorkspaceId);
      const teamId = target?.team_id ?? (renameWorkspaceId === currentWorkspace?.id ? activeTeam(userData)?.id : undefined);
      const res = await fetch(teamId ? `${apiUrl}/api/teams/${teamId}` : `${apiUrl}/api/workspaces/${renameWorkspaceId}`, {
        method: 'PATCH',
        headers: { 'Authorization': `Bearer ${session?.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: renameValue.trim() }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.error === 'not_workspace_admin' ? t('settings.general.wsNameNotAllowed') : t('shell.workspace.renameFailed'));
      }
      setWorkspaces(ws => ws.map(w => w.id === renameWorkspaceId
        ? (teamId ? { ...w, team_name: renameValue.trim() } : { ...w, name: renameValue.trim() })
        // Other workspaces on the same team carry the same name.
        : (teamId && w.team_id === teamId ? { ...w, team_name: renameValue.trim() } : w)));
      setRenameDialogOpen(false);
      setRenameWorkspaceId(null);
      await refreshUserData();
      toast({ title: t('shell.workspace.renamed'), description: t('shell.workspace.renamedTo', { name: renameValue.trim() }) });
    } catch (err) {
      toast({ title: t('shell.workspace.error'), description: (err as Error)?.message || t('shell.workspace.renameFailed'), variant: 'destructive' });
    } finally {
      setRenaming(false);
    }
  };

  const handleDeleteClick = (e: React.MouseEvent, workspaceId: string) => {
    e.stopPropagation();
    const workspace = workspaces.find(w => w.id === workspaceId);
    setDeleteWorkspaceData(workspace);
    setWorkspaceToDelete(workspaceId);
    setDeleteDialogOpen(true);
  };

  const deleteWorkspace = async () => {
    if (!workspaceToDelete) return;

    try {
      setDeleting(true);
      const apiUrl = import.meta.env.VITE_API_URL ?? '';
      const url = `${apiUrl}/api/workspaces/${workspaceToDelete}`;

      const response = await fetch(url, {
        method: 'DELETE',
        headers: {
          'Authorization': `Bearer ${session?.access_token}`,
          'Content-Type': 'application/json',
        },
      });

      if (response.ok) {
        const data = await response.json();
        const deletedWorkspace = workspaces.find(w => w.id === workspaceToDelete);
        const wasCurrentWorkspace = currentWorkspace?.id === workspaceToDelete;
        setWorkspaces(workspaces.filter(w => w.id !== workspaceToDelete));
        setDeleteDialogOpen(false);
        setWorkspaceToDelete(null);
        setDeleteWorkspaceData(null);
        refreshUserData();
        fetchUsageData();

        if (wasCurrentWorkspace) {
          const remainingWorkspaces = workspaces.filter(w => w.id !== workspaceToDelete);
          if (remainingWorkspaces.length > 0) {
            await switchWorkspace(remainingWorkspaces[0].id);
          }
        }

        if (data.billingRemoved) {
          toast({
            title: t('shell.workspace.deleted'),
            description: t('shell.workspace.deletedBilled', { name: deletedWorkspace?.name || t('shell.workspace.fallbackName') }),
          });
        } else {
          toast({
            title: t('shell.workspace.deleted'),
            description: t('shell.workspace.deletedBody', { name: deletedWorkspace?.name || t('shell.workspace.fallbackName') }),
          });
        }
      } else {
        const errorData = await response.json().catch(() => ({}));
        const errorMessage = errorData.detail || errorData.error || `Failed to delete workspace (${response.status})`;
        console.error('[DELETE_WORKSPACE] Error response:', errorData);
        throw new Error(errorMessage);
      }
    } catch (error: any) {
      console.error('Error deleting workspace:', error);
      toast({
        title: t('shell.workspace.error'),
        description: error.message || t('shell.workspace.deleteFailed'),
        variant: 'destructive',
      });
    } finally {
      setDeleting(false);
    }
  };

  const popoverRef = useRef<HTMLDivElement>(null);
  // When collapsed the rail clips its own overflow, so the menu is rendered with fixed
  // positioning anchored to the trigger — that's the only way it escapes the rail and
  // sits on top of it instead of behind it.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuPos, setMenuPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const toggleDropdown = () => {
    if (!dropdownOpen && triggerRef.current) {
      const r = triggerRef.current.getBoundingClientRect();
      if (collapsed) {
        setMenuPos({ top: r.top, left: r.right + 8 });
      } else {
        setMenuPos({ top: r.bottom + 4, left: r.left });
      }
    }
    setDropdownOpen(o => !o);
  };

  // Close dropdown when dialog opens
  useEffect(() => {
    if (createDialogOpen) {
      setDropdownOpen(false);
    }
  }, [createDialogOpen]);

  // Close on outside click
  useEffect(() => {
    const h = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    if (dropdownOpen) document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [dropdownOpen]);

  if (!userData) {
    return null;
  }

  const WorkspaceIcon = currentWorkspace?.icon ? getWorkspaceIcon(currentWorkspace.icon) : null;
  // The list's row is fresher than /me after a rename or a new website in Settings.
  const websiteOf = (ws: { id?: string; website?: string | null } | null | undefined): string | null =>
    (ws?.id ? workspaces.find((w) => w.id === ws.id)?.website : null) ?? ws?.website ?? null;
  const currentWebsite = websiteOf(currentWorkspace as { id?: string; website?: string | null } | undefined);
  // The app icon a workspace set in Branding (GET-1231): /me's copy is the freshest after a save.
  const brandIcon = (w: { branding?: { icon?: unknown } | null } | null | undefined): string | null =>
    typeof w?.branding?.icon === 'string' ? w.branding.icon : null;
  const currentIcon = brandIcon(currentWorkspace) ?? brandIcon(workspaces.find((w) => w.id === currentWorkspace?.id));

  return (
    <>
      <div ref={popoverRef} className="relative w-full">
        {/* Trigger */}
        {!picker ? (
          // One team, one workspace (GET-1416): its logo and name, no switcher. The switcher's other
          // actions live elsewhere: the name in Settings > General, Sign out in your menu at the foot.
          collapsed ? (
            <div className="mx-auto flex h-8 w-8 items-center justify-center rounded-lg" title={railName}>
              <WorkspaceLogo name={railName} website={currentWebsite} icon={currentIcon} size={20} />
            </div>
          ) : (
            <div className="flex w-full min-w-0 items-center gap-2 px-1.5 py-1">
              <WorkspaceLogo name={railName} website={currentWebsite} icon={currentIcon} size={20} />
              <span className="flex-1 truncate text-left text-[13px] font-medium leading-tight text-foreground">{railName}</span>
            </div>
          )
        ) : selfHosted ? (
          // Self-host: single workspace, static (no switcher / no "New workspace")
          collapsed ? (
            <div className="mx-auto flex items-center justify-center w-8 h-8 rounded-lg">
              {WorkspaceIcon ? (
                <WorkspaceIcon className="h-4 w-4 text-gray-500 dark:text-white/50" />
              ) : (
                <Folder className="h-4 w-4 text-gray-500 dark:text-white/50" />
              )}
            </div>
          ) : (
            <div className="flex items-center gap-1.5 w-full px-2 py-1.5 min-w-0">
              <span className="flex-1 text-[13px] font-semibold text-gray-800 dark:text-foreground truncate text-left leading-tight">
                {railName}
              </span>
            </div>
          )
        ) : collapsed ? (
          <button
            ref={triggerRef}
            onClick={toggleDropdown}
            className="mx-auto flex items-center justify-center w-8 h-8 rounded-lg hover:bg-gray-100/70 dark:hover:bg-white/[0.05] transition-all duration-150"
            disabled={loading}
          >
            {currentWebsite || currentIcon ? (
              <WorkspaceLogo name={railName} website={currentWebsite} icon={currentIcon} size={20} />
            ) : WorkspaceIcon ? (
              <WorkspaceIcon className="h-4 w-4 text-gray-500 dark:text-white/50" />
            ) : (
              <Folder className="h-4 w-4 text-gray-500 dark:text-white/50" />
            )}
          </button>
        ) : (
          <button
            ref={triggerRef}
            onClick={toggleDropdown}
            className="flex items-center gap-2 w-full px-2 py-1.5 rounded-lg hover:bg-black/[0.035] dark:hover:bg-white/[0.05] transition-colors duration-fast min-w-0"
            disabled={loading}
          >
            {/* The company's logo in a 20px tile, the way the palette leads a row; its letter without one. */}
            <WorkspaceLogo name={railName} website={currentWebsite} icon={currentIcon} size={18} />
            <span className="flex-1 text-[13px] font-medium tracking-[-0.01em] text-foreground truncate text-left leading-tight">
              {railName}
            </span>
            <ChevronsUpDown className="h-3 w-3 text-muted-foreground/45 flex-shrink-0" />
          </button>
        )}

        {/* Popover: fixed and anchored to trigger so it escapes the sidebar's overflow-hidden and stays wide enough for full titles. */}
        {picker && !selfHosted && dropdownOpen && (
          <div
            className="fixed z-[60] w-52 overflow-hidden rounded-xl border border-border/60 bg-popover/95 p-1 text-popover-foreground shadow-[0_8px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.06)] backdrop-blur-md"
            style={{ top: menuPos.top, left: menuPos.left }}
          >
            {displayWorkspaces.map((workspace) => {
              const isCurrent = currentWorkspace?.id === workspace.id;
              return (
                <div
                  key={workspace.id}
                  className="group flex h-8 cursor-pointer items-center gap-2 rounded-lg px-2 transition-colors duration-fast hover:bg-hover"
                  onMouseEnter={() => setHoveredWorkspaceId(workspace.id)}
                  onMouseLeave={() => setHoveredWorkspaceId(null)}
                  onClick={(e) => {
                    if (isCurrent) {
                      handleRenameClick(e, workspace);
                      return;
                    }
                    setDropdownOpen(false);
                    switchWorkspace(workspace.id);
                  }}
                >
                  <WorkspaceLogo name={workspace.name ?? ''} website={workspace.website ?? null} icon={brandIcon(workspace)} size={18} />
                  <span className={`flex-1 truncate text-[13px] ${isCurrent ? 'font-medium text-foreground' : 'text-ink-2'}`}>
                    {workspaceLabel(workspace, userData)}
                  </span>
                  {hoveredWorkspaceId === workspace.id && (
                    <div className="flex items-center gap-0.5 flex-shrink-0">
                      <button
                        onClick={(e) => handleRenameClick(e, workspace)}
                        className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                        title={t('shell.workspace.rename')}
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      {!isCurrent && (
                        <button
                          onClick={(e) => handleDeleteClick(e, workspace.id)}
                          className="rounded p-0.5 text-muted-foreground transition-colors hover:text-risk"
                          title={t('common.delete')}
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  )}
                  {!hoveredWorkspaceId || hoveredWorkspaceId !== workspace.id ? (
                    isCurrent ? <Check className="h-3.5 w-3.5 flex-shrink-0 text-foreground" strokeWidth={2} /> : null
                  ) : null}
                </div>
              );
            })}
            {ALLOW_NEW_WORKSPACE && (
              <>
                <div className="-mx-1 my-1 h-px bg-border/70" />
                {isWorkspaceLimitReached ? (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setDropdownOpen(false);
                      navigate('/settings?section=billing');
                    }}
                    className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-[13px] text-ink-2 transition-colors duration-fast hover:bg-hover hover:text-foreground"
                    title={t('shell.workspace.limitTitle', { limit: usageData?.usage?.workspaces?.limit ?? 1, plan: usageData?.plan?.name ?? t('shell.workspace.trialEnded') })}
                  >
                    <span className="flex items-center gap-2">
                      <Lock className="h-3.5 w-3.5" />
                      {t('shell.workspace.new')}
                    </span>
                    <span className="text-[11.5px] text-muted-foreground">{t('shell.upgrade')}</span>
                  </button>
                ) : (
                  <button
                    onClick={(e) => { e.stopPropagation(); setDropdownOpen(false); setCreateDialogOpen(true); }}
                    className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[13px] text-ink-2 transition-colors duration-fast hover:bg-hover hover:text-foreground"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('shell.workspace.new')}
                  </button>
                )}
              </>
            )}
            <div className="-mx-1 my-1 h-px bg-border/50" />
            <button
              onClick={(e) => { e.stopPropagation(); setDropdownOpen(false); void signOut().then(() => navigate('/')); }}
              className="flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[12.5px] text-muted-foreground transition-colors duration-fast hover:bg-hover hover:text-foreground"
            >
              <LogOut className="h-3.5 w-3.5" />
              {t('shell.signOut')}
            </button>
          </div>
        )}
      </div>

      {/* Create Workspace Dialog */}
      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('shell.workspace.new')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <Label htmlFor="workspace-name">{t('shell.workspace.name')}</Label>
              <Input
                id="workspace-name"
                placeholder={t('shell.workspace.namePlaceholder')}
                value={newWorkspaceName}
                onChange={(e) => setNewWorkspaceName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !creating) {
                    createWorkspace();
                  }
                }}
              />
            </div>
            <div className="space-y-2">
              <Label>{t('shell.workspace.icon')} <span className="font-normal text-muted-foreground">{t('shell.workspace.optional')}</span></Label>
              <div className="grid grid-cols-6 gap-2">
                {workspaceIcons.map((iconItem) => {
                  const IconComponent = iconItem.icon;
                  const iconValue = iconItem.name;
                  return (
                    <Card
                      key={iconValue}
                      className={`flex aspect-square cursor-pointer items-center justify-center rounded-lg shadow-none transition-colors duration-fast ${
                        newWorkspaceIcon === iconValue
                          ? "border-foreground/60 bg-hover"
                          : "border-border hover:bg-hover"
                      }`}
                      onClick={() => setNewWorkspaceIcon(newWorkspaceIcon === iconValue ? null : iconValue)}
                    >
                      <IconComponent className="h-4 w-4 text-ink-2" strokeWidth={1.6} />
                    </Card>
                  );
                })}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setCreateDialogOpen(false)}
              disabled={creating}
            >
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => createWorkspace()}
              disabled={creating}
            >
              {creating ? t('shell.workspace.creating') : t('common.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Billing Confirmation Dialog */}
      <Dialog open={billingDialogOpen} onOpenChange={setBillingDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('shell.workspace.addTitle')}</DialogTitle>
            <DialogDescription>
              {t('shell.workspace.addBody')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {billingInfo && (
              <>
                <div className="space-y-2 rounded-lg border border-border px-4 py-3 text-[13px]">
                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t('shell.workspace.workspace')}</span>
                    <span className="font-medium">{pendingWorkspace?.name}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t('shell.workspace.additionalCost')}</span>
                    <span className="font-medium tabular-nums">{t('shell.workspace.perMonth', { price: billingInfo.monthlyPrice })}</span>
                  </div>
                  <div className="flex justify-between items-center">
                    <span className="text-muted-foreground">{t('shell.workspace.yourPlan')}</span>
                    <span className="capitalize">{billingInfo.planName}</span>
                  </div>
                </div>
                <p className="text-[12.5px] text-muted-foreground">
                  {t('shell.workspace.prorated', { price: billingInfo.monthlyPrice })}
                </p>
              </>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={handleBillingCancel}
              disabled={creating}
            >
              {t('common.cancel')}
            </Button>
            <Button
              onClick={handleBillingConfirm}
              disabled={creating}
            >
              {creating ? t('shell.workspace.creating') : t('shell.workspace.createAndAdd')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Workspace Dialog */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('shell.workspace.deleteTitle', { name: deleteWorkspaceData?.name ?? t('shell.workspace.workspaceLower') })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('shell.workspace.deleteBody')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={deleteWorkspace}
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? t('common.deleting') : t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {/* Rename Workspace Dialog */}
      <Dialog open={renameDialogOpen} onOpenChange={setRenameDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('shell.workspace.renameTitle')}</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <Input
              placeholder={t('shell.workspace.namePlaceholder')}
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !renaming) renameWorkspace(); }}
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameDialogOpen(false)} disabled={renaming}>{t('common.cancel')}</Button>
            <Button onClick={renameWorkspace} disabled={renaming || !renameValue.trim()}>
              {renaming ? t('common.saving') : t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
