// Workspace Skills table inside Company Brain (GET-1968, GET-1969).
// Placed directly below History and above Repo files in the Brain panel. Lists every skill visible
// to this member with version, owner, scope, visibility (Shared / Personal), and updated timestamp,
// plus a "+ New skill" proposer. Search sits on the shared top bar alongside the filter pills.
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Eye, Plus, ShieldCheck, Sparkles, Tag, Trash2, User } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Grid, td } from "@/components/logdrawer/table";
import { useApi } from "@/lib/useApi";
import { when } from "@/lib/format";
import { cn } from "@/lib/utils";
import { type BrainMember, type BrainSkill } from "@/lib/brain";

type SkillsResponse = {
  skills: BrainSkill[];
  members: BrainMember[];
  rights: { read: boolean; propose: boolean; decide: boolean; write: boolean };
  current_user_id: string | null;
};

const inputCls =
  "h-8 w-full rounded-lg border border-border/70 bg-card px-2.5 text-[12.5px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-foreground/30";
const areaCls =
  "w-full rounded-lg border border-border/70 bg-card p-2.5 text-[12.5px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-foreground/30";

export function BrainSkillsView({
  onOpen,
  query = "",
  tabsSlot,
}: {
  onOpen: (path: string) => void;
  query?: string;
  tabsSlot?: HTMLSpanElement | null;
}) {
  const { ws, call } = useApi();
  const cache = useQueryClient();
  const [filter, setFilter] = useState<"all" | "shared" | "personal">("all");
  const [newOpen, setNewOpen] = useState(false);

  const q = useQuery({
    queryKey: ["brain-skills", ws],
    enabled: !!ws,
    refetchInterval: 20_000,
    queryFn: () => call<SkillsResponse>("/api/brain/skills"),
  });

  const skills = q.data?.skills ?? [];
  const members = q.data?.members ?? [];
  const canPropose = !!q.data?.rights?.propose;
  const canWrite = !!q.data?.rights?.write;
  const currentUserId = q.data?.current_user_id ?? null;
  const [deleteTarget, setDeleteTarget] = useState<BrainSkill | null>(null);
  const [deleting, setDeleting] = useState(false);

  const canDeleteSkill = (s: BrainSkill) =>
    canWrite || (!s.shared && !!currentUserId && s.created_by === currentUserId);

  const confirmDeleteSkill = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      const r = await call<{ deleted?: boolean; proposal?: { id: string } | null; routed_to_proposal?: boolean }>(
        `/api/brain/skills?path=${encodeURIComponent(deleteTarget.path)}`,
        { method: "DELETE" },
      );
      setDeleteTarget(null);
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["brain-skills", ws] }),
        cache.invalidateQueries({ queryKey: ["brain", ws] }),
      ]);
      if (r?.routed_to_proposal) {
        toast.success("Skill removal proposed in Changelog for review");
      } else {
        toast.success("Skill deleted");
      }
    } catch (e) {
      toast.error((e as Error).message || "Could not delete skill");
    } finally {
      setDeleting(false);
    }
  };

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return skills.filter((s) => {
      if (filter === "shared" && !s.shared) return false;
      if (filter === "personal" && s.shared) return false;
      if (!needle) return true;
      return `${s.title} ${s.owner_name} ${s.scope} ${s.path}`.toLowerCase().includes(needle);
    });
  }, [skills, filter, query]);

  const [form, setForm] = useState({
    title: "",
    owner: "",
    scope: "",
    version: "1.0",
    visibility: "workspace" as "workspace" | "personal",
    inputs: "",
    outputs: "",
    acceptance: "",
    body: "",
  });
  const [creating, setCreating] = useState(false);

  const submitSkill = async () => {
    if (!form.title.trim()) return;
    setCreating(true);
    try {
      const r = await call<{ proposal?: { id: string } | null; skipped?: string | null; skill?: BrainSkill }>("/api/brain/skills", {
        method: "POST",
        body: JSON.stringify({
          title: form.title.trim(),
          owner: form.owner || null,
          scope: form.scope.trim() || undefined,
          version: form.version.trim() || "1.0",
          visibility: form.visibility,
          inputs: form.inputs.split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean),
          outputs: form.outputs.split(/\r?\n|,/).map((x) => x.trim()).filter(Boolean),
          acceptance_criteria: form.acceptance.split(/\r?\n/).map((x) => x.trim()).filter(Boolean),
          body: form.body.trim(),
        }),
      });
      setNewOpen(false);
      setForm({ title: "", owner: "", scope: "", version: "1.0", visibility: "workspace", inputs: "", outputs: "", acceptance: "", body: "" });
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["brain-skills", ws] }),
        cache.invalidateQueries({ queryKey: ["brain", ws] }),
      ]);
      if (r?.skipped) {
        toast("No change to propose for this skill");
      } else {
        toast.success(r?.proposal ? "Skill proposed for workspace review" : "Personal skill created");
      }
    } catch (e) {
      toast.error((e as Error).message || "Could not create skill");
    } finally {
      setCreating(false);
    }
  };

  const sharedCount = skills.filter((s) => s.shared).length;
  const personalCount = skills.filter((s) => !s.shared).length;

  const controls = (
    <div className="flex items-center gap-2">
      <div className="root-pill-group text-[11.5px]">
        {(
          [
            { id: "all", label: "All", count: skills.length },
            { id: "shared", label: "Shared", count: sharedCount },
            { id: "personal", label: "Personal", count: personalCount },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setFilter(t.id)}
            className={cn(
              "rounded-md px-2.5 py-0.5 transition-colors",
              filter === t.id ? "root-pill-active" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label} <span className="ml-0.5 tabular-nums text-muted-foreground">{t.count}</span>
          </button>
        ))}
      </div>
      {canPropose && (
        <Button
          size="sm"
          className="h-7 gap-1 text-[12px]"
          onClick={() => {
            setForm((prev) => ({ ...prev, owner: prev.owner || currentUserId || "" }));
            setNewOpen(true);
          }}
        >
          <Plus className="size-3.5" />
          New skill
        </Button>
      )}
    </div>
  );

  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden">
      {tabsSlot ? createPortal(controls, tabsSlot) : (
        <div className="flex items-center justify-end gap-2 border-b border-hairline px-4 py-2">
          {controls}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        <Grid
          cols={[
            { label: "Skill", icon: Sparkles },
            { label: "Owner", icon: User, w: 185 },
            { label: "Scope", icon: Tag, w: 175 },
            { label: "Visibility", icon: Eye, w: 110 },
            { label: "Updated", icon: Clock, w: 110 },
            { label: "", w: 44 },
          ]}
          minWidth={740}
          resizeKey="brain-skills"
          loading={q.isLoading}
          empty={q.error ? "Could not load workspace skills." : "No skills in brain/skills/ yet."}
        >
          {visible.map((s) => (
            <tr
              key={s.path}
              onClick={() => onOpen(s.path)}
              onKeyDown={(e) => { if (e.key === "Enter") onOpen(s.path); }}
              tabIndex={0}
              className="group cursor-pointer outline-none hover:bg-hover focus-visible:bg-hover"
            >
              <td className={cn(td, "text-foreground")}>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium">{s.title}</span>
                  <span className="shrink-0 rounded bg-muted px-1.5 py-px font-mono text-[10.5px] text-muted-foreground">
                    v{s.version}
                  </span>
                </div>
              </td>
              <td className={cn(td, "text-ink-2")}>
                {s.joint_governance ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#EAF6EE] px-2 py-0.5 text-[11px] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                    <ShieldCheck className="size-3" />
                    Joint governance
                  </span>
                ) : s.unowned ? (
                  <span className="inline-flex items-center rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400">
                    Unowned
                  </span>
                ) : (
                  <span className="truncate">{s.owner_name}</span>
                )}
              </td>
              <td className={cn(td, "font-mono text-[12px] text-muted-foreground")}>{s.scope}</td>
              <td className={td}>
                <span className={cn(
                  "inline-flex rounded-md px-1.5 py-0.5 text-[11px] font-medium",
                  s.shared ? "bg-muted text-foreground" : "border border-border/70 text-muted-foreground",
                )}>
                  {s.shared ? "Shared" : "Personal"}
                </span>
              </td>
              <td className={cn(td, "tabular-nums text-muted-foreground")}>{s.updated_at ? when(s.updated_at) : "—"}</td>
              <td className={cn(td, "text-right")} onClick={(e) => e.stopPropagation()}>
                {canDeleteSkill(s) && (
                  <button
                    type="button"
                    aria-label={`Delete ${s.title}`}
                    title={`Delete ${s.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleteTarget(s);
                    }}
                    className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground/70 opacity-70 transition-colors hover:bg-destructive/10 hover:text-destructive group-hover:opacity-100"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </td>
            </tr>
          ))}
        </Grid>
      </div>

      {/* Propose / Create Skill Dialog */}
      <Dialog open={newOpen} onOpenChange={(o) => { if (!creating) setNewOpen(o); }}>
        <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-[520px]">
          <DialogHeader className="border-b border-hairline px-5 py-3.5 text-left">
            <DialogTitle className="flex items-center gap-2 text-[14.5px]">
              <Sparkles className="size-4" />
              New Brain skill
            </DialogTitle>
            <DialogDescription className="text-[12px]">
              Shared workspace skills go through mutual review; personal skills stay private until you share them.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[65vh] space-y-3 overflow-y-auto px-5 py-4 text-[12.5px]">
            <div>
              <label className="mb-1 block font-medium text-ink-2">Skill name</label>
              <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. YouTube script creation" className={inputCls} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium text-ink-2">Owner</label>
                <select value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} className={inputCls}>
                  <option value="">Unowned</option>
                  {members.map((m) => (
                    <option key={m.user_id} value={m.user_id}>{m.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">Visibility</label>
                <select value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value as "workspace" | "personal" })} className={inputCls}>
                  <option value="workspace">Shared with workspace</option>
                  <option value="personal">Personal (only me)</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium text-ink-2">Scope</label>
                <input value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })} placeholder="e.g. youtube-scripts" className={inputCls} />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">Version</label>
                <input value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} placeholder="1.0" className={inputCls} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-medium text-ink-2">Inputs (comma separated)</label>
                <input value={form.inputs} onChange={(e) => setForm({ ...form, inputs: e.target.value })} placeholder="brief, viewer promise" className={inputCls} />
              </div>
              <div>
                <label className="mb-1 block font-medium text-ink-2">Outputs (comma separated)</label>
                <input value={form.outputs} onChange={(e) => setForm({ ...form, outputs: e.target.value })} placeholder="script, asset CTA" className={inputCls} />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-medium text-ink-2">Acceptance criteria (one per line)</label>
              <textarea rows={2} value={form.acceptance} onChange={(e) => setForm({ ...form, acceptance: e.target.value })} placeholder="Passes brand verification&#10;Cites dated evidence for every claim" className={areaCls} />
            </div>
            <div>
              <label className="mb-1 block font-medium text-ink-2">Instructions</label>
              <textarea rows={3} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} placeholder="How to run this skill step by step…" className={areaCls} />
            </div>
          </div>
          <DialogFooter className="border-t border-hairline px-5 py-3">
            <Button variant="ghost" size="sm" onClick={() => setNewOpen(false)} disabled={creating}>Cancel</Button>
            <Button size="sm" onClick={() => void submitSkill()} disabled={creating || !form.title.trim()}>
              {creating ? "Saving…" : form.visibility === "personal" ? "Create personal skill" : "Propose shared skill"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog open={!!deleteTarget} onOpenChange={(o) => { if (!deleting && !o) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete skill?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget
                ? `Remove "${deleteTarget.title}" (${deleteTarget.path.replace(/^brain\//, "")}) from workspace skills?`
                : "Remove this skill?"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={(e) => {
                e.preventDefault();
                void confirmDeleteSkill();
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
