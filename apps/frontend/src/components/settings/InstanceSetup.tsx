// Settings → Instance setup, a self-hosted install only (GET-837). What the operator's root.env
// has configured, read live from GET /api/instance/setup: the AI providers and which model runs
// each job, the integrations, email, the agent. Self-host has no setup pop-up; this page is where
// an operator sees what works and what to set. Everything here is changed in root.env, then
// `docker compose --env-file root.env up -d`, so the page explains and gives the lines to paste.
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Check, ExternalLink, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/AuthContext";
import { SettingsGroup, SettingsRow } from "@/components/settings/SettingsKit";
import { CodeSnippet } from "@/components/connect/shared";
import { cn } from "@/lib/utils";
import { useT, type TKey } from "@/i18n";
import { Trans } from "react-i18next";

const apiUrl = import.meta.env.VITE_API_URL ?? "";
const APPLY = "docker compose --env-file root.env up -d";

type Job = { tier: string; label: string; model: string; route: "anthropic" | "openai_compatible"; ready: boolean; fallback: string | null; fallbackReady: boolean | null };
type Integration = { id: string; name: string; kind: string; ready: boolean; needs: string[]; guide?: string };
type Setup = {
  guide: string;
  address: { domain: string | null; public: boolean; guide: string };
  ai: { providers: { anthropic: boolean; claudeVia?: "openrouter" | "anthropic" | null; openaiCompatible: boolean; endpoint: string; openRouter: boolean; local: boolean }; jobs: Job[] };
  email: { ready: boolean; needs: string[]; guide: string };
  integrations: Integration[];
  agent: { key_created: boolean; connected: boolean };
};

// Recommended setups. Relative cost only: prices move every month and we do not print numbers we
// cannot stand behind, so each card says where to compare live prices instead.
const PRESETS: { id: string; cost: string; lines: string }[] = [
  {
    id: "cloud",
    cost: "$",
    lines: "OPENROUTER_API_KEY=sk-or-…\nEXTRACTION_MODEL=deepseek/deepseek-v4.1-flash\nEXTRACTION_PROVIDER=Novita,DeepInfra,BaseTen\nEXTRACTION_FALLBACK_MODEL=z-ai/glm-5.2\nEXTRACTION_FALLBACK_PROVIDER=Z.AI,Novita,Mistral\nWRITING_MODEL=z-ai/glm-5.2\nINSIGHT_BOARD_MODEL=anthropic/claude-haiku-4.5",
  },
  {
    id: "anthropic",
    cost: "$$",
    lines: "ANTHROPIC_API_KEY=sk-ant-…\nEXTRACTION_MODEL=claude-haiku-5-5\nWRITING_MODEL=claude-sonnet-5-5\nINSIGHT_BOARD_MODEL=claude-haiku-5-5",
  },
  {
    id: "best",
    cost: "$$$",
    lines: "ANTHROPIC_API_KEY=sk-ant-…\nEXTRACTION_MODEL=claude-sonnet-5-5\nWRITING_MODEL=claude-opus-5-5\nINSIGHT_BOARD_MODEL=claude-sonnet-5-5",
  },
  {
    id: "openrouter",
    cost: "$",
    lines: "OPENROUTER_API_KEY=sk-or-…\nEXTRACTION_MODEL=anthropic/claude-haiku-4.5\nWRITING_MODEL=z-ai/glm-5.2\nINSIGHT_BOARD_MODEL=anthropic/claude-haiku-4.5",
  },
  {
    id: "compatible",
    cost: "varies",
    lines: "LLM_BASE_URL=https://api.your-provider.com/v1\nLLM_API_KEY=…\nEXTRACTION_MODEL=<model id>\nWRITING_MODEL=<model id>\nINSIGHT_BOARD_MODEL=<model id>",
  },
  {
    id: "local",
    cost: "free",
    lines: "LLM_BASE_URL=http://host.docker.internal:11434/v1\nEXTRACTION_MODEL=qwen2.5:32b\nWRITING_MODEL=qwen2.5:32b\nINSIGHT_BOARD_MODEL=qwen2.5:32b",
  },
];

