// Typed keys (GET-1216): t("settings.nope") is a type error. Built from the English catalog.
// (i18next's own key typing needs `strict`, which this app's tsconfig has off, so we type it here.)
import type { Catalog } from "./locales/en/index.ts";

type Leaves<T, P extends string = ""> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>;
}[keyof T & string];

/** A plural pair `x_one` / `x_other` is asked for as `x`, with `{ count }`. */
type StripPlural<S> = S extends `${infer B}_${"zero" | "one" | "two" | "few" | "many" | "other"}` ? B : S;

export type TKey = StripPlural<Leaves<Catalog>>;
export type TOptions = { count?: number; defaultValue?: string; [name: string]: unknown };
export type TFn = (key: TKey, options?: TOptions) => string;
