// The record side panel (GET-1156), as in Twenty: opens on the right when a row is clicked. Drag its
// left edge to resize, expand to fill the page, close with the cross or Escape. Width is remembered.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Maximize2, Minimize2, X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

const WIDTH_KEY = "root.inbox.panel.width";
const MIN_W = 360;
const readWidth = () => { try { return Number(localStorage.getItem(WIDTH_KEY)) || 520; } catch { return 520; } };

export function SidePanel({ icon: Icon, title, onClose, children, footer }: {
  icon: LucideIcon; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode;
}) {
  const [width, setWidth] = useState(readWidth);
  const [full, setFull] = useState(false);
  const box = useRef<HTMLElement>(null);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);

  // Drag the left edge: the panel grows leftward, within the page.
  const drag = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX, startW = width;
    const max = (box.current?.parentElement?.clientWidth ?? window.innerWidth) - 240;
    const move = (ev: PointerEvent) => setWidth(Math.max(MIN_W, Math.min(max, startW + (startX - ev.clientX))));
    const up = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      setWidth(w => { try { localStorage.setItem(WIDTH_KEY, String(w)); } catch { /* private window */ } return w; });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <aside ref={box} aria-label={title}
      className={cn("relative flex flex-shrink-0 flex-col border-l border-border bg-background", full && "absolute inset-0 z-20 border-l-0")}
      style={full ? undefined : { width }}>
      {!full && (
        <div onPointerDown={drag} role="separator" aria-orientation="vertical" aria-label="Resize panel"
          className="absolute inset-y-0 -left-1.5 z-10 w-3 cursor-col-resize" />
      )}
      <header className="flex h-[52px] flex-shrink-0 items-center gap-2 border-b border-hairline px-4">
        <span className="inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md bg-muted"><Icon className="h-3.5 w-3.5 text-muted-foreground" strokeWidth={1.75} /></span>
        <h2 className="min-w-0 flex-1 truncate text-[14px] font-medium text-foreground">{title}</h2>
        <button type="button" aria-label={full ? "Restore" : "Expand"} onClick={() => setFull(v => !v)}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground">
          {full ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
        <button type="button" aria-label="Close" onClick={onClose}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground">
          <X className="h-4 w-4" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
      {footer && <footer className="flex flex-shrink-0 items-center justify-end gap-1.5 border-t border-hairline px-4 py-2.5">{footer}</footer>}
    </aside>
  );
}

/** A titled block inside the panel ("Fields", "Said", "Email"). */
export function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-hairline px-4 py-4 last:border-b-0">
      <h3 className="mb-3 text-[13px] font-medium text-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** One field row: an icon and a light label on the left, the value on the right. */
export function Field({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[34px] items-center gap-3 text-[13px]">
      <span className="flex w-[120px] flex-shrink-0 items-center gap-2 text-muted-foreground/80">
        <Icon className="h-3.5 w-3.5 shrink-0 opacity-70" strokeWidth={1.75} aria-hidden />{label}
      </span>
      <span className="min-w-0 flex-1 truncate text-foreground">{children}</span>
    </div>
  );
}

/** A relation chip: a record this item is about, linked. */
export function RelationChip({ children }: { children: ReactNode }) {
  return <span className="inline-flex h-6 max-w-full items-center gap-1.5 truncate rounded-md bg-muted px-1.5 text-[12.5px] text-foreground">{children}</span>;
}
