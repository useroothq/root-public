// `root backfill` (GET-1085): read your history on your own Claude or ChatGPT plan. Our server runs
// the production read and hands this loop one model call at a time; each is answered by the claude
// or codex CLI you are already signed in to.
//
// EMAIL TEXT IS UNTRUSTED. A call's prompt holds other people's words, so the model answering it
// gets no tools at all: an email must not be able to read your disk. For Codex the read-only
// sandbox is not enough (it can still read files), so its shell tool is turned off.

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What to type to carry on. `npx` because most people never installed `root` (GET-1087). */
export const RERUN = "npx @useroothq/cli@latest backfill";
/** The same, for the workspace this run read: without it a rerun goes to the saved key's. Pure. */
export const rerunCommand = (workspaceId) => (workspaceId ? `${RERUN} --workspace ${workspaceId}` : RERUN);
export const NO_AGENT = "Sign in to Claude Code (`claude`) or Codex (`codex login`) first: this runs on your own plan, so it needs one of them. Then run this again.";

export const POLL_MS = 2000;
export const WORKERS = 3;
export const LIMIT_WAIT_MS = 30 * 60_000;
const CALL_TIMEOUT_MS = 5 * 60_000;
const RETRIES = 2;
const PROGRESS_MS = 30_000;

/** The command for one call. Pure. Model and effort come from the server. */
export function commandFor(agent, { model, effort }, { system, messages, tools = null }, { mcp = null } = {}) {
  const user = messages.map((m) => (m.role === "assistant" ? `ASSISTANT: ${m.content}` : m.content)).join("\n\n");
  // A workflow call that looks things up (GET-1375): Root's read-only MCP tools and nothing else.
  // `mcp` = { url, key, tools, configPath }: the server's read-only MCP, this runner's key, and (for
  // claude) the config file the runner wrote with them. Without it, no tools, as always.
  const lookup = tools === "revgraph_read" && mcp?.url && mcp?.key;
  if (agent === "claude") {
    const servers = lookup && mcp.configPath ? mcp.configPath : '{"mcpServers":{}}';
    return {
      cmd: "claude",
      args: ["-p", "--model", model, "--effort", effort, "--output-format", "json", "--tools", "",
        "--strict-mcp-config", "--mcp-config", servers,
        ...(lookup && mcp.configPath ? ["--allowedTools", (mcp.tools ?? READ_TOOLS).map((t) => `mcp__revgraph__${t}`).join(",")] : []),
        "--setting-sources", "",
        "--disable-slash-commands", "--no-session-persistence",
        "--system-prompt", system || "Follow the instructions in the user message exactly."],
      input: user,
      ...(lookup ? { timeoutMs: TOOL_CALL_TIMEOUT_MS } : {}),
    };
  }
  return {
    cmd: "codex",
    args: ["exec", "--json", "-m", model, "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral",
      "--ignore-user-config",
      ...(lookup
        ? ["-c", `mcp_servers.revgraph.url=${JSON.stringify(mcp.url)}`, "-c", 'mcp_servers.revgraph.bearer_token_env_var="ROOT_REVGRAPH_KEY"',
          "-c", 'approval_policy="never"']
        : ["-c", "mcp_servers={}"]),
      "-c", "features.shell_tool=false",
      "-c", `model_reasoning_effort="${effort}"`],
    input: `${system ? `<instructions>\n${system}\n</instructions>\n\n` : ""}${user}\n\nReply only with the answer.`,
    ...(lookup ? { env: { ROOT_REVGRAPH_KEY: mcp.key }, timeoutMs: TOOL_CALL_TIMEOUT_MS } : {}),
  };
}

/** Root's read-only tools, when the server doesn't name them (GET-1375). */
// The hosted MCP's read-only toolset (GET-1375), as cut in GET-1712.
export const READ_TOOLS = ["search", "context", "find", "conversations", "sql", "metrics", "whoami"];
/** A call that looks things up runs longer than one that only answers. Under the server's 25-minute lease. */
export const TOOL_CALL_TIMEOUT_MS = 20 * 60_000;

/** The claude MCP config for a lookup call: the server's read-only MCP with this runner's key. Pure. */
export function mcpConfigJson({ url, key }) {
  return JSON.stringify({ mcpServers: { revgraph: { type: "http", url, headers: { Authorization: `Bearer ${key}` } } } });
}

