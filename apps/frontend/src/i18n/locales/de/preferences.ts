import type { Strings } from "../strings.ts";
import type { preferences as En } from "../en/preferences.ts";

export const preferences: Strings<typeof En> = {
  appearance: "Darstellung",
  followingSystem: "Folgt deinem System, gerade {{theme}}",
  themeLower: { light: "hell", dark: "dunkel" },
  theme: "Design",
  light: "Hell",
  system: "System",
  dark: "Dunkel",
  language: "Sprache",
  languageSaved: "Sprache gespeichert",
  languageNotAvailable: "Die Sprache lässt sich auf diesem Server noch nicht speichern.",
};
