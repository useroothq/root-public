// /objects/:key/:id — one record of a workspace's own object (GET-1115), like Twenty's record page:
// its name and every field on the left, edited in place, its relationships with the linked records,
// and on the right its Timeline (what changed, who set it or the call the AI read it from, notes and
// calls), its Notes and its Tasks (GET-1168).
import { useMemo } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Archive, ArrowLeft, Link2, RotateCcw, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { EditableCell } from "@/components/table/EditableCell";
import { TYPE_ICON, objectIcon } from "@/components/table/fieldIcons";
import { useTopBarCrumbs } from "@/components/shell/topBar";
import { useFields, useSetFieldValue } from "@/hooks/useFields";
import { useRecordActions, useRecords } from "@/hooks/useRecords";
import { RecordActivity } from "@/components/record/RecordActivity";
import { type FieldDef } from "@/lib/fieldsModel";
import { LinkCell, hrefOf, sidesOf } from "@/pages/ObjectRecords";
import { cn } from "@/lib/utils";
import { useT } from "@/i18n";

const NAME_FIELD: Pick<FieldDef, "type" | "label"> = { type: "text", label: "Name" };

export default function RecordPage() {
  const { key = "", id = "" } = useParams();
  const navigate = useNavigate();
  const fields = useFields();
  const records = useRecords(key, { archived: true });
  const actions = useRecordActions(key);
  const setValue = useSetFieldValue();
  const t = useT();

  const objects = fields.data?.object_list ?? [];
  const object = objects.find((o) => o.key === key && !o.standard);
  const record = records.data?.find((r) => r.id === id);
  const own = useMemo(() => (object?.fields ?? []).filter((f) => !f.standard && !f.archived_at), [object]);
  const sides = useMemo(() => sidesOf(key, fields.data?.links ?? []), [key, fields.data]);
  const labelOf = (k: string) => (k === "name" ? t("recordPage.object.name") : object?.fields.find((f) => f.key === k)?.label ?? k);
  const fieldOf = (k: string): Pick<FieldDef, "type"> => (k === "name" ? NAME_FIELD : object?.fields.find((f) => f.key === k) ?? { type: "text" });
  const pluralOf = (k: string) => objects.find((o) => o.key === k)?.plural ?? k;
  const Icon = objectIcon(object?.icon);

  useTopBarCrumbs(object && record ? [{ label: object.plural, href: `/objects/${key}` }, { label: record.name || t("common.untitled") }] : null);

  const save = async (fn: () => Promise<unknown>) => {
    try { await fn(); } catch (e) { toast.error(e instanceof Error ? e.message : t("recordPage.object.couldNotSave")); throw e; }
  };

  if ((records.isSuccess && !record) || (fields.isSuccess && !object)) {
    return <div className="flex h-full items-center justify-center bg-card text-[13px] text-muted-foreground">{t("recordPage.object.notHere")}</div>;
  }
  if (!record || !object) return <div className="h-full bg-card" />;

  return (
    <div className="flex h-full min-h-0 flex-col bg-card lg:flex-row">
      {/* The record */}
      <div className="min-h-0 w-full shrink-0 overflow-y-auto border-hairline px-6 py-6 lg:w-[420px] lg:border-r">
        <button type="button" onClick={() => navigate(`/objects/${key}`)}
          className="mb-5 inline-flex items-center gap-1.5 text-[12.5px] text-muted-foreground transition-colors hover:text-foreground">
          <ArrowLeft className="h-3.5 w-3.5" /> {object.plural}
        </button>
        <div className="mb-6 flex items-center gap-3">
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border bg-card">
            <Icon className="h-[18px] w-[18px] text-foreground/80" strokeWidth={1.75} />
          </span>
          <div className="min-w-0 flex-1">
            <EditableCell field={NAME_FIELD} value={record.name}
              onSave={async (v) => {
                const name = typeof v === "string" ? v.trim() : "";
                if (!name) throw new Error(t("recordPage.object.giveName"));
                await actions.rename(record.id, name);
              }}>
              <span className={cn("truncate text-[18px] font-semibold tracking-tight text-foreground", record.archived && "text-muted-foreground line-through")}>
                {record.name || t("common.untitled")}
              </span>
            </EditableCell>
            <p className="px-2 text-[12px] text-muted-foreground">{object.label}</p>
          </div>
          <button type="button" title={record.archived ? t("recordPage.object.restore") : t("recordPage.object.archive")} aria-label={record.archived ? t("recordPage.object.restore") : t("recordPage.object.archive")}
            onClick={async () => {
              try { await actions.archive(record.id, record.archived); toast.success(record.archived ? t("recordPage.object.restored") : t("recordPage.object.archived")); }
              catch (e) { toast.error(e instanceof Error ? e.message : t("recordPage.object.couldNotSave")); }
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-hover hover:text-foreground">
            {record.archived ? <RotateCcw className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
          </button>
        </div>

        <h2 className="mb-1 px-2 text-[12px] font-medium text-muted-foreground">{t("recordPage.object.fields")}</h2>
        <div className="mb-6 flex flex-col">
          {own.length === 0 && <p className="px-2 py-2 text-[12.5px] text-muted-foreground">{t("recordPage.object.noFields")}</p>}
          {own.map((f) => {
            const T = TYPE_ICON[f.type];
            return (
              <div key={f.key} className="grid min-h-9 grid-cols-[140px_minmax(0,1fr)] items-center gap-2">
                <span className="inline-flex items-center gap-1.5 truncate px-2 text-[12.5px] text-muted-foreground" title={f.description}>
                  <T className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />{f.label}
                  {f.filled_by === "ai" && <Sparkles className="h-3 w-3 shrink-0 text-violet-500" aria-label={t("recordPage.object.filledByAi")} />}
                </span>
                <EditableCell field={f} value={record.values[f.key]}
                  onSave={(f.edit_policy ?? "editable") === "editable" ? async (v) => { await setValue(record.id, f.key, v); await actions.refresh(); } : undefined} />
              </div>
            );
          })}
        </div>

        {sides.length > 0 && (
          <>
            <h2 className="mb-1 px-2 text-[12px] font-medium text-muted-foreground">{t("recordPage.object.relationships")}</h2>
            <div className="flex flex-col">
              {sides.map((s) => (
                <div key={`${s.dir}:${s.link.key}`} className="grid min-h-9 grid-cols-[140px_minmax(0,1fr)] items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 truncate px-2 text-[12.5px] text-muted-foreground">
                    <Link2 className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />{s.label}
                  </span>
                  <div className="px-2">
                    <LinkCell side={s} record={record} otherLabel={pluralOf(s.other)}
                      onOpen={(x) => { const h = hrefOf(x); if (h) navigate(h); }}
                      onLink={(other) => save(() => s.dir === "out" ? actions.link(s.link.key, record.id, other) : actions.link(s.link.key, other, record.id))}
                      onUnlink={(other) => save(() => s.dir === "out" ? actions.unlink(s.link.key, record.id, other) : actions.unlink(s.link.key, other, record.id))} />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Timeline, Notes, Tasks (GET-1168) */}
      <RecordActivity recordId={record.id} recordName={record.name} labelOf={labelOf} fieldOf={fieldOf} />
    </div>
  );
}

