// Conversation engine v2 (GET-1171): the transcript, as numbered lines the passes cite.
//
// The engine always acts on the transcript. A note-taker's summary above it ("### Backgrounds…") is
// never read: it is someone else's reading of the call, and every fact has to rest on words said.
// A source with no transcript is skipped, with the reason, rather than read from its summary.
//
// Pure: no database, no model.

// "Transcript ————", "### Transcript", "———— Transcript ————".
const MARK = /^[ \t]*(?:#{1,3}|[—–-]{2,})?[ \t]*Transcript\b[^\n]*$/im;
const TURN = /^(?:\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+)?([^:\n]{1,60}?):\s+(\S.*)$/;
const PART_CHARS = 60_000;

/**
 * The turns of a transcript: [{ at, speaker, text }], consecutive turns of one speaker joined.
 * Null when the text holds no transcript (a summary only, or too few turns to be a conversation).
 */
export function transcriptOf(content) {
  const s = String(content ?? '');
  const m = MARK.exec(s);
  const body = m ? s.slice(m.index + m[0].length) : s;
  const raw = body.split(/\r?\n/).map(l => l.trim()).filter(Boolean).filter(l => !/^[—–-]{3,}$/.test(l));
  if (!raw.length) return null;
  const hits = raw.filter(l => TURN.test(l)).length;
  // Without the marker, most lines must read as "Name: words" for this to be a transcript.
  if (!m && hits / raw.length < 0.7) return null;
  const turns = [];
  for (const line of raw) {
    // A note-taker's summary after the transcript ("### Decisions", "- Goal: …") is not speech:
    // reading stops at its first heading, and a bullet is never a turn or part of one.
    if (/^#{1,6}\s/.test(line)) { if (turns.length) break; continue; }
    if (/^([-*•]|\d+[.)])\s/.test(line)) continue;
    const t = TURN.exec(line);
    if (t) {
      const speaker = t[2].trim();
      const text = t[3].trim();
      const last = turns[turns.length - 1];
      if (last && last.speaker === speaker && !t[1]) last.text += ` ${text}`;
      else turns.push({ at: t[1] ?? null, speaker, text });
    } else if (turns.length) turns[turns.length - 1].text += ` ${line}`;
  }
  return turns.length >= 4 ? turns : null;
}

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * Who each speaker label is. `people` are the known people [{ ref, name, side }]; a label matches
 * by full name, then by first name when only one person has it. A label nobody matches ("Speaker 2",
 * a mis-heard name) becomes its own entry, unidentified, so nothing is guessed.
 * Returns { roster, refOf: Map(label → ref) }.
 */
export function rosterFor(turns, people) {
  const roster = people.map(p => ({ ...p }));
  const refOf = new Map();
  let unknown = 0;
  for (const label of [...new Set(turns.map(t => t.speaker))]) {
    const n = norm(label);
    // "Bennet Glinder" is the member stored as "bennetglinder": compare without spaces too.
    let hit = roster.find(p => norm(p.name) === n || (p.aliases ?? []).some(a => norm(a) === n))
      ?? roster.find(p => [p.name, ...(p.aliases ?? [])].some(a => norm(a).replace(/ /g, '') === n.replace(/ /g, '')));
    if (!hit) {
      const first = roster.filter(p => norm(p.name).split(' ')[0] === n.split(' ')[0]);
      if (first.length === 1 && !/^speaker \d+$/.test(n)) hit = first[0];
    }
    if (!hit) {
      hit = { ref: `s${++unknown}`, name: label, side: 'unknown', identified: false };
      roster.push(hit);
    }
    refOf.set(label, hit.ref);
  }
  return { roster, refOf };
}

/**
 * One unnamed speaker and one person filed on the call who never speaks under their name: they are
 * the same person ("Speaker 2" on a call filed to Rhea). Any other count stays unidentified.
 * Changes refOf in place; returns the ref that was matched, or null.
 */
export function pairUnknownSpeaker(roster, refOf) {
  const spoken = new Set(refOf.values());
  // The unnamed voice may be one of us (GET-1808): one of ours on the invite never spoke under their
  // name, or nobody of ours was heard by name at all (the recorder labelled "Me" or "Speaker 1").
  // Pairing it to the silent buyer would file our words as theirs, so it stays unidentified.
  const us = roster.filter(p => p.side === 'us');
  if (us.some(p => p.attended && !spoken.has(p.ref))) return null;
  if (!us.some(p => spoken.has(p.ref))) return null;
  const unknown = roster.filter(p => p.side === 'unknown' && spoken.has(p.ref));
  const silent = roster.filter(p => p.side === 'them' && !spoken.has(p.ref));
  // Diarizer ghost labels ("Speaker 3", "Speaker 4") on calls where all real speakers already spoke
  // under their names: tag them as ghosts so downstream cards and counterpart checks ignore them.
  const identifiedSpoken = roster.filter(p => p.side !== 'unknown' && spoken.has(p.ref));
  if (silent.length === 0 && identifiedSpoken.length >= 2 && unknown.length >= 1) {
    for (const u of unknown) {
      if (/^speaker\s*\d*$/i.test(String(u.name ?? '').trim())) u.ghost = true;
    }
    return null;
  }
  if (unknown.length !== 1 || silent.length !== 1) return null;
  for (const [label, ref] of refOf) if (ref === unknown[0].ref) refOf.set(label, silent[0].ref);
  roster.splice(roster.indexOf(unknown[0]), 1);
  return silent[0].ref;
}

/** Lines as the passes read them: [{ id: 'L1', ref, speaker, at, text }]. */
export function toLines(turns, refOf) {
  return turns.map((t, i) => ({ id: `L${i + 1}`, ref: refOf.get(t.speaker) ?? null, speaker: t.speaker, at: t.at, text: t.text }));
}

/** "L14 [00:41] Mara Fenwick (p1): …", one per line. */
export function renderLines(lines) {
  return lines.map(l => `${l.id}${l.at ? ` [${l.at}]` : ''} ${l.speaker}${l.ref ? ` (${l.ref})` : ''}: ${l.text}`).join('\n');
}

/** Parts of about 60k characters, on line boundaries, for a long conversation. */
export function partsOf(lines, max = PART_CHARS) {
  const parts = [];
  let cur = [];
  let size = 0;
  for (const l of lines) {
    const len = l.text.length + 30;
    if (cur.length && size + len > max) { parts.push(cur); cur = []; size = 0; }
    cur.push(l);
    size += len;
  }
  if (cur.length) parts.push(cur);
  return parts;
}

/** The roster as the prompts show it. */
export function renderRoster(roster) {
  return roster.map(p => {
    // Our workspace or not; who is on whose side in the conversation is the Read pass's frame.
    const side = p.side === 'us' ? 'our workspace' : p.side === 'them' ? 'outside our workspace' : 'not identified';
    const bits = [p.company, p.title].filter(Boolean).join(', ');
    const line = `${p.ref} ${p.name}${bits ? ` — ${bits}` : ''} (${side}${p.onCall === false ? ', not on this conversation' : ''})`;
    // What we knew before this conversation (GET-1316): who they are and what they are to us. It tells
    // the reader what names and roles mean; a fact is only what this conversation says.
    return p.known ? `${line}\n    known before this conversation (context, not a source): ${p.known}` : line;
  }).join('\n');
}

/** Words each side spoke, questions each side asked, the longest run by one speaker. Pure. */
export function callMetrics(lines, roster) {
  const sideOf = new Map(roster.map(p => [p.ref, p.side]));
  const words = { us: 0, them: 0, unknown: 0 };
  const questions = { us: 0, them: 0, unknown: 0 };
  let longest = { ref: null, words: 0 };
  for (const l of lines) {
    const side = sideOf.get(l.ref) ?? 'unknown';
    const w = l.text.split(/\s+/).filter(Boolean).length;
    words[side] = (words[side] ?? 0) + w;
    questions[side] = (questions[side] ?? 0) + (l.text.match(/\?/g)?.length ?? 0);
    if (w > longest.words) longest = { ref: l.ref, words: w };
  }
  const total = words.us + words.them + words.unknown;
  return { lines: lines.length, words, questions, talk_share_us: total ? Math.round((words.us / total) * 100) : null, longest_turn: longest };
}
