// The GTM Brain's document editor (GET-1416), Swan's VOICE.md page as the reference: the file opens as a
// clean, editable document (rich text, no Write / Preview toggle) with a formatting toolbar. The text is
// markdown underneath (lib/markdownDoc.ts converts both ways, byte for byte for what the brain writes);
// the front matter is never shown here. Typing calls onChange with the new markdown, debounced: the
// page saves it as a version (or a suggestion) and shows Saving… / Saved.
import { useEffect, useRef } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import { Bold, Code, Heading1, Heading2, Heading3, Italic, Link2, List, ListOrdered, Minus, Quote, Table2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { docToMarkdown, markdownToDoc } from "@/lib/markdownDoc";

// After a real edit, wait 6 seconds of inactivity before saving so we never spam versions or proposals.
const DEBOUNCE_MS = 6000;

export function MarkdownEditor({ markdown, editable, onChange, onOpenLink, className }: {
  markdown: string; editable: boolean; onChange: (markdown: string) => void;
  /** A click on a link (GET-1525): true when it was opened (another brain file, a web page). */
  onOpenLink?: (href: string) => boolean; className?: string;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(onChange); latest.current = onChange;
  const openLink = useRef(onOpenLink); openLink.current = onOpenLink;
  // Canonical TipTap-serialized markdown of the loaded/last-saved document.
  // Prevents false-dirty autosaves when opening or clicking inside a page causes harmless markdown re-formatting.
  const baselineRef = useRef<string | null>(null);
  const dirtyRef = useRef(false);
  const pendingMarkdownRef = useRef<string | null>(null);

  const flushPending = () => {
    if (!dirtyRef.current || pendingMarkdownRef.current === null) return;
    const next = pendingMarkdownRef.current;
    pendingMarkdownRef.current = null;
    dirtyRef.current = false;
    if (next === baselineRef.current) return;
    baselineRef.current = next;
    latest.current(next);
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3, 4] } }),
      Link.configure({ openOnClick: false, autolink: false, HTMLAttributes: { rel: "noreferrer", target: null } }),
      Table.configure({ resizable: false }), TableRow, TableHeader, TableCell,
    ],
    content: markdownToDoc(markdown),
    editable,
    editorProps: {
      attributes: { class: "brain-doc outline-none", "aria-label": "File text" },
      // A link opens what it points at, also while editing: a plain click, not a drag selecting text.
      handleClick: (view, _pos, event) => {
        const a = (event.target as HTMLElement | null)?.closest?.("a");
        const href = a?.getAttribute("href");
        if (!href || !openLink.current || !view.state.selection.empty) return false;
        if (!openLink.current(href)) return false;
        event.preventDefault();
        return true;
      },
    },
    onCreate: ({ editor: e }) => {
      baselineRef.current = docToMarkdown(e.getJSON() as never);
      dirtyRef.current = false;
      pendingMarkdownRef.current = null;
    },
    onUpdate: ({ editor: e, transaction }) => {
      if (!transaction.docChanged) return;
      const next = docToMarkdown(e.getJSON() as never);
      if (baselineRef.current !== null && next === baselineRef.current) {
        if (timer.current) { clearTimeout(timer.current); timer.current = null; }
        dirtyRef.current = false;
        pendingMarkdownRef.current = null;
        return;
      }
      dirtyRef.current = true;
      pendingMarkdownRef.current = next;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        flushPending();
      }, DEBOUNCE_MS);
    },
  });
  // Flush a genuine pending edit when leaving the file (never flushes untouched files).
  useEffect(() => () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    flushPending();
  }, [editor]);
  useEffect(() => { editor?.setEditable(editable); }, [editor, editable]);

  return (
    <div className={cn("flex min-h-0 flex-col", className)}>
      {editable && editor && <Toolbar editor={editor} />}
      <div className={cn(
        "prose prose-neutral max-w-none dark:prose-invert",
        "prose-headings:font-semibold prose-headings:tracking-[-0.015em] prose-h1:mb-4 prose-h1:text-[28px] prose-h1:leading-tight prose-h2:mt-7 prose-h2:mb-2.5 prose-h2:text-[18px] prose-h3:mt-5 prose-h3:text-[15px]",
        "prose-p:my-2.5 prose-p:text-[14.5px] prose-p:leading-[1.7] prose-li:my-0.5 prose-li:text-[14.5px] prose-li:leading-[1.65] prose-ul:my-2.5 prose-ol:my-2.5",
        "prose-a:text-foreground prose-a:underline prose-a:decoration-foreground/30 prose-a:underline-offset-2",
        "prose-code:rounded prose-code:bg-muted prose-code:px-1.5 prose-code:py-0.5 prose-code:text-[12.5px] prose-code:before:content-none prose-code:after:content-none",
        "prose-blockquote:border-l-2 prose-blockquote:border-border prose-blockquote:font-normal prose-blockquote:not-italic prose-blockquote:text-muted-foreground",
        "prose-table:text-[13.5px] prose-th:border prose-th:border-border prose-th:bg-muted/30 prose-th:px-2.5 prose-th:py-1.5 prose-td:border prose-td:border-border prose-td:px-2.5 prose-td:py-1.5",
        "[&_.ProseMirror]:min-h-[50vh] [&_.ProseMirror_p]:text-foreground [&_.ProseMirror_a]:cursor-pointer",
      )}>
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}

