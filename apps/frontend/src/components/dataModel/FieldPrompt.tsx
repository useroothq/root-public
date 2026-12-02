// An AI field's prompt, tried and then run (GET-1165), like Day AI's "properties are prompts".
// Test runs the prompt as written, saved or not, on three records with recent calls: what it would
// write, the words from the call, which call. Nothing is saved. Fill all records saves the prompt,
// then fills every record with calls whose value is still empty; a person's value stays theirs.
import { useState } from "react";
import { FlaskConical, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useFieldFill, type FillResult } from "@/hooks/useFields";
import { displayValue, type FieldDef } from "@/lib/fieldsModel";
import { cn } from "@/lib/utils";
import { appLocale } from "@/i18n/languages";
import { useT } from "@/i18n";

const day = (d?: string | null) => (d ? new Date(d).toLocaleDateString(appLocale("en-US"), { month: "short", day: "numeric" }) : "");

export function FieldPrompt({ object, field, prompt, onSaveFirst }: {
  object: string; field: FieldDef; prompt: string;
  /** Saves the dialog as it stands, so the fill reads the prompt shown. */
  onSaveFirst: () => Promise<void>;
}) {
  const t = useT();
  const fill = useFieldFill(object, field.key);
  const [results, setResults] = useState<FillResult[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [starting, setStarting] = useState(false);
  const running = fill.job?.status === "running";

  const test = async () => {
    setTesting(true);
    try { setResults(await fill.test(prompt)); } catch (e) { toast.error(e instanceof Error ? e.message : t("dataModel.fill.couldNotTest")); } finally { setTesting(false); }
  };
  const runAll = async () => {
    setStarting(true);
    try { await onSaveFirst(); await fill.run(); } catch (e) { toast.error(e instanceof Error ? e.message : t("dataModel.fill.couldNotStart")); } finally { setStarting(false); }
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-hairline bg-hover/30 p-2.5">
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={testing || !prompt.trim()} onClick={test}>
          {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FlaskConical className="h-3.5 w-3.5" />} {t("dataModel.fill.test")}
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={starting || running || !prompt.trim()} onClick={runAll}>
          {starting || running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5 text-violet-500" />} {t("dataModel.fill.fillAll")}
        </Button>
        <span className="flex-1" />
        {fill.job && (
          <span className="text-[11.5px] tabular-nums text-muted-foreground">
            {running ? t("dataModel.fill.progress", { done: fill.job.done, total: fill.job.total || "…" }) : fill.job.status === "failed" ? t("dataModel.fill.stopped") : fill.job.status === "out_of_credits" ? t("dataModel.fill.outOfCredits") : t("dataModel.fill.filled", { count: fill.job.filled })}
          </span>
        )}
      </div>
      {running && fill.job && fill.job.total > 0 && (
        <div className="h-1 overflow-hidden rounded-full bg-border/60">
          <div className="h-full bg-violet-500 transition-all" style={{ width: `${Math.round((fill.job.done / fill.job.total) * 100)}%` }} />
        </div>
      )}
      <p className="text-[11.5px] text-muted-foreground/70">{t("dataModel.fill.credits")}</p>
      {fill.job?.status === "out_of_credits" && (
        <p className="text-[11.5px] text-amber-700 dark:text-amber-400">
          {t("dataModel.fill.stoppedOutOfCredits", { done: fill.job.done, total: fill.job.total, filled: fill.job.filled })}
        </p>
      )}
      {fill.job?.status === "done" && (
        <p className="text-[11.5px] text-muted-foreground">
          {t("dataModel.fill.doneSummary", { filled: fill.job.filled, total: fill.job.total })}{fill.job.skipped ? t("dataModel.fill.alreadyHad", { count: fill.job.skipped }) : ""}.
        </p>
      )}
      {results && results.length === 0 && <p className="text-[12px] text-muted-foreground">{t("dataModel.fill.noRecords")}</p>}
      {results && results.length > 0 && (
        <ul className="flex flex-col divide-y divide-hairline">
          {results.map((r) => {
            const shown = r.value !== null && r.value !== undefined ? displayValue(field, r.value) : "";
            return (
              <li key={r.record.id} className="flex flex-col gap-1 py-2 first:pt-1 last:pb-0">
                <div className="flex items-baseline gap-2 text-[12.5px]">
                  <span className="truncate font-medium text-foreground">{r.record.name || t("dataModel.fill.untitled")}</span>
                  <span className="flex-1" />
                  <span className={cn("shrink-0", shown ? "text-foreground" : "text-muted-foreground/70")}>{shown || t("dataModel.fill.noAnswer")}</span>
                </div>
                {r.quote && <blockquote className="border-l-2 border-violet-300 pl-2 text-[12px] italic text-foreground/75">“{r.quote}”</blockquote>}
                <p className="text-[11.5px] text-muted-foreground">
                  {r.call ? `${r.call.title || t("dataModel.fill.aCall")}${r.call.date ? ` · ${day(r.call.date)}` : ""}` : null}
                  {r.call && r.reason ? " · " : null}
                  {r.reason}
                  {r.by_person ? t("dataModel.fill.personSet") : null}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
