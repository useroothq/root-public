import React, { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "@/lib/useApi";
import {
  Brain,
  Check,
  ChevronDown,
  Download,
  FileText,
  Link2,
  Loader2,
  Plus,
  Share2,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

type DocAccess = "Full access" | "View only";

type ReportDoc = {
  id: string;
  title: string;
  category: "Forecast" | "Win / Loss" | "Executive Brief" | "CS & Retention";
  updatedAt: string;
  sourceWorkflow: string;
  evidenceCount: number;
  summary: string;
  sections: { heading: string; body: string }[];
  sharedWith: { name: string; subtitle?: string; avatar?: string; role: DocAccess }[];
};

export default function ReportsDocsPage() {
  const { ws, call } = useApi();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { id: routeDocId } = useParams<{ id?: string }>();
  const [docs, setDocs] = useState<ReportDoc[]>([]);
  // Voice-aligned split pattern: nothing open initially unless deep-linked; clicking opens right pane beside left list!
  const [selectedId, setSelectedId] = useState<string | null>(() => routeDocId ?? null);
  const [inviteInput, setInviteInput] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [addingToBrain, setAddingToBrain] = useState(false);

  const brainsQuery = useQuery({
    queryKey: ["workspace-brains", ws],
    enabled: !!ws,
    staleTime: 60_000,
    queryFn: () =>
      call<{ brains?: { id: string; slug: string; name: string; kind: string; is_default?: boolean }[] }>("/api/brains").catch(() => ({ brains: [] })),
  });
  const workspaceBrains = brainsQuery.data?.brains ?? [];

  type RawDoc = {
    id: string;
    title?: string;
    kind?: string;
    updated_at?: string;
    headline?: string;
    summary?: string;
    body_md?: string;
    body_markdown?: string;
    sections?: Array<{ label?: string; heading?: string; body?: string }>;
  };

  const liveDocsQuery = useQuery({
    queryKey: ["workspace-docs", ws],
    enabled: !!ws,
    staleTime: 30_000,
    queryFn: () => call<{ docs?: RawDoc[] }>("/api/docs").catch(() => null),
  });

  const detailDocQuery = useQuery({
    queryKey: ["workspace-doc-detail", ws, selectedId],
    enabled: !!ws && !!selectedId && !selectedId.startsWith("doc-"),
    staleTime: 30_000,
    queryFn: () => call<{ doc?: RawDoc; document?: RawDoc }>(`/api/docs/${encodeURIComponent(selectedId!)}`).catch(() => null),
  });

  const mapRawDoc = (d: RawDoc): ReportDoc => {
    const rawBody = d.body_md || d.body_markdown || "";
    const parsedSections: { heading: string; body: string }[] = Array.isArray(d.sections) && d.sections.length > 0
      ? d.sections
          .map((s) => ({ heading: String(s?.label || s?.heading || "Section").trim(), body: String(s?.body || "").trim() }))
          .filter((s) => s.body)
      : rawBody
        ? [{ heading: "Overview", body: rawBody }]
        : [];
    const quoteLines = parsedSections
      .filter((s) => /evidence|quote/i.test(s.heading))
      .flatMap((s) => s.body.split("\n").filter((l) => /^\s*[-•*]\s+/.test(l) || l.includes('"')));
    return {
      id: d.id,
      title: d.title || "Untitled Document",
      category: d.kind === "forecast" ? "Forecast" : d.kind === "win_loss" ? "Win / Loss" : "Executive Brief",
      updatedAt: d.updated_at ? new Date(d.updated_at).toLocaleDateString("en-GB", { day: "2-digit", month: "short" }) : "Recent",
      sourceWorkflow: "Root Workspace",
      evidenceCount: quoteLines.length,
      summary: d.headline || d.summary || rawBody.slice(0, 220),
      sections: parsedSections,
      sharedWith: [{ name: "Root Workspace", subtitle: "Workspace members", role: "View only" }],
    };
  };

  useEffect(() => {
    if (routeDocId) setSelectedId(routeDocId);
  }, [routeDocId]);

  useEffect(() => {
    if (!routeDocId) setSelectedId(null);
    if (!ws) return;
    const live = liveDocsQuery.data?.docs;
    if (Array.isArray(live)) {
      setDocs(live.map(mapRawDoc));
    } else if (liveDocsQuery.isFetched) {
      setDocs([]);
    }
  }, [ws, liveDocsQuery.data, liveDocsQuery.isFetched]);

  const rawDetail = detailDocQuery.data?.doc ?? detailDocQuery.data?.document ?? null;
  const baseSelected = docs.find((d) => d.id === selectedId) ?? null;
  const selected = rawDetail && rawDetail.id === selectedId
    ? { ...mapRawDoc(rawDetail), sharedWith: baseSelected?.sharedWith ?? [{ name: "Root Workspace", subtitle: "Workspace members", role: "View only" }] }
    : baseSelected;

  const handleAddToBrain = async (doc: ReportDoc, brainSlug?: string) => {
    if (!ws || addingToBrain) return;
    setAddingToBrain(true);
    try {
      const evidenceLines = doc.sections
        .filter((s) => /evidence|quote/i.test(s.heading))
        .flatMap((s) => s.body.split("\n").map((l) => l.replace(/^\s*[-•*]\s*/, "").trim()).filter(Boolean))
        .slice(0, 15)
        .map((q) => ({ quote: q, sourceLabel: "Document" }));
      const fullSummary = [doc.summary, ...doc.sections.map((s) => `${s.heading}: ${s.body}`)].filter(Boolean).join("\n\n").slice(0, 3000);
      const res = await call<{ ok?: boolean; path?: string; skipped?: string }>(
        `/api/voice/themes/${encodeURIComponent(doc.id)}/propose-brain`,
        {
          method: "POST",
          body: JSON.stringify({
            title: doc.title.replace(/\s+[—-]\s+Report$/i, ""),
            summary: fullSummary,
            category: "internal_insight",
            ...(brainSlug ? { brain: brainSlug } : {}),
            evidence: evidenceLines,
          }),
        },
      );
      if (res?.skipped === "no_change") {
        notify("Already up to date in Brain");
      } else {
        notify(`Proposed update to ${res?.path || "Brain"} — review in Changelog`);
        void queryClient.invalidateQueries({ queryKey: ["brain"] });
        void queryClient.invalidateQueries({ queryKey: ["changelog"] });
      }
    } catch {
      notify("Could not propose Brain update");
    } finally {
      setAddingToBrain(false);
    }
  };

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((p) => (p === msg ? null : p)), 2200);
  };

  const handleNewDoc = async () => {
    if (!ws) return;
    try {
      const created = await call<{ doc?: RawDoc; document?: RawDoc }>("/api/docs", {
        method: "POST",
        body: JSON.stringify({
          title: "Untitled Document",
          kind: "brief",
          body_md: "## Key Findings\n\nAdd customer quotes, context, and next steps.",
        }),
      });
      const raw = created?.doc ?? created?.document;
      if (raw?.id) {
        const mapped = mapRawDoc(raw);
        setDocs((prev) => [mapped, ...prev]);
        setSelectedId(mapped.id);
        void queryClient.invalidateQueries({ queryKey: ["workspace-docs", ws] });
        return;
      }
    } catch {
      notify("Could not create document");
      return;
    }
    notify("Document created");
  };

  const handleAddAccess = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || !inviteInput.trim()) return;
    setDocs((prev) =>
      prev.map((d) =>
        d.id === selected.id
          ? { ...d, sharedWith: [...d.sharedWith, { name: inviteInput.trim(), role: "View only" }] }
          : d,
      ),
    );
    setInviteInput("");
    notify("Shared document");
  };

  const handleDownloadMd = (doc: ReportDoc) => {
    const md = [
      `# ${doc.title}`,
      ``,
      `> ${doc.summary}`,
      ``,
      ...doc.sections.flatMap((s) => [`## ${s.heading}`, s.body, ``]),
    ].join("\n");
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${doc.id}.md`;
    a.click();
    URL.revokeObjectURL(url);
    notify(`Downloaded ${doc.id}.md`);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div
        className={cn(
          "mx-auto flex min-h-0 w-full flex-1 flex-col px-4 pt-3 transition-[max-width] duration-200 sm:px-6",
          selected ? "max-w-[1160px]" : "max-w-[800px]",
        )}
      >
        {!selected && (
          <div className="mb-2.5 flex shrink-0 items-center justify-between">
            <span className="text-[12px] text-muted-foreground">
              {docs.length} living briefs &amp; leadership reports
            </span>
            <button
              type="button"
              onClick={handleNewDoc}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-[#1A1A1A] px-2.5 text-[12px] font-medium text-white hover:opacity-90 dark:bg-white dark:text-black"
            >
              <Plus className="size-3" />
              <span>New doc</span>
            </button>
          </div>
        )}

        <div
          className={cn(
            "grid min-h-0 flex-1 gap-3.5 overflow-hidden pb-5",
            selected ? "grid-cols-1 lg:grid-cols-[minmax(320px,38%)_1fr]" : "grid-cols-1",
          )}
        >
          {/* Left Column: Compact minimalist report cards aligned with Voice */}
          <div className="min-h-0 overflow-y-auto pr-0.5">
            <div className="space-y-2">
              {docs.map((doc) => {
                const isSelected = selected?.id === doc.id;
                return (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => setSelectedId(isSelected ? null : doc.id)}
                    className={cn(
                      "block w-full rounded-xl border bg-card px-3.5 py-2.5 text-left transition-all",
                      isSelected
                        ? "border-[#066B39] ring-1 ring-[#066B39]/25 dark:border-[#3DD68C] dark:ring-[#3DD68C]/25"
                        : "border-hairline hover:border-foreground/20",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <FileText className="size-3 shrink-0 text-[#066B39] dark:text-[#3DD68C]" />
                        <h3 className="truncate text-[13px] font-semibold leading-snug tracking-[-0.015em] text-foreground">
                          {doc.title}
                        </h3>
                      </div>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{doc.updatedAt}</span>
                    </div>
                    <p className="mt-1 line-clamp-1 text-[12px] leading-snug text-muted-foreground">
                      {doc.summary}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground/85">{doc.category}</span>
                      {doc.evidenceCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-muted-foreground">
                          <Sparkles className="size-3 text-[#066B39] dark:text-[#3DD68C]" />
                          <strong className="font-semibold text-foreground">{doc.evidenceCount}</strong> quotes
                        </span>
                      )}
                      <span className="ml-auto inline-flex items-center gap-1 text-muted-foreground">
                        <Users className="size-3" />
                        <span>{doc.sharedWith.length}</span>
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right Column: Editorial Document Reader + Share Popover */}
          {selected && (
            <div className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-hairline bg-card">
              <div className="flex shrink-0 items-center justify-between border-b border-hairline px-4 py-2">
                <div className="flex items-center gap-1.5">
                  {workspaceBrains.length > 1 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          disabled={addingToBrain}
                          className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[#1A1A1A] px-2.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 dark:bg-white dark:text-black"
                        >
                          {addingToBrain ? <Loader2 className="size-3 animate-spin" /> : <Brain className="size-3" />}
                          <span>Add to Brain</span>
                          <ChevronDown className="size-3 opacity-70" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="w-44 rounded-xl p-1">
                        {workspaceBrains.map((b) => (
                          <DropdownMenuItem
                            key={b.id}
                            onSelect={() => void handleAddToBrain(selected, b.slug)}
                            className="rounded-lg px-2 py-1.5 text-[12.5px]"
                          >
                            Add to {b.name}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <button
                      type="button"
                      disabled={addingToBrain}
                      onClick={() => void handleAddToBrain(selected)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-md bg-[#1A1A1A] px-2.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50 dark:bg-white dark:text-black"
                    >
                      {addingToBrain ? <Loader2 className="size-3 animate-spin" /> : <Brain className="size-3" />}
                      <span>Add to Brain</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleDownloadMd(selected)}
                    className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-background px-2 text-[12px] font-medium text-foreground hover:bg-hover"
                  >
                    <Download className="size-3" />
                    <span>.md</span>
                  </button>

                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-hairline bg-background px-2.5 text-[12px] font-medium text-foreground hover:bg-hover"
                      >
                        <Share2 className="size-3" />
                        <span>Share</span>
                      </button>
                    </PopoverTrigger>
                    <PopoverContent align="start" sideOffset={8} className="w-[340px] rounded-2xl p-3.5 shadow-xl">
                      <form onSubmit={handleAddAccess} className="flex items-center gap-2 rounded-lg border border-hairline bg-background px-2.5 py-1.5">
                        <input
                          type="text"
                          value={inviteInput}
                          onChange={(e) => setInviteInput(e.target.value)}
                          placeholder="Add names, groups, emails…"
                          className="min-w-0 flex-1 bg-transparent text-[12px] text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
                        />
                        <button type="submit" className="rounded px-1.5 py-0.5 text-[12px] font-semibold text-foreground hover:bg-hover">
                          Share
                        </button>
                      </form>
                      <div className="mt-3 space-y-2.5">
                        {selected.sharedWith.map((m, idx) => (
                          <div key={m.name + idx} className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              {m.avatar ? (
                                <img src={m.avatar} alt={m.name} className="size-6 rounded-full object-cover" />
                              ) : (
                                <span className="flex size-6 items-center justify-center rounded-md bg-indigo-500/15 text-[10.5px] font-semibold text-indigo-700">
                                  {m.name[0]}
                                </span>
                              )}
                              <div className="min-w-0">
                                <div className="truncate text-[12px] font-medium text-foreground">{m.name}</div>
                                {m.subtitle && <div className="text-[10.5px] text-muted-foreground">{m.subtitle}</div>}
                              </div>
                            </div>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button
                                  type="button"
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11.5px] font-medium text-foreground/85 hover:bg-hover"
                                >
                                  <span>{m.role}</span>
                                  <ChevronDown className="size-3 text-muted-foreground" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-32 rounded-xl">
                                {(["Full access", "View only"] as const).map((r) => (
                                  <DropdownMenuItem
                                    key={r}
                                    onSelect={() =>
                                      setDocs((prev) =>
                                        prev.map((d) =>
                                          d.id === selected.id
                                            ? {
                                                ...d,
                                                sharedWith: d.sharedWith.map((s, i) =>
                                                  i === idx ? { ...s, role: r } : s,
                                                ),
                                              }
                                            : d,
                                        ),
                                      )
                                    }
                                  >
                                    {r}
                                  </DropdownMenuItem>
                                ))}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          </div>
                        ))}
                      </div>
                      <div className="mt-3 flex justify-end border-t border-hairline pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(window.location.href);
                            notify("Document link copied");
                          }}
                          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-foreground hover:opacity-80"
                        >
                          <Link2 className="size-3" />
                          Copy link
                        </button>
                      </div>
                    </PopoverContent>
                  </Popover>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setSelectedId(null);
                    if (routeDocId) navigate("/documents", { replace: true });
                  }}
                  aria-label="Close document"
                  className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
                <div className="flex items-center gap-2 text-[11.5px] text-muted-foreground">
                  <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground/80">{selected.category}</span>
                  <span>·</span>
                  <span>{selected.updatedAt}</span>
                  {selected.evidenceCount > 0 && (
                    <>
                      <span>·</span>
                      <span>{selected.evidenceCount} verified quotes</span>
                    </>
                  )}
                </div>
                <h1 className="mt-2.5 text-[19px] font-semibold tracking-[-0.02em] text-foreground">
                  {selected.title}
                </h1>
                {selected.summary && (
                  <p className="mt-2 text-[13.5px] leading-relaxed text-muted-foreground">{selected.summary}</p>
                )}
                <div className="mt-5 space-y-5">
                  {selected.sections.map((sec, idx) => (
                    <section key={idx}>
                      <h2 className="text-[14px] font-semibold text-foreground">{sec.heading}</h2>
                      <div className="mt-1.5 space-y-1.5 text-[13px] leading-relaxed text-foreground/85">
                        {sec.body.split("\n").map((line, li) => {
                          const trimmed = line.trim();
                          if (!trimmed) return null;
                          if (/^[-•*]\s+/.test(trimmed)) {
                            return (
                              <div key={li} className="flex items-start gap-2 pl-1">
                                <span className="mt-2 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
                                <span>{trimmed.replace(/^[-•*]\s+/, "")}</span>
                              </div>
                            );
                          }
                          return <p key={li}>{trimmed}</p>;
                        })}
                      </div>
                    </section>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-xl border border-hairline bg-foreground px-3.5 py-2 text-[12px] font-medium text-background shadow-lg">
          <Check className="size-3.5 text-emerald-400" />
          <span>{toast}</span>
        </div>
      )}
    </div>
  );
}