/** The answer and token use from a CLI's output. Pure. Throws when there is no answer. */
export function parseAnswer(agent, out) {
  if (agent === "claude") {
    const j = JSON.parse(out);
    if (j.is_error) throw new Error(String(j.result));
    return { text: j.result, usage: { input_tokens: j.usage?.input_tokens ?? 0, output_tokens: j.usage?.output_tokens ?? 0 } };
  }
  let text = "", usage = null, error = null;
  for (const line of out.split("\n")) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.item?.type === "agent_message") text = e.item.text;
    if (e.usage) usage = e.usage;
    // An error event says why (a limit, a sign-out), which the runner needs (GET-1303).
    if (e.type === "error" || e.type === "turn.failed") error = e.message ?? e.error?.message ?? error;
  }
  if (!text) throw new Error(error || "codex gave no answer");
  return { text, usage: { input_tokens: usage?.input_tokens ?? 0, output_tokens: usage?.output_tokens ?? 0 } };
}

/** Whether an error means the plan's limit, which passes with time, rather than a bad call. Pure. */
export function isPlanLimit(message) {
  return /usage limit|rate.?limit|hit your .*limit|limit reached|too many requests|\b429\b|quota/i.test(String(message));
}

/**
 * What an error says about the plan, not the call (GET-1303): 'limit' (passes at its reset),
 * 'signed_out' (passes when the person signs in again), 'outage' (the model is down; passes by
 * itself), or null for a bad call. A call that fails for any of these is not unreadable, so it must
 * not be marked failed. Pure.
 */
export function troubleOf(message) {
  const m = String(message ?? "");
  if (isPlanLimit(m)) return "limit";
  if (/not logged in|please (run )?\/?login|log ?in again|sign ?in again|invalid api key|authentication[_ ](error|failed)|oauth token|token (has )?expired|unauthori[sz]ed|\b401\b|codex login/i.test(m)) return "signed_out";
  if (/overloaded|\b529\b|\b503\b|\b502\b|service unavailable|internal server error|api error: 5\d\d|econnreset|etimedout|enotfound|network error|socket hang up|stream disconnected/i.test(m)) return "outage";
  return null;
}

const MIN_WAIT_MS = 60_000;
const MAX_WAIT_MS = 7 * 86_400_000;

/**
 * When the plan's limit lifts, from its own message (GET-1303), or null when it doesn't say.
 * Claude: "…limit reached|1731470400" or "resets 3pm" / "resets 3:30pm". Codex: "try again in 2 hours
 * 5 minutes" or "try again at 3:04 PM". Clock times are this machine's local time, the next one to
 * come. A minute is added, so the retry lands after the reset, not on it. Pure.
 */
export function resetAt(message, now = Date.now()) {
  const m = String(message ?? "");
  const clamp = (t) => (Number.isFinite(t) && t > now ? Math.min(now + MAX_WAIT_MS, Math.max(now + MIN_WAIT_MS, t + 60_000)) : null);
  const unix = /\|(\d{10})\b/.exec(m);
  if (unix) return clamp(Number(unix[1]) * 1000);
  const inMatch = /try again in\s+(?:(\d+)\s*d(?:ays?)?\s*)?(?:(\d+)\s*h(?:ours?|rs?)?\s*)?(?:(\d+)\s*m(?:in(?:utes?)?)?)?/i.exec(m);
  if (inMatch && (inMatch[1] || inMatch[2] || inMatch[3])) {
    const ms = ((+inMatch[1] || 0) * 24 * 60 + (+inMatch[2] || 0) * 60 + (+inMatch[3] || 0)) * 60_000;
    return clamp(now + ms);
  }
  const clock = /(?:resets?|try again at)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(m);
  if (clock) {
    let h = Number(clock[1]);
    const min = Number(clock[2] ?? 0);
    const ap = clock[3]?.toLowerCase();
    if (h > 23 || min > 59 || (ap && (h < 1 || h > 12))) return null;
    if (ap === "pm" && h < 12) h += 12;
    if (ap === "am" && h === 12) h = 0;
    const d = new Date(now);
    d.setHours(h, min, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return clamp(d.getTime());
  }
  return null;
}

/** The agent CLIs installed here, signed in or not: an API key needs only the program (GET-1310). */
export function installedAgents(run = spawnSync) {
  return ["claude", "codex"].filter((a) => run(a, ["--version"], { encoding: "utf8" }).status === 0);
}

export function detectAgents(run = spawnSync) {
  const found = [];
  if (run("claude", ["auth", "status"], { encoding: "utf8" }).status === 0) found.push("claude");
  if (run("codex", ["login", "status"], { encoding: "utf8" }).status === 0) found.push("codex");
  return found;
}

const KEY_VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "CODEX_API_KEY"];

