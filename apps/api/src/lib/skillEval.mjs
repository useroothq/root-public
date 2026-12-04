// Skill testing + description optimization (the Anthropic guide, chapter 3).
//
// A skill only helps if it loads at the right times. The description is what decides
// that — the agent reads it every turn and loads the body only on a match. So the
// two jobs here are: (1) TEST whether a description triggers correctly, and (2)
// OPTIMIZE it when it doesn't — the same loop the skill-creator guide describes.
//
// "Triggering" is relative to the whole library: a phrase might match a NEIGHBOUR
// better, so every eval routes against the full catalog, not the skill alone.

import { createMessage, messageText } from './llm.mjs';

// Routing + short generation run on the model door's extraction tier; the skill rewrite
// (adaptSkillToRoot) is long prose and runs on the writing tier.
const textOf = (resp) => messageText(resp);

// Parse the first JSON value out of a model reply, tolerating prose/fences around it.
function parseJson(text, fallback) {
  try { return JSON.parse(text); } catch { /* keep trying */ }
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/) || text.match(/([[{][\s\S]*[}\]])/);
  if (m) { try { return JSON.parse(m[1]); } catch { /* fall through */ } }
  return fallback;
}

/** The one-line catalog the agent actually routes on: `name — description`. */
export function catalogLines(skills, { overrideName, overrideDescription } = {}) {
  return skills.map((s) => {
    const desc = (overrideName && s.name === overrideName) ? overrideDescription : s.description;
    return `- ${s.name}: ${desc}`;
  }).join('\n');
}

/**
 * Generate a realistic test set for a skill: messages that SHOULD load it (varied
 * phrasings + paraphrases) and messages that should NOT (a neighbour's job, or
 * unrelated). ~14 total, the guide's "20 queries" scaled to a cheap model.
 */
export async function generateTestCases(skill) {
  const resp = await createMessage({
    meter: { workspaceId: null },
    feature: 'skill-eval-gen',
        accept: (t) => /[\[{][\s\S]*[\]}]/.test(t),
    max_tokens: 700,
    system: 'You write test cases for a skill-triggering evaluator. Return only JSON.',
    messages: [{
      role: 'user',
      content: `Skill: ${skill.name}\nDescription: ${skill.description}\n\nWrite realistic things a user would type. Give 8 that SHOULD load this skill (vary the phrasing — include short and paraphrased forms) and 6 that should NOT (they belong to a neighbouring skill, or are unrelated). Return JSON: {"should":["…"],"should_not":["…"]}`,
    }],
  });
  const parsed = parseJson(textOf(resp), { should: [], should_not: [] });
  const cases = [
    ...(parsed.should ?? []).map((phrase) => ({ phrase: String(phrase), expected: 'fire' })),
    ...(parsed.should_not ?? []).map((phrase) => ({ phrase: String(phrase), expected: 'not' })),
  ].filter((c) => c.phrase.trim());
  return cases;
}

/**
 * Route every test phrase against the catalog and score it. `overrideDescription`
 * lets the optimizer try a candidate description without saving it. Returns
 * { accuracy, results: [{phrase, expected, picked, correct}] }.
 */
export async function evaluateTriggering(skills, targetName, testCases, overrideDescription = null) {
  if (!testCases.length) return { accuracy: 1, results: [] };
  const catalog = catalogLines(skills, overrideDescription != null ? { overrideName: targetName, overrideDescription } : {});
  const numbered = testCases.map((c, i) => `${i + 1}. ${c.phrase}`).join('\n');

  const resp = await createMessage({
    meter: { workspaceId: null },
    feature: 'skill-eval-route',
        accept: (t) => /[\[{][\s\S]*[\]}]/.test(t),
    max_tokens: 900,
    system: 'You are the skill router. Given a catalog of skills and user messages, decide for each message the ONE skill you would load based on the descriptions, or "none" if no skill fits. Judge only from the descriptions. Return only JSON.',
    messages: [{
      role: 'user',
      content: `SKILLS:\n${catalog}\n\nFor each message below, output the skill name you would load (exactly as written above) or "none".\n\n${numbered}\n\nReturn JSON: [{"n":1,"skill":"…"}, …]`,
    }],
  });
  const picks = parseJson(textOf(resp), []);
  const byN = new Map((Array.isArray(picks) ? picks : []).map((p) => [Number(p.n), String(p.skill ?? 'none').trim()]));

  const results = testCases.map((c, i) => {
    const picked = byN.get(i + 1) ?? 'none';
    const fired = picked === targetName;
    const correct = c.expected === 'fire' ? fired : !fired;
    return { phrase: c.phrase, expected: c.expected, picked, correct };
  });
  const accuracy = results.length ? results.filter((r) => r.correct).length / results.length : 1;
  return { accuracy, results };
}

/**
 * Optimize a skill's description against its test set: evaluate, and while it
 * mis-triggers, ask the model to revise the description to fix the misses without
 * over-fitting — then re-evaluate. Returns the best description found and the
 * before/after accuracy. Generalize, don't overfit; explain the reasoning.
 */