function Toolbar({ editor }: { editor: Editor }) {
  const b = "inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground data-[on=true]:bg-hover data-[on=true]:text-foreground";
  const sep = <span className="mx-1 h-4 w-px bg-border" aria-hidden />;
  const c = () => editor.chain().focus();
  const link = () => {
    const was = editor.getAttributes("link").href as string | undefined;
    const href = window.prompt("Link to (a brain file like competitors/attio.md, or a URL)", was ?? "");
    if (href === null) return;
    if (!href.trim()) c().extendMarkRange("link").unsetLink().run();
    else c().extendMarkRange("link").setLink({ href: href.trim() }).run();
  };
  const items: [string, React.ReactNode, () => void, boolean][] = [
    ["Heading 1", <Heading1 key="h1" className="size-4" />, () => c().toggleHeading({ level: 1 }).run(), editor.isActive("heading", { level: 1 })],
    ["Heading 2", <Heading2 key="h2" className="size-4" />, () => c().toggleHeading({ level: 2 }).run(), editor.isActive("heading", { level: 2 })],
    ["Heading 3", <Heading3 key="h3" className="size-4" />, () => c().toggleHeading({ level: 3 }).run(), editor.isActive("heading", { level: 3 })],
    ["|", null, () => {}, false],
    ["Bold", <Bold key="b" className="size-4" />, () => c().toggleBold().run(), editor.isActive("bold")],
    ["Italic", <Italic key="i" className="size-4" />, () => c().toggleItalic().run(), editor.isActive("italic")],
    ["Code", <Code key="c" className="size-4" />, () => c().toggleCode().run(), editor.isActive("code")],
    ["Link", <Link2 key="l" className="size-4" />, link, editor.isActive("link")],
    ["|", null, () => {}, false],
    ["Bullet list", <List key="ul" className="size-4" />, () => c().toggleBulletList().run(), editor.isActive("bulletList")],
    ["Numbered list", <ListOrdered key="ol" className="size-4" />, () => c().toggleOrderedList().run(), editor.isActive("orderedList")],
    ["Quote", <Quote key="q" className="size-4" />, () => c().toggleBlockquote().run(), editor.isActive("blockquote")],
    ["Table", <Table2 key="t" className="size-4" />, () => c().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run(), editor.isActive("table")],
    ["Divider", <Minus key="hr" className="size-4" />, () => c().setHorizontalRule().run(), false],
  ];
  return (
    <div role="toolbar" aria-label="Formatting" className="sticky top-2 z-10 mb-6 inline-flex w-fit max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-hairline/90 bg-card/90 px-1.5 py-1 shadow-[0_1px_2px_rgba(0,0,0,0.03)] backdrop-blur">
      {items.map(([label, icon, run, on], k) => label === "|" ? <span key={`s${k}`}>{sep}</span> : (
        <button key={label} type="button" title={label} aria-label={label} aria-pressed={on} data-on={on} onMouseDown={(e) => e.preventDefault()} onClick={run} className={b}>{icon}</button>
      ))}
    </div>
  );
}
