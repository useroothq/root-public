// The GTM Brain's own file tree sidebar inside the unified Brain card.
import { useState } from "react";
import { Check, ChevronRight, ChevronsUpDown, Clock, FileText, Folder, FolderOpen, Network, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import {
  fileName,
  filterFiles,
  filterTree,
  readFolded,
  shownFiles,
  shownFolders,
  toggleFold,
  writeFolded,
  type BrainFileRow,
  type BrainFolder,
  type BrainSummary,
  type BrainView,
} from "@/lib/brain";

const row = "flex w-full items-center gap-2 rounded-lg px-2 py-[5px] text-left text-[12.5px] transition-colors";
const activeCls = "bg-[#EAF6EE] font-medium text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]";
const idleCls = "font-normal text-foreground/80 hover:bg-hover/70 hover:text-foreground";
const dot = <span aria-label="Suggested update" className="size-1.5 flex-shrink-0 rounded-full bg-[#066B39] dark:bg-[#3DD68C]" />;

/** A file's name, ".md" muted. */
export function FileName({ f, className }: { f: { name?: string; path: string }; className?: string }) {
  const n = fileName(f);
  return (
    <span className={cn("truncate", className)}>
      {n.stem}
      <span className="opacity-55">{n.ext}</span>
    </span>
  );
}

/** A folder's files split into its own and one level of subfolders (brain/reports/<kind>/), newest first. Pure. */
export function subfolders(files: BrainFileRow[]) {
  const direct: BrainFileRow[] = [];
  const by = new Map<string, BrainFileRow[]>();
  for (const x of files) {
    const parts = x.path.split("/");
    if (parts.length > 3) {
      const k = parts[2];
      by.set(k, [...(by.get(k) ?? []), x]);
    } else direct.push(x);
  }
  const label = (k: string) => {
    const t = k.replace(/[-_]+/g, " ").trim();
    return t ? t[0].toUpperCase() + t.slice(1) : k;
  };
  const groups = [...by.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, list]) => ({
      key,
      label: label(key),
      files: [...list].sort((a, b) => b.path.localeCompare(a.path)),
    }));
  return { direct, groups };
}

const KIND_LABEL: Record<string, string> = {
  product: "Product",
  service: "Service",
  brand: "Brand",
  custom: "Custom",
};

