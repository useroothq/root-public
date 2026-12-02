// The English catalog: the source every other language is checked against. One file per area of
// the app, so a screen's words sit together. English copy is the product's voice; change it here.
import { common } from "./common.ts";
import { preferences } from "./preferences.ts";
import { shell } from "./shell.ts";
import { settings } from "./settings.ts";
import { dataModel } from "./dataModel.ts";
import { records } from "./records.ts";
import { recordPage } from "./recordPage.ts";
import { workflows } from "./workflows.ts";
import { logs } from "./logs.ts";

export const en = {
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

export type Catalog = typeof en;
