// One small icon per kind of value, for column headers and Settings > Data model (GET-1113).
import {
  Box, Briefcase, Building2, Calendar, CheckSquare, CircleDot, DollarSign, FileText, Flag, Folder, Handshake, Hash,
  ArrowLeftRight, CornerDownRight, Layers, Link2, ListChecks, Sigma, Mail, Map as MapIcon, Package, Phone, Star, Tag, Target, Type, User,
  type LucideIcon,
} from "lucide-react";
import type { FieldType } from "@/lib/fieldsModel";
import { getAppLanguage } from "@/i18n/languages";

export const TYPE_ICON: Record<FieldType, LucideIcon> = {
  text: Type, number: Hash, currency: DollarSign, date: Calendar, boolean: CheckSquare,
  select: CircleDot, multi_select: ListChecks, url: Link2, email: Mail, phone: Phone, lookup: CornerDownRight, rollup: Sigma,
};
/** A relationship, as a kind of field (Twenty's Relation). */
export const RELATION_ICON: LucideIcon = ArrowLeftRight;

// Standard columns whose meaning beats their type.
export const KEY_ICON: Record<string, LucideIcon> = {
  company: Building2, account: Building2, name: Type, email: Mail, owner: User, person: User,
};

/** A header: the icon, then the label, in the quiet header tone. */
export function HeaderLabel({ icon: Icon, children }: { icon?: LucideIcon; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {Icon && <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />}
      {children}
    </span>
  );
}

/** An object's icon, by the name stored with it (GET-1115). */
export const OBJECT_ICON: Record<string, LucideIcon> = {
  building: Building2, user: User, handshake: Handshake, box: Box, package: Package, map: MapIcon, flag: Flag,
  star: Star, folder: Folder, tag: Tag, briefcase: Briefcase, calendar: Calendar, file: FileText, layers: Layers, target: Target,
};
export const objectIcon = (icon?: string): LucideIcon => OBJECT_ICON[icon ?? "box"] ?? Box;

/** An object's name inside a sentence ("All rockets", GET-1216): lowercased in English, kept as
 *  written in German, where nouns are capitalised. The name itself is the workspace's, never translated. */
export const inSentence = (name: string): string => (getAppLanguage() === "de" ? name : name.toLowerCase());