export function BrainPanel({
  files,
  folders,
  proposed,
  view,
  brains = [],
  activeBrain = null,
  canCreateBrain = false,
  onSelectBrain,
  onCreateBrain,
  onRenameBrain,
  onDeleteBrain,
  onOverview,
  onChangelog,
  onSkills,
  onFolder,
  onFile,
}: {
  files: BrainFileRow[];
  folders: BrainFolder[];
  proposed: number;
  view: BrainView;
  brains?: BrainSummary[];
  activeBrain?: BrainSummary | null;
  canCreateBrain?: boolean;
  onSelectBrain?: (slug: string) => void;
  onCreateBrain?: () => void;
  onRenameBrain?: (brain: BrainSummary) => void;
  onDeleteBrain?: (brain: BrainSummary) => void;
  onOverview: () => void;
  onChangelog: () => void;
  onSkills: () => void;
  onFolder: (key: string) => void;
  onFile: (path: string) => void;
  onSearch: (q: string) => void;
  onCollapse: () => void;
}) {
  const skillCount = folders.find((f) => f.key === "skills")?.count ?? 0;
  const [brainMenuOpen, setBrainMenuOpen] = useState(false);
  const [folded, setFolded] = useState<string[]>(() => readFolded());
  const fold = (key: string) =>
    setFolded((f) => {
      const next = toggleFold(f, key);
      writeFolded(next);
      return next;
    });
  const tree = filterTree(shownFolders(folders), "");
  const top = filterFiles(shownFiles(files), "");
  const openPath = view.kind === "file" ? view.path : null;

  const fileRow = (x: BrainFileRow, nested = false) => {
    const active = openPath === x.path;
    return (
      <li key={x.path}>
        <button
          type="button"
          onClick={() => onFile(x.path)}
          aria-current={active ? "page" : undefined}
          title={x.title}
          className={cn(row, nested && "py-[4px]", active ? activeCls : idleCls)}
        >
          <FileText
            className={cn("size-3.5 flex-shrink-0", active ? "text-[#066B39] dark:text-[#3DD68C]" : "text-muted-foreground/75")}
            strokeWidth={1.65}
          />
          <FileName f={x} className="flex-1" />
          {(x.proposed ?? 0) > 0 && dot}
        </button>
      </li>
    );
  };

  return (
    <aside aria-label="Brain" className="flex h-full w-[258px] flex-shrink-0 flex-col border-r border-hairline bg-background/40">
      <nav className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4 pt-3">
        <div className="flex flex-col gap-0.5">
          {brains.length > 0 && onSelectBrain ? (
            <div className="mb-1 flex items-center gap-0.5">
              <DropdownMenu open={brainMenuOpen} onOpenChange={setBrainMenuOpen}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="Switch brain"
                    title="Switch brain"
                    className={cn(
                      "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left transition-colors",
                      view.kind === "overview"
                        ? "bg-black/[0.045] text-foreground dark:bg-white/[0.07]"
                        : "text-foreground/85 hover:bg-black/[0.03] hover:text-foreground dark:hover:bg-white/[0.05]",
                    )}
                  >
                    <Network className="size-3.5 flex-shrink-0 text-muted-foreground" strokeWidth={1.65} />
                    <span className="flex-1 truncate text-[13px] font-medium tracking-[-0.01em]">{activeBrain?.name || "Brain"}</span>
                    {proposed > 0 && (
                      <span className="rounded-md bg-black/[0.05] px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums text-muted-foreground dark:bg-white/[0.08]">
                        {proposed}
                      </span>
                    )}
                    <ChevronsUpDown className="size-3 flex-shrink-0 text-muted-foreground/45" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  sideOffset={4}
                  className="w-[228px] rounded-xl border border-border/60 bg-popover/95 p-1 shadow-[0_8px_28px_-6px_rgba(0,0,0,0.12),0_2px_6px_-2px_rgba(0,0,0,0.06)] backdrop-blur-md"
                >
                  {brains.map((b) => {
                    const selected = activeBrain ? b.slug === activeBrain.slug : b.is_default;
                    const canRename = Boolean(onRenameBrain);
                    const canDelete = Boolean(onDeleteBrain && !b.is_default);
                    const hasActions = canRename || canDelete;
                    return (
                      <DropdownMenuItem
                        key={b.id}
                        onSelect={() => {
                          onSelectBrain(b.slug);
                          onOverview();
                        }}
                        className="group flex items-center gap-2 rounded-lg px-2 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className={cn("truncate text-[12.5px] leading-tight", selected ? "font-medium text-foreground" : "text-foreground/85")}>
                            {b.name}
                          </div>
                          <div className="mt-0.5 text-[10.5px] text-muted-foreground/75">
                            {KIND_LABEL[b.kind] ?? b.kind}
                          </div>
                        </div>
                        <div className={cn("flex items-center gap-1.5 flex-shrink-0", hasActions && "group-hover:hidden group-focus-within:hidden")}>
                          {b.proposed > 0 && (
                            <span className="rounded-md bg-black/[0.05] px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground dark:bg-white/[0.08]">
                              {b.proposed}
                            </span>
                          )}
                          {selected && <Check className="size-3.5 flex-shrink-0 text-foreground" strokeWidth={2} />}
                        </div>
                        {hasActions && (
                          <div className="hidden items-center gap-0.5 flex-shrink-0 group-hover:flex group-focus-within:flex">
                            {canRename && (
                              <button
                                type="button"
                                aria-label={`Rename ${b.name}`}
                                title="Rename brain"
                                onPointerDown={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                }}
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setBrainMenuOpen(false);
                                  onRenameBrain?.(b);
                                }}
                                className="rounded p-1 text-muted-foreground transition-colors hover:bg-black/[0.06] hover:text-foreground dark:hover:bg-white/[0.08]"
                              >
                                <Pencil className="size-3" />
                              </button>
                            )}
                            {canDelete && (
                              <button
                                type="button"
                                aria-label={`Delete ${b.name}`}
                                title="Delete brain"
                                onPointerDown={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                }}
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setBrainMenuOpen(false);
                                  onDeleteBrain?.(b);
                                }}
                                className="rounded p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                              >
                                <Trash2 className="size-3" />
                              </button>
                            )}
                          </div>
                        )}
                      </DropdownMenuItem>
                    );
                  })}
                  {canCreateBrain && onCreateBrain && (
                    <>
                      <DropdownMenuSeparator className="-mx-1 my-1 bg-border/50" />
                      <DropdownMenuItem
                        onSelect={onCreateBrain}
                        className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[12.5px] text-muted-foreground hover:text-foreground"
                      >
                        <Plus className="size-3.5" />
                        <span>New brain</span>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOverview}
              aria-current={view.kind === "overview" ? "page" : undefined}
              className={cn(row, view.kind === "overview" ? activeCls : idleCls)}
            >
              <Network
                className={cn("size-3.5 flex-shrink-0", view.kind === "overview" ? "text-[#066B39] dark:text-[#3DD68C]" : "text-muted-foreground")}
                strokeWidth={1.65}
              />
              <span className="flex-1 truncate">{activeBrain?.name || "Brain"}</span>
              {proposed > 0 && (
                <span className="rounded-full bg-[#EAF6EE] px-1.5 py-0.5 text-[10.5px] font-medium tabular-nums text-[#066B39] dark:bg-[#3DD68C]/15 dark:text-[#3DD68C]">
                  {proposed}
                </span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onChangelog}
            aria-current={view.kind === "changelog" ? "page" : undefined}
            className={cn(row, view.kind === "changelog" ? activeCls : idleCls)}
          >
            <Clock
              className={cn("size-3.5 flex-shrink-0", view.kind === "changelog" ? "text-[#066B39] dark:text-[#3DD68C]" : "text-muted-foreground")}
              strokeWidth={1.65}
            />
            <span className="flex-1 truncate">History</span>
          </button>

          <button
            type="button"
            onClick={onSkills}
            aria-current={view.kind === "skills" ? "page" : undefined}
            className={cn(row, view.kind === "skills" ? activeCls : idleCls)}
          >
            <Sparkles
              className={cn("size-3.5 flex-shrink-0", view.kind === "skills" ? "text-[#066B39] dark:text-[#3DD68C]" : "text-muted-foreground")}
              strokeWidth={1.65}
            />
            <span className="flex-1 truncate">Skills</span>
            {skillCount > 0 && (
              <span className="text-[11px] tabular-nums opacity-65">{skillCount}</span>
            )}
          </button>
        </div>

        <p className="px-2 pb-1 pt-4 text-[11px] font-medium text-muted-foreground/75">Repo files</p>
        <ul className="flex flex-col gap-0.5">
          {top.map((x) => fileRow(x))}
          {tree.map((f) => {
            const open = !folded.includes(f.key);
            const active = view.kind === "folder" && view.key === f.key;
            const Icon = open ? FolderOpen : Folder;
            return (
              <li key={f.key}>
                <div className={cn("group flex items-center rounded-lg transition-colors", active ? activeCls : "hover:bg-hover/70")}>
                  <button
                    type="button"
                    onClick={() => fold(f.key)}
                    aria-label={open ? `Fold ${f.label}` : `Open ${f.label}`}
                    aria-expanded={open}
                    className="inline-flex size-6 flex-shrink-0 items-center justify-center text-muted-foreground"
                  >
                    <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onFolder(f.key)}
                    className={cn(row, "px-1 hover:bg-transparent", active ? "font-medium text-[#066B39] dark:text-[#3DD68C]" : "font-normal text-foreground/80")}
                  >
                    <Icon className="size-3.5 flex-shrink-0 opacity-75" strokeWidth={1.65} />
                    <span className="flex-1 truncate">{f.label}</span>
                    {f.proposed > 0 && dot}
                    <span className="text-[11px] tabular-nums opacity-65">{f.count}</span>
                  </button>
                </div>
                {open && f.files.length > 0 && (
                  <ul className="ml-[20px] mt-0.5 flex flex-col gap-0.5 border-l border-hairline pl-1.5">
                    {subfolders(f.files).direct.map((x) => fileRow(x, true))}
                    {subfolders(f.files).groups.map((g) => {
                      const key = `${f.key}/${g.key}`;
                      const subOpen = !folded.includes(key);
                      return (
                        <li key={key}>
                          <button
                            type="button"
                            onClick={() => fold(key)}
                            aria-expanded={subOpen}
                            className={cn(row, "py-[4px]", idleCls)}
                          >
                            <ChevronRight className={cn("size-3 flex-shrink-0 text-muted-foreground transition-transform", subOpen && "rotate-90")} />
                            <span className="flex-1 truncate">{g.label}</span>
                            <span className="text-[11px] tabular-nums text-muted-foreground">{g.files.length}</span>
                          </button>
                          {subOpen && (
                            <ul className="ml-[14px] mt-0.5 flex flex-col gap-0.5 border-l border-hairline pl-1.5">
                              {g.files.map((x) => fileRow(x, true))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>
    </aside>
  );
}
