import { cn } from "@/lib/utils";
import { tagChipClass, tagLabel } from "./pulseTagList";

/** The tags on one point, as small chips in each kind's colour (GET-1312). */
export function TagChips({ tags, className }: { tags?: string[] | null; className?: string }) {
  if (!tags?.length) return null;
  return (
    <span className={cn("inline-flex flex-wrap gap-1 align-middle", className)}>
      {tags.map((t) => (
        <span key={t} className={cn("rounded-md border px-1.5 py-px text-[10.5px] font-medium leading-4", tagChipClass(t))}>{tagLabel(t)}</span>
      ))}
    </span>
  );
}
