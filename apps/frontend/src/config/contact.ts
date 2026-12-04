// Where "Contact us" goes, everywhere in the app (GET-761). Cloud's own booking link comes from
// the hosted layer (hosted/config/contact.ts, via lib/hosted.ts); a self-hosted build uses
// VITE_CONTACT_URL, else the project's site.
//
// A function, read at render. The registry is loaded eagerly and pulls in components that end up
// here, so reading `hosted` while this module loads hits it before it exists and the whole app
// comes up as a blank page (GET-1087).
import { hosted } from "@/lib/hosted";

export const contactUrl = (): string => hosted.contactUrl || import.meta.env.VITE_CONTACT_URL || "https://useroothq.com";