/**
 * The environment a call runs in. Without a key: none of the API key variables, so the call runs
 * on the plan, not a key billed by the token. With one (GET-1310): only that key, for that agent,
 * so the call is billed to the person's own API account, whatever else is set. Pure.
 */
export function callEnv({ agent = null, apiKey = null } = {}, env = process.env) {
  const clean = { ...env, DISABLE_AUTOUPDATER: "1" };
  for (const k of KEY_VARS) delete clean[k];
  if (apiKey && agent === "claude") clean.ANTHROPIC_API_KEY = apiKey;
  if (apiKey && agent === "codex") { clean.CODEX_API_KEY = apiKey; clean.OPENAI_API_KEY = apiKey; }
  return clean;
}

function runCommand({ cmd, args, input, env: more = null, timeoutMs = CALL_TIMEOUT_MS }, cwd, env = callEnv()) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd, env: more ? { ...env, ...more } : env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => { p.kill(); reject(new Error("timed out")); }, timeoutMs);
    p.on("error", (e) => { clearTimeout(timer); reject(e); });
    p.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out); else reject(new Error((err || out).slice(-400) || `exit ${code}`));
    });
    p.stdin.end(input);
  });
}

/** "Last 180 days: about 40 email threads, 3 meetings, 0 calls, 12 Slack conversations." Slack only when there is some. Pure. */
export function estimateLine(days, counts) {
  const slack = counts?.slack ? `, ${counts.slack} Slack conversations` : "";
  return `Last ${days} days: about ${counts?.email_thread ?? 0} email threads, ${counts?.meeting ?? 0} meetings, ${counts?.call ?? 0} calls${slack}.`;
}

/**
 * "5 to review: https://…/review (12 not on file)", or null when there is nothing to decide. Pure.
 * To review is Probably mentions plus open groups (GET-1152); a mention nothing on file could be is
 * not on file and never counted. An older server sends only `mentions`.
 */
export function reviewLine(review) {
  const n = Number(review?.to_review ?? review?.mentions ?? 0);
  if (!Number.isFinite(n) || n <= 0) return null;
  const quiet = Number(review?.not_on_file ?? 0);
  return `${n} to review${review?.url ? `: ${review.url}` : ""}${quiet > 0 ? ` (${quiet} not on file)` : ""}`;
}

/**
 * Who each person is, before anything is read (GET-1159): the people worth a look, as a short table,
 * with where to confirm them. Null when there is nothing to show. Pure.
 */
export function proposalsLines(rel) {
  if (!rel || !(rel.judged > 0)) return null;
  const pct = (c) => `${Math.round(Number(c ?? 0) * 100)}%`;
  const lines = [`Who's who: ${rel.judged} people judged, ${rel.to_confirm ?? 0} worth a look.`];
  const top = (rel.top ?? []).slice(0, 15);
  const w = Math.min(28, Math.max(4, ...top.map((p) => String(p.name ?? "Unknown").length)));
  for (const p of top) lines.push(`  ${String(p.name ?? "Unknown").slice(0, w).padEnd(w)}  ${String(p.group ?? "").padEnd(14)} ${pct(p.confidence).padStart(4)}  ${p.reason ?? ""}`.trimEnd());
  if (rel.url) lines.push(`Confirm or fix them: ${rel.url}`);
  lines.push(rel.waiting ? "Waiting for you to confirm before reading (or Ctrl-C and run with --yes)." : rel.mode === "yes" ? "Accepted as proposed." : "Reading now; fixing someone later re-reads their calls.");
  return lines;
}

/** Nothing to read in this window. Pure. */
export const emptyEstimate = (counts) => !Object.values(counts ?? {}).some((n) => n > 0);

/** One line on how far the job is, or null when there is nothing to say yet. Pure. */
export function progressLine(reading, answered, rerun = RERUN) {
  if (reading?.finished) return "Wrapping up: last summaries for your accounts.";
  if (reading?.kind === "relationships") return `Working out who each person is, before reading. ${`Stop any time with Ctrl-C; run \`${rerun}\` again to carry on.`}`;
  const stop = `Stop any time with Ctrl-C; run \`${rerun}\` again to carry on.`;
  const what = { meetings: "meetings", slack: "Slack conversations" }[reading?.kind] ?? "email threads";
  if (reading?.total) return `Read ${reading.done} of ${reading.total} ${what}. ${stop}`;
  if (answered) return `${answered} reads done on your plan. ${stop}`;
  return `Getting ready to read. This can take a few minutes. ${stop}`;
}

