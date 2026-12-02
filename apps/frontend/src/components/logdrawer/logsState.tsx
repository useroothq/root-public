// The Logs drawer's switch (GET-1155): the sidebar's "Logs" row turns it on, the layout draws it.
// Remembered per browser, like the rail's collapsed state, and so is the tab it was left on.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Navigate } from "react-router-dom";

export type LogsTab = "events" | "routing" | "identity" | "review" | "signals" | "agent" | "views";

const KEY = "root.logs.open";
const TAB_KEY = "root.logs.tab";
const read = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };

type Logs = { open: boolean; setOpen: (v: boolean) => void; tab: LogsTab; setTab: (t: LogsTab) => void };
const LogsContext = createContext<Logs | null>(null);

export function LogsProvider({ children }: { children: ReactNode }) {
  const [open, set] = useState(() => read(KEY) === "1");
  const [tab, setTabState] = useState<LogsTab>(() => (read(TAB_KEY) as LogsTab) || "events");
  const setOpen = useCallback((v: boolean) => { set(v); write(KEY, v ? "1" : "0"); }, []);
  const setTab = useCallback((t: LogsTab) => { setTabState(t); write(TAB_KEY, t); }, []);
  return <LogsContext.Provider value={{ open, setOpen, tab, setTab }}>{children}</LogsContext.Provider>;
}

/** The drawer's state. Outside the provider (a page drawn on its own) it is always closed. */
export function useLogs(): Logs {
  return useContext(LogsContext) ?? { open: false, setOpen: () => {}, tab: "events", setTab: () => {} };
}

/** Where /events lands now that Events lives in the drawer: Accounts, with the drawer open on Signals. */
export function OpenSignals() {
  const { setOpen, setTab } = useLogs();
  useEffect(() => { setTab("signals"); setOpen(true); }, [setOpen, setTab]);
  return <Navigate to="/companies" replace />;
}

/** /routing (GET-1159): where a backfill's "confirm who people are" link lands: the drawer open on Routing. */
export function OpenRouting() {
  const { setOpen, setTab } = useLogs();
  useEffect(() => { setTab("routing"); setOpen(true); }, [setOpen, setTab]);
  return <Navigate to="/companies" replace />;
}