function Status({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  return (
    <span className={cn(
      "inline-flex h-6 items-center gap-1 rounded-md px-2 text-[12px] font-medium",
      ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-amber-500/10 text-amber-700 dark:text-amber-400",
    )}>
      {ok && <Check className="h-3 w-3" strokeWidth={2.4} />}{children}
    </span>
  );
}

const Env = ({ names }: { names: string[] }) => (
  <span className="font-mono text-[11px] text-muted-foreground">{names.join(", ")}</span>
);

const GuideLink = ({ href, children }: { href: string; children?: React.ReactNode }) => {
  const t = useT();
  return (
  <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12px] text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
    {children ?? t("settings.instanceSetup.guide")}<ExternalLink className="h-3 w-3" />
  </a>
  );
};

// The model's maker, from its id ("z-ai/glm-5.2" → Z.ai), for the Models rows (GET-867).
const MODEL_VENDOR: [RegExp, string][] = [
  [/^(anthropic\/|claude-)/, "anthropic"], [/^deepseek\//, "deepseek"], [/^z-ai\//, "zai"],
  [/^moonshotai\//, "moonshot"], [/^openai\//, "openai"], [/^meta-llama\//, "meta"],
  [/^qwen\//, "alibaba"], [/^minimax\//, "minimax"],
];

function ModelLogo({ model }: { model: string }) {
  const vendor = MODEL_VENDOR.find(([re]) => re.test(model))?.[1];
  return vendor
    ? <img src={`/model-logos/${vendor}.png`} alt="" className="h-5 w-5 rounded" />
    : <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-muted text-[10px] font-semibold text-muted-foreground">AI</span>;
}

function providerOf(job: Job, setup: Setup) {
  if (job.route === "anthropic") return "Anthropic";
  return setup.ai.providers.openRouter ? "OpenRouter" : setup.ai.providers.endpoint;
}

export function InstanceSetup() {
  const t = useT();
  const { session, userData } = useAuth();
  const token = session?.access_token ?? "";
  const workspaceId = (userData as { workspace?: { id?: string } } | null)?.workspace?.id ?? "";
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Whether all AI runs on Codex (GET-1743): then there are no providers or models to set up here.
  const [onCodex, setOnCodex] = useState(false);

  useEffect(() => {
    if (!token || !workspaceId) return;
    fetch(`${apiUrl}/api/instance/setup?workspaceId=${encodeURIComponent(workspaceId)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => (r.ok ? setSetup(await r.json()) : setError(r.status === 403 ? t("settings.instanceSetup.adminsOnly") : t("settings.instanceSetup.loadFailed"))))
      .catch(() => setError(t("settings.instanceSetup.loadFailed")));
    fetch(`${apiUrl}/api/reading?workspaceId=${encodeURIComponent(workspaceId)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => { if (r.ok) setOnCodex((await r.json())?.ai_runs_on === "codex"); })
      .catch(() => null);
  }, [token, workspaceId]);

  if (error) return <p className="px-2 text-[13px] text-muted-foreground">{error}</p>;
  if (!setup) return <div className="flex justify-center py-10"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" /></div>;

  const { ai } = setup;
  const google = setup.integrations.filter((i) => i.id === "gmail_oauth" && !i.ready);
  return (
    <>
      <p className="mb-5 px-1 text-[13px] leading-relaxed text-muted-foreground">
        <Trans i18nKey="settings.instanceSetup.intro" values={{ apply: APPLY }} components={{ m: <span className="font-mono text-[12px]" /> }} />
      </p>

      <SettingsGroup title={t("settings.instanceSetup.publicAddress")}>
        <SettingsRow label={setup.address.domain ?? t("settings.instanceSetup.noDomain")}
          hint={setup.address.public
            ? t("settings.instanceSetup.publicHint")
            : t("settings.instanceSetup.localHint")}>
          {setup.address.public ? <Status ok>{t("settings.instanceSetup.reachable")}</Status> : <><Status ok={false}>{t("settings.instanceSetup.localOnly")}</Status><GuideLink href={setup.address.guide}>{t("settings.instanceSetup.how")}</GuideLink></>}
        </SettingsRow>
      </SettingsGroup>

      {onCodex ? (
        <SettingsGroup title={t("settings.instanceSetup.ai")}>
          <SettingsRow label={t("settings.instanceSetup.onCodex")} hint={t("settings.instanceSetup.onCodexHint")}
            leading={<img src="/provider-logos/codex.png" alt="" className="h-5 w-5 rounded" />}>
            <Link to="/settings?section=inference" className="text-[12.5px] text-muted-foreground underline underline-offset-4 hover:text-foreground">{t("settings.instanceSetup.openInference")}</Link>
          </SettingsRow>
        </SettingsGroup>
      ) : <>
      <SettingsGroup title={t("settings.instanceSetup.aiProviders")}>
        <SettingsRow label="Anthropic" hint={ai.providers.claudeVia === "openrouter" ? t("settings.instanceSetup.anthropicViaHint") : t("settings.instanceSetup.anthropicHint")}
          leading={<img src="/model-logos/anthropic.png" alt="" className="h-5 w-5 rounded" />}>
          {ai.providers.claudeVia === "openrouter" ? <Status ok>{t("settings.instanceSetup.viaOpenRouter")}</Status>
            : ai.providers.anthropic ? <Status ok>{t("settings.instanceSetup.keySet")}</Status>
            : ai.jobs.some((j) => j.route === "anthropic") ? <><Status ok={false}>{t("settings.instanceSetup.noKey")}</Status><Env names={["ANTHROPIC_API_KEY"]} /></>
            : <span className="text-[12px] text-muted-foreground">{t("settings.instanceSetup.notUsed")}</span>}
        </SettingsRow>
        <SettingsRow
          label={ai.providers.openRouter ? "OpenRouter" : t("settings.instanceSetup.compatibleEndpoint")}
          hint={ai.providers.openRouter ? t("settings.instanceSetup.openRouterHint") : t(ai.providers.local ? "settings.instanceSetup.endpointHintLocal" : "settings.instanceSetup.endpointHint", { endpoint: ai.providers.endpoint })}
          leading={ai.providers.openRouter
            ? <img src="/model-logos/openrouter.png" alt="" className="h-5 w-5 rounded" />
            : <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-muted text-[10px] font-semibold text-muted-foreground">AI</span>}>
          {ai.providers.openaiCompatible ? <Status ok>{t("settings.instanceSetup.ready")}</Status> : <><Status ok={false}>{t("settings.instanceSetup.noKey")}</Status><Env names={ai.providers.openRouter ? ["OPENROUTER_API_KEY"] : ["LLM_API_KEY"]} /></>}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t("settings.instanceSetup.models")}>
        {ai.jobs.map((j) => (
          <SettingsRow key={j.tier} label={j.label} leading={<ModelLogo model={j.model} />}
            hint={<><span className="font-mono">{j.model}</span> · {providerOf(j, setup)}</>}>
            {j.ready
              ? <Status ok>{t("settings.instanceSetup.ready")}</Status>
              : j.fallback && j.fallbackReady
                ? <span className="text-right text-[12px] text-amber-700 dark:text-amber-400"><Trans i18nKey="settings.instanceSetup.runsOnFallback" values={{ model: j.fallback }} components={{ m: <span className="font-mono" /> }} /></span>
                : <Status ok={false}>{t("settings.instanceSetup.notWorking")}</Status>}
          </SettingsRow>
        ))}
        <p className="px-2 pb-2 pt-1 text-[12px] leading-relaxed text-muted-foreground">
          <Trans i18nKey="settings.instanceSetup.modelsNote"
            values={{ claude: ai.providers.claudeVia === "openrouter" ? "OpenRouter" : t("settings.instanceSetup.yourAnthropicKey"), other: ai.providers.openRouter ? "OpenRouter" : ai.providers.endpoint }}
            components={{ m: <span className="font-mono" /> }} />
        </p>
      </SettingsGroup>

      {/* Recommended setups only while a model isn't working (GET-1743): a working setup needs no menu. */}
      {ai.jobs.some((j) => !j.ready && !(j.fallback && j.fallbackReady)) && (
      <SettingsGroup title={t("settings.instanceSetup.recommended")}>
        <div className="grid gap-2 p-1">
          {PRESETS.map((p) => (
            <div key={p.id} className="flex flex-col gap-2 rounded-xl border border-border/70 bg-background p-3">
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[13px] font-medium text-foreground">{t(`settings.instanceSetup.preset.${p.id}.name` as TKey)}</span>
                <span className="font-mono text-[11.5px] text-muted-foreground">{p.cost === "varies" ? t("settings.instanceSetup.costVaries") : p.cost === "free" ? t("settings.instanceSetup.costFree") : p.cost}</span>
              </div>
              <p className="text-[12px] leading-relaxed text-muted-foreground">{t(`settings.instanceSetup.preset.${p.id}.when` as TKey)}</p>
              <CodeSnippet code={p.lines} className="mt-auto" />
            </div>
          ))}
        </div>
        <p className="px-2 pb-2 pt-1 text-[12px] leading-relaxed text-muted-foreground">
          <Trans i18nKey="settings.instanceSetup.costNote"
            components={{ a: <a className="underline underline-offset-4 hover:text-foreground" href="https://openrouter.ai/models" target="_blank" rel="noreferrer" /> }} />
        </p>
      </SettingsGroup>
      )}
      </>}

      {/* Only Google (Gmail and Calendar), and only while it isn't set up (GET-1743): every other tool
          is connected by each person from Integrations with their own key, nothing to set here. */}
      {google.length > 0 && (
      <SettingsGroup title={t("settings.instanceSetup.integrations")} action={<GuideLink href={`${setup.guide}#integrations`} />}>
        {google.map((i) => (
          <SettingsRow key={i.id} label={i.name} hint={i.kind}
            leading={<img src={`/provider-logos/${i.id === "gmail_oauth" ? "gmail" : i.id}.svg`} alt="" className="h-5 w-5 object-contain" />}>
            {i.ready
              ? <Status ok>{t("settings.instanceSetup.ready")}</Status>
              : <><Env names={i.needs} />{i.guide && <GuideLink href={i.guide}>{t("settings.instanceSetup.how")}</GuideLink>}</>}
          </SettingsRow>
        ))}
        <p className="px-2 pb-2 pt-1 text-[12px] leading-relaxed text-muted-foreground">
          <Trans i18nKey="settings.instanceSetup.integrationsNote" components={{ l: <Link to="/integrations" className="underline underline-offset-4 hover:text-foreground" /> }} />
        </p>
      </SettingsGroup>
      )}

      <SettingsGroup title={t("settings.instanceSetup.email")} action={<GuideLink href={setup.email.guide} />}>
        <SettingsRow label={t("settings.instanceSetup.signInEmails")} hint={t("settings.instanceSetup.signInEmailsHint")}>
          {setup.email.ready ? <Status ok>{t("settings.instanceSetup.smtpSet")}</Status> : <><Status ok={false}>{t("settings.instanceSetup.off")}</Status><Env names={["SMTP_HOST", "SMTP_ADMIN_EMAIL"]} /></>}
        </SettingsRow>
      </SettingsGroup>

    </>
  );
}