export async function optimizeDescription(skills, skill, testCases, { maxIterations = 3 } = {}) {
  const cases = testCases?.length ? testCases : await generateTestCases(skill);
  if (!cases.length) return { original: skill.description, optimized: skill.description, before: 1, after: 1, iterations: 0, testCases: [], results: [] };

  const base = await evaluateTriggering(skills, skill.name, cases);
  let bestDesc = skill.description;
  let best = base;

  for (let i = 0; i < maxIterations && best.accuracy < 1; i++) {
    const misses = best.results.filter((r) => !r.correct)
      .map((r) => `- "${r.phrase}" should ${r.expected === 'fire' ? 'load this skill' : `NOT (it loaded "${r.picked}")`}`).join('\n');
    const revise = await createMessage({
      meter: { workspaceId: null },
      feature: 'skill-eval-optimize',
            max_tokens: 400,
      system: 'You refine a skill triggering description. Keep it under 1024 characters. Include what the skill does, the real phrases users say, and a "for X use Y instead" clause for the neighbours it must not steal from. Explain the reasoning rather than shouting rules; generalize, do not over-fit to the exact test phrases. Return ONLY the new description text, no preamble.',
      messages: [{
        role: 'user',
        content: `Skill: ${skill.name}\nCurrent description:\n${bestDesc}\n\nOther skills it must not steal from:\n${skills.filter((s) => s.name !== skill.name).map((s) => `- ${s.name}: ${s.summary || s.description.slice(0, 90)}`).join('\n')}\n\nIt mis-triggered on:\n${misses}\n\nRewrite the description so these cases resolve correctly, without over-fitting. Return only the new description.`,
      }],
    });
    const candidate = textOf(revise).trim().replace(/^["']|["']$/g, '');
    if (!candidate || candidate.length > 1024) break;
    const evald = await evaluateTriggering(skills, skill.name, cases, candidate);
    if (evald.accuracy > best.accuracy) { best = evald; bestDesc = candidate; }
    if (evald.accuracy >= 1) break;
  }

  return {
    original: skill.description,
    optimized: bestDesc,
    before: base.accuracy,
    after: best.accuracy,
    changed: bestDesc !== skill.description,
    iterations: maxIterations,
    testCases: cases,
    results: best.results,
  };
}

/**
 * ADAPT — the transform step of the import pipeline. Convert a skill written for the
 * Claude Code / sandbox runtime (shell + on-disk files) into one that runs in the Root
 * tool runtime. Rewrites the body to read its material via read_skill_reference /
 * get_foundation instead of shell + file paths, keeps the craft and steps intact, and
 * returns the reference files the caller should attach. Does NOT save — the caller
 * reviews, applies, then bundles the listed references.
 */
export async function adaptSkillToRoot(skill) {
  const resp = await createMessage({
    meter: { workspaceId: null },
    feature: 'skill-adapt',
    tier: 'writing',
    accept: (t) => /\{[\s\S]*\}/.test(t),
    max_tokens: 8000,
    system: [
      'You convert a skill written for the Claude Code / sandbox runtime (shell, on-disk files, scripts) into one that runs in the ROOT agent, which has NO shell and NO filesystem — only a fixed tool set.',
      'Rules:',
      '1. Remove every shell-ism ($(cat WHOAMI), backticked commands, cat/ls/grep).',
      '2. A Root skill reads its deep material from BUNDLED reference files via read_skill_reference (skill="<the skill name>", name="<ref>"). For each on-disk file the skill reads, replace the path read with a read_skill_reference call using a short kebab-case ref name, and record the (ref name -> original file path) pair.',
      '3. Reading the ICP / positioning / pricing becomes a get_foundation call, not a file read.',
      '4. Keep the craft, the steps, the rules, and the voice EXACTLY. Only change the file-reading mechanism. Do not shorten or editorialize.',
      '5. Never invent content. If a step genuinely needs to run code, say the Root agent cannot and describe the manual step.',
      'Return ONLY JSON.',
    ].join('\n'),
    messages: [{
      role: 'user',
      content: `Skill name: ${skill.name}\n\nCurrent body:\n${skill.body}\n\nRewrite it Root-native. Return JSON:\n{"body":"<the full rewritten markdown body>","allowed_tools":["read_skill_reference","get_foundation", ...only the tools it uses...],"references":[{"name":"<kebab-name>","source":"<the original file path it came from>"}]}`,
    }],
  });
  const parsed = parseJson(textOf(resp), null);
  if (!parsed || !parsed.body) return { error: 'adapt_failed' };
  return {
    body: String(parsed.body),
    allowed_tools: Array.isArray(parsed.allowed_tools) ? parsed.allowed_tools.filter((t) => typeof t === 'string') : [],
    references: Array.isArray(parsed.references)
      ? parsed.references.filter((r) => r?.name).map((r) => ({ name: String(r.name).trim(), source: r.source ? String(r.source) : null }))
      : [],
  };
}
