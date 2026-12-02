// The German catalog. Same keys as English (a missing one fails the typecheck and
// tests/i18n.test.ts). Short product German, neutral imperative/infinitive labels.
import type { Strings } from "../strings.ts";
import type { Catalog } from "../en/index.ts";
import { common } from "./common.ts";
import { preferences } from "./preferences.ts";
import { shell } from "./shell.ts";
import { settings } from "./settings.ts";
import { dataModel } from "./dataModel.ts";
import { records } from "./records.ts";
import { recordPage } from "./recordPage.ts";
import { workflows } from "./workflows.ts";
import { logs } from "./logs.ts";

export const de: Strings<Catalog> = {
  common,
  preferences,
  shell,
  settings,
  dataModel,
  records,
  recordPage,
  workflows,
  logs,
};