/**
 * The loop: lease calls, answer them, until the job ends. Injected: `api` ({ calls, answer, resume }),
 * `run` (one command → stdout), `sleep`, `log`. Stopping loses nothing: every read that finished
 * is saved, and unanswered calls come back to the next run.
 */
export async function runBackfill({ api, agent, jobId, run, sleep, log, now = Date.now, workers = WORKERS, limitWaitMs = LIMIT_WAIT_MS, pollMs = POLL_MS, progressMs = PROGRESS_MS, rerun = RERUN }) {
  let waitUntil = 0, answered = 0, lastLine = null, lastAt = -Infinity, shownProposals = false;
  const say = (line) => {
    if (!line || (line === lastLine && now() - lastAt < progressMs) || now() - lastAt < Math.min(progressMs, 1000)) return;
    lastLine = line; lastAt = now(); log(line);
  };
  const answerOne = async (call, models) => {
    for (let attempt = 0; ; attempt++) {
      if (now() < waitUntil) await sleep(waitUntil - now());
      try {
        const { text, usage } = parseAnswer(agent, await run(commandFor(agent, models[agent], call)));
        await api.answer(call.id, { answer: text, model: models[agent].model, usage });
        answered++;
        return;
      } catch (err) {
        // A limit, a sign-out or an outage (GET-1303) is not this call's fault: wait, then try it again.
        const trouble = troubleOf(err.message);
        if (trouble) {
          const until = trouble === "limit" ? (resetAt(err.message, now()) ?? now() + limitWaitMs) : now() + 5 * 60_000;
          if (now() >= waitUntil) {
            const mins = Math.max(1, Math.round((until - now()) / 60000));
            log(trouble === "signed_out"
              ? `You're signed out of ${agent}. Run \`${agent === "codex" ? "codex login" : "claude"}\` in another terminal and sign in; this carries on by itself.`
              : trouble === "outage"
                ? `${agent} isn't answering right now. Trying again in ${mins} minutes.`
                : `Your ${agent} plan hit its limit. Waiting ${mins} minutes, until it resets, then carrying on. You can stop now and run this again later instead.`);
          }
          waitUntil = Math.max(waitUntil, until);
          continue;
        }
        if (attempt >= RETRIES) { await api.answer(call.id, { error: err.message }); return; }
      }
    }
  };
  for (;;) {
    const page = await api.calls(jobId, workers);
    if (page.status === "done") return { status: "done", answered, read: page.reading?.read ?? 0, failed: page.reading?.failed ?? 0, ...(page.memory_review ? { memoryReview: page.memory_review } : {}) };
    if (page.status === "failed") throw new Error(page.error || "The backfill failed on our side.");
    // The server gave up waiting for us (a long sleep, say). We're back, so pick it up.
    if (page.status === "paused_own_model") { await api.resume?.(); await sleep(pollMs); continue; }
    // Phase 1's proposals (GET-1159), once, as soon as they are in.
    if (!shownProposals && page.relationships?.judged > 0) {
      shownProposals = true;
      for (const l of proposalsLines(page.relationships) ?? []) log(l);
    }
    say(progressLine(page.reading, answered, rerun));
    if (!page.calls.length) { await sleep(pollMs); continue; }
    await Promise.all(page.calls.map((c) => answerOne(c, page.models)));
  }
}

/** The real pieces for runBackfill. */
export function liveRun({ agent = null, apiKey = null } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "root-backfill-"));
  const env = callEnv({ agent, apiKey });
  return (command) => runCommand(command, cwd, env);
}

/**
 * The Intelligence report (GET-1199), once the read is done. The server builds it from what was
 * filed; its Summary and Recommended actions are then written by your own model, from the report's
 * data only, with no tools. If that fails the report keeps the ones code wrote. Returns its link,
 * or null. Injected like runBackfill: `api` ({ report, writing }), `run`.
 */
export async function writeReport({ api, agent, jobId, run }) {
  const r = await api.report(jobId);
  const models = r?.models?.[agent];
  if (r?.writing && models) {
    try {
      const { text } = parseAnswer(agent, await run(commandFor(agent, models, r.writing)));
      await api.writing(jobId, { answer: text, model: models.model });
    } catch { /* the report stands as code wrote it */ }
  }
  return r?.url ?? null;
}
