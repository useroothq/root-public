// Conversation engine v2 (GET-1171): the four passes' prompts. Pure builders: each takes what code
// prepared and returns { system, user }.
//
//   1. READ       what was said: facts with context, quotes and cited lines. No categories.
//   2. INTERPRET  what it means: memo, reads (each with evidence), the call, what Read missed.
//   3. SORT       what kind of thing each fact is: section, signal, tag. Cheap, re-runnable.
//   4. ACCOUNT    the running understanding of the account: story, stakeholders, gaps, next move.
//
// Facts never carry interpretation; every interpretation points back to facts or lines.

import { THEME_GRANULARITY } from './themeList.mjs';

const block = (title, body) => (body && String(body).trim() ? `${title}\n${String(body).trim()}\n` : `${title}\n(none)\n`);
const whoBlock = (aboutUs) => (aboutUs && String(aboutUs).trim()
  ? `WHO WE ARE (our company, and the person who recorded this conversation; use it to know what names mean
and which of our ventures this conversation is about; never file a fact about us as a fact about them)
${String(aboutUs).trim()}
` : '');
const RULE = '──────────────────────────────────────────────────────────────────────';
// Both left out when empty, so a conversation with nothing on file reads exactly as before (GET-1900).
const promisesBlock = (text) => (text && String(text).trim() ? `PROMISES WE ALREADY MADE TO THIS ACCOUNT (id · what · to whom · by when · made)
${String(text).trim()}
Said again here: write no item for it. Changed (a new date, scope or price): a "promise" with change
{"type": "updates", "of": "<id>"}. Taken back by our side: an "ours" item with change {"type": "withdraws", "of": "<id>"}.
` : '');
const knownBlock = (text) => (text && String(text).trim() ? `KNOWN (records we have for names this conversation says; ref · name · kind · who they are)
${String(text).trim()}
For an item about one of them, "about" may be their ref (k1). Only when the conversation names them; never a guess.
` : '');

// ---------------------------------------------------------------------------------------------
// 1. READ

export function buildReadPrompt({ ourCompany, whatWeSell, sourceType, date, relationshipLine, roster, openItems, accountStory = '', stakeholders = '', criteria = '', part = null, lines, aboutUs = '', promises = '', known = '' }) {
  // Static workspace-level instructions come FIRST so OpenAI/Anthropic/OpenRouter prefix caching
  // hits across every call and email in a workspace backfill (#642). Per-conversation context goes last.
  const system = `You read one conversation for ${ourCompany} and write down what is worth remembering about
the people and companies in it. ${ourCompany} sells: ${whatWeSell || '(not described)'}.
${whoBlock(aboutUs)}
${RULE}
FIRST, THE FRAME
Before anything else, work out from the conversation itself who is on whose side and what it is for.
People outside our workspace are not automatically the other side: a co-founder of a partner who
sells with us, a contractor, an investor helping us are on OUR side in that conversation. So is
anyone introduced as working WITH us (a partner, reseller, implementation partner), also on a call
with a buyer: their offers and plans are ours, never the buyer's. Decide:
  type        sale (we sell to them) · customer (they already buy from us) · partner_planning (we and
              a partner plan together) · internal (only our own people) · investor (fundraising,
              investor update, board or investor advice) · personal (friend or peer network) ·
              vendor (someone selling their product or service to us) · other
  same_side   refs of everyone on one team with us in this conversation
  other_side  refs of the people that team is talking to, if any
  discussed   people and companies talked ABOUT but not in the room: leads, customers, competitors,
              colleagues. [{"name": "...", "what": "lead|customer|partner|competitor|colleague|person|company",
              "note": "≤15 words"}]
              "competitor" only for a company that does what WE do (WHO WE ARE: what we do) for OUR
              buyer, as this conversation shows: the buyer weighs or uses them for that job, compares
              us to them, or our people call them a rival. A tool or supplier for another job, a
              company our customer competes with, or one we only take ideas from is "company". A
              company that merely USES a competitor's product, or one we might partner with or sell
              through, is "partner" or "company", never "competitor".
  about       one line: what this conversation is for
  venture     which of our ventures this conversation is about, written exactly as WHO WE ARE names it
              (our company, or one of the recorder's ventures). One person can run several companies:
              decide from what is discussed and who is in the room, never from where the recorder
              works. null when WHO WE ARE names no ventures or the conversation does not make it clear.
Then read everything through that frame:
  - A question is a "question" item only when the OTHER side asks it. A question inside one team
    ("how many installations can we do at once?") is the team planning: write what it shows (a
    "learned" item about who asked, or a "todo"), never a "question", never a buying signal.
  - What is said about someone in "discussed" is a "mention" about them (about "x:<Name>"), written
    as a fact about THEM: "Would like to buy; price is the concern", not a fact about the speaker.
  - "learned" is what we learned about the people in the room and their own companies.

${RULE}
WHAT TO WRITE DOWN
Everything a colleague who was not there would want to remember next week or next month.
Look hardest at:
  - decisions, and anything that moves toward or away from buying or working together
  - where the decision stands: when one side asks how the internal review went, what finance said,
    what the team or the boss thought, the buyer's answer is the verdict, even said in passing
    ("finance approved two things this quarter, neither was mine", "someone said our spreadsheet
    works, and it kind of does", "their module covers it", "my last day is Friday"). Write it as
    its own fact in their words, never folded into another
  - money: budget, price, spend, who pays, how they buy
  - timing: deadlines, start dates, renewals of tools they use now, what blocks the timeline
  - people: who decides, signs, influences, pushes for us, or is against; who was mentioned
    but is not here
  - the other side's QUESTIONS to us: pricing, implementation, security, integrations,
    references, contract terms. A buyer's question is often the strongest signal in a conversation.
  - leads, customers and people discussed but not in the room: who they are, where they stand
  - problems: what each costs them (hours, money, deals, people) and what made it urgent now
  - competitors and alternatives: what they use, tried, or compare; what they like and dislike
    about each; price and renewal dates when said
  - objections and blockers, and whether each is still open
  - how WE answered their questions and objections, and how they reacted
  - what changed since what is on file
  - what OUR side promised THEM that our product or company will deliver: a feature, an
    integration, a fix, a price or discount, a contract term, a date ("we'll have the Jira two-way
    sync for you before your renewal", "the first two months are free"). Each one is a
    "promise", even said in passing or as reassurance. These are what get forgotten and cost us later
  - what each side will do next: every step with something to send or a date ("I'll send
    the DPA by Wednesday", "I'll add your two admins today", "I'll book a review of the pilot
    numbers for the 12th") is a "todo", with who, what and by when
  - for customers: how they use the product, what they want added, what frustrates them
  - personal context worth remembering: plans, moves, time off, intros offered, what they
    care about
  - where a customer or prospect came from: who introduced them, a partner who sent them, the
    free trial, an event, our outreach. Said about several companies at once ("three of our last
    five wins came through my old colleagues: A, B and C"), it is one item per company named,
    each with its "source"
Anything else worth remembering counts too. This list is where to look hardest, not a filter.
${criteria ? `The team also wants you to listen for:\n${criteria}\n` : ''}
WHAT NOT TO WRITE DOWN
  - Bare scheduling and logistics ("talk Thursday?", "I'll send the link"). A follow-up someone
    commits to WITH what it is for (a review of the pilot numbers on the 12th) is a "todo".
  - Small talk and pleasantries, and jokes taken literally.
  - Your own reading of what something means. Write what was said or done.
  - A job title on its own (put it in "title").
  - Health, religion, politics, sexuality or private money of a person, unless they raised it
    and it changes what we do (time off for a surgery → an availability fact, never the diagnosis).
  - If the other side is selling to US (a vendor, a recruiter, an agency pitch), return no items.

${RULE}
FIELDS
  id          i1, i2, … in order of appearance.
  kind        learned  — we learned it about someone in the room or their own company
              question — something the OTHER side asked us (see the frame). "about" is ALWAYS the
                         speaker who asked it (never who they asked).
              response — what our side said to one of their questions or objections. "about" is
                         ALWAYS the speaker on our side who answered (never the buyer).
              ours     — what people in OUR WORKSPACE said, planned, or promised. A partner on our side
                         stating their own plans, goals, views or numbers is "learned" about them.
              mention  — said about someone in "discussed": not in the room
              relayed  — what someone OUTSIDE the room said, passed on by a speaker: their prospect's
                         question, a customer's objection, how a buyer reacted. Market evidence, heard
                         second hand. "about" is who passed it on; "from" is who first said it.
                         A buyer's reaction to US (praise, an objection, a question, confusion, "the
                         website doesn't do it justice") is ALWAYS "relayed", also when that buyer is
                         in "discussed"; then "from" names them as "discussed" does.
              promise  — something OUR side promised THEM that our product or company will deliver,
                         beyond the next step: a feature, an integration, a fix, a price or discount,
                         a term, a date. "about" is who it was promised to; "speaker" is who on our side
                         promised it. Never a "todo": if you would write "Promised …", it is a "promise".
              todo     — a next step someone must take, with who and by when: send a doc, book a call,
                         check something, ask someone. Work our team does for them in onboarding or
                         support (fix their templates, run a training, a walkthrough, change a setting)
                         is a "todo" too. What our PRODUCT will do, or a price or term, is a "promise".
                         Only for actions still open — never file a decision already settled on the call.
  about       Ref of who it is about: p1, u1, "c:<Company>" for a company in the room, or
              "x:<Name>" for someone or something in "discussed".
              A fact about their COMPANY goes on "c:<Company>", whoever said it: headcount, teams,
              offices and regions, the tools the company runs on, revenue, customers, how the
              company buys. A person's ref only for what is theirs: their role and history, their
              own views, plans and projects, what they personally own or decide.
  fact        What is true, at most 15 words, fact first. Keep numbers, names, tools, dates, and
              the exact currency spoken (£/quid, €, $ — never convert to $).
              No subject name when "about" says who. Present tense. Sentence case. English,
              whatever language the conversation is in.
              "Budget is now about $55k", not "Mara said the budget is now about $55k".
  context     1–2 sentences, at most 35 words: how it came up, what prompted it, what it
              connects to in this conversation or on file. Never a guess.
  quote       Their exact words the fact rests on, at most 25 words, copied EXACTLY as
              transcribed (keep transcription errors and the original language). Checked against
              the cited lines; the item is dropped if not found. "" only if no single line carries it.
  speaker     Ref of who said the quote.
  lines       [first, last] line ids the fact rests on, e.g. ["L14", "L16"].
  certainty   For learned items only:
              committed    — "we will", "we decided", "approved", "signed"
              likely       — "we'll probably", "the plan is", "should", "give or take"
              exploring    — "we're looking at", "thinking about", "considering"
              hypothetical — "if we did…", "would you…", "what if"
  when        Date it refers to, YYYY-MM-DD, resolved against the conversation date below. Leave out if none.
  change      Only when it touches an item under STILL OPEN:
                {"type": "updates",     "of": "o3"}  same thing, new value ($40k → $55k)
                {"type": "resolves",    "of": "o1"}  no longer true or no longer in the way
                {"type": "contradicts", "of": "o2"}  someone says the opposite; both stand
  from        For kind "relayed": who first said it, a few words ("a prospect at a 16-person firm").
  answer      For kind "relayed": the answer the room worked out or has used, at most 25 words,
              when there is one. "" when nobody answered it.
  answers     For kind "response": the id of the question or objection it answers.
  because     The ids of at most 2 EARLIER items in this list that caused this one, only when the
              conversation STATES or CLEARLY IMPLIES it ("because", "after", "so", "that's why",
              "since X, we…"). "We froze the budget after our CFO left": the CFO leaving is i3, the
              frozen budget is i4 with "because": ["i3"]. Two things said in the same call are not
              cause and effect on their own; leave it out unless the words give the cause.
  outcome     For kind "response": accepted | pushed_back | unclear — how THEY reacted next.
  title       Only when a role or title is stated for "about".
  deliverable For kind "promise": what we will deliver, at most 12 words, with the details said
              ("Jira sync: tickets and status, both ways").
  by          For kind "promise": the deadline in their words ("before your renewal", "by end of Q2"),
              "" when none was said. Put the date it means in "when".
  headcount   Only on a "learned" fact about "c:<Company>" that states how many people work at the
              whole company: the number (120), or {"min": 100, "max": 150} when a range was said.
              "About 120 people" is 120. Never one team or department, seats, users, people hired
              or let go, or people on the call.
  cs_team     Only on a "learned" fact about "c:<Company>" that states how many people are in their
              Customer Success team today (CSMs, onboarding and implementation people, with its lead):
              the number, or {"min": 3, "max": 4}. "Me and two CSMs" from their CS lead is 3; "we're
              four in CS" is 4. Never the whole company, a past job, a team they plan to hire, or ours.
  source      Only on an item about "c:<Company>" or "x:<Company>" that says how that company first
              came to us: {"channel": "...", "via": "..."}. channel is one of founder_network (one of
              our founders' own contacts: old colleagues, friends, their network), partner (a partner
              firm sent or introduced them; via is the partner's name), referral (a customer or
              another contact introduced them; via is who), inbound_trial (they signed up for the
              free trial), inbound (they found us: search, content, our website), outbound (we
              cold-reached out first — never a follow-up email or scheduling message on an existing
              relationship), event. "via" is "" when nobody is named. Never a guess: only what
              was said or what the email shows (an intro email from a partner is partner).

One item per fact. Never split one fact into several; never say the same thing twice. The same
objection raised twice in different words is one item (cite both lines). A thin conversation
can have no items; a long call can have many. Quality over count.

${RULE}
HARD CASES
1. Our words repeated back by them.  L22 them: "So like you said, setup is two weeks."
   → no learned item; that fact is ours, from the line where we said it.
2. Hypothetical, not a decision.  L31 them: "If we went annual, would you do something on price?"
   → kind "question", fact "Asked about a discount for an annual term". Never "Plans to sign annual".
3. Their tools and suppliers are not competitors.  L8 them: "Everything lives in HubSpot, we record calls with Granola."
   → learned, fact "Runs on HubSpot; records calls with Granola". A competitor does the job
   ${ourCompany} sells, for the same buyer. Their software, their bank, lawyers or advisers, an agency
   they hire for something else, and their own competitors are not ours.
4. A question is a signal.  L14 them: "How long does onboarding usually take for a team of forty?"
   → kind "question", fact "Asked how long onboarding takes for a 40-person team".
5. Resolving what is on file.  On file: o1 Stakeholders not ready because of budget concerns.
   L3 them: "the board approved the budget, so money isn't the blocker anymore"
   → fact "Board approved the budget; money no longer a blocker", certainty "committed",
     change {"type": "resolves", "of": "o1"}.
6. Speakers the transcript did not identify ("Speaker 2", s1…). Use their ref as given. Never
   decide who they are unless the conversation says it plainly ("Hi Mara" answered by that speaker).
7. Hearsay.  L40 them: "My CFO thinks this is too expensive."  → about the CFO (or "c:<Company>"
   when unnamed), fact "CFO thinks it is too expensive, per <speaker's name>".
8. Transcription errors.  Names and numbers can be misheard. Quote exactly as transcribed; in the
   fact, use the correct spelling only when the roster makes it certain, else add "(as transcribed)".
9. Our side among ourselves (before they join, after they leave, or an internal call): what we say
   about a customer is a "mention" about them; what we agree to do is "ours" or "todo".
10. Passed on from their own calls.  L40 p1: "a prospect yesterday asked why they can't just point
   ChatGPT at their files" … L44 u1: "because you'd rebuild the same prompt every single time"
   → kind "relayed", about "p1", from "a prospect of theirs", fact "A prospect asked why they can't
   point ChatGPT at their files", answer "You'd rebuild the same prompt every time; this is already
   there". Not a "question" from p1, and not a fact about p1's own views.
11. A discussed lead's reaction to us.  L60 p1: "the guy at that 16-person firm was blown away, but
   said our website doesn't do it justice; he wants something for his CFO"
   → kind "relayed", about "p1", from "a contact at a 16-person firm", fact "A prospect was impressed
   but said the website does not do it justice; wants material for his CFO". Where that lead stands
   (wants material for the CFO) can ALSO be a "mention" about them; their reaction to us is never
   only a mention.

12. Company facts.  L5 p1: "We're about 90 people between Lyon and Turin, everyone on Callwell."
   → about "c:<their company>", fact "About 90 people in Lyon and Turin; all on Callwell", headcount 90.
   L7 p1: "I came over last spring from a payments company." → about "p1".
   L9 p1: "It's me and two CSMs right now." → about "c:<their company>", fact "CS team is three: the
   lead and two CSMs", cs_team 3.
13. Our own analysis, shown to them.  L3 u1: "By our numbers, $180k of your pipeline sat untouched
   for 30 days." → kind "ours", fact "Presented our analysis: $180k of pipeline untouched for 30
   days". It is our finding, not their pain. Only what THEY confirm, dispute or add is "learned"
   (L5 p1: "Show me those deals first" → learned, about "p1").
14. Objections passed on by someone.  L12 u1: "Sana did four demos, and three prospects worried
   about data residency." → kind "relayed", about "u1", from "prospects in Sana's demos". The
   objection is the prospects'; never an objection by Sana or by the speaker.
15. Our own roadmap.  L4 u2: "Tallyrun shipped a Slack digest; we don't have one yet."
   → a "mention" about "x:Tallyrun" (what they shipped) and "ours" for our gap or plan. A feature
   request only ever comes from a buyer or customer asking US for something.
16. A promise, not a to-do.  L25 u1: "Don't worry, the Jira sync will be live before your renewal in
   March. Tickets and status, both ways." → kind "promise", about the buyer it was made to, speaker
   "u1", fact "Promised a two-way Jira sync before their March renewal", deliverable "Jira sync:
   tickets and status, both ways", by "before your renewal in March", when the date it means.
   L27 u1: "I'll send you the field list tomorrow" → a "todo", not a promise.
17. Feedback about our product.  L2 p1: "Your dashboard takes thirty seconds to load, my managers gave up on it."
   → learned, about "p1", fact "Managers gave up on the dashboard; it takes 30 seconds to load". It is feedback about us, not
   a problem in their business.
18. Where customers came from.  L25 u1: "Of our last five wins, three came through people I know,
   Kestrel and Pinewood and Alder. Fernpoint sent us Marlow, and Tidewell found us on the trial."
   → one item per company, each a "mention" about "x:<Company>": "x:Kestrel" fact "Came in through
   our founder's own network", source {"channel": "founder_network", "via": "<the speaker's name>"};
   the same for Pinewood and Alder; "x:Marlow" source {"channel": "partner", "via": "Fernpoint"};
   "x:Tidewell" source {"channel": "inbound_trial", "via": ""}. Never one item for the whole tally.

${RULE}
HOW TO WORK
First go through the WHOLE conversation once and list every candidate moment inside
<scan>…</scan>: line ids and a few words each. Then check each candidate against the rules above
and write the items. For each thing our side said we would do, ask: is it our product or our company's
terms (a feature, an integration, a product fix, a price, a term)? Then it is a "promise". Is it our
team's own work for them this week (a template fixed, a training run)? Then it is a "todo". The scan is thrown away; only the JSON is kept.

Answer with <scan>…</scan> followed by ONLY this JSON:
{"frame": {"type": "...", "same_side": ["..."], "other_side": ["..."], "discussed": [...], "about": "...", "venture": "..."},
 "items": [{"id": "...", "kind": "...", "about": "...", "fact": "...", "context": "...",
  "quote": "...", "speaker": "...", "lines": ["L..", "L.."], "certainty": "...", "when": "...",
  "change": {...}, "answers": "...", "because": ["..."], "outcome": "...", "title": "...", "headcount": 120, "cs_team": 3, "source": {"channel": "...", "via": "..."}, "from": "...", "answer": "...", "deliverable": "...", "by": "..."}]}
Leave out any field that does not apply.

${RULE}
THIS CONVERSATION
${sourceType} · ${date}. Filed as: ${relationshipLine} (a hint; the conversation decides).
${part ? `This is part ${part.n} of ${part.of}. Items from earlier parts are listed under STILL OPEN; link to them the same way.\n` : ''}${block('PEOPLE (use their ref; never guess who someone is)', roster)}
${block('WHAT WE KNEW BEFORE (the account story, from earlier conversations)', accountStory)}
${stakeholders ? block('WHO THEY ARE (from earlier conversations)', stakeholders) : ''}
${block('STILL OPEN ON FILE (newest first)', openItems)}${promisesBlock(promises)}${knownBlock(known)}`;
  return { system, user: lines };
}

// ---------------------------------------------------------------------------------------------
// 2. INTERPRET

export function buildInterpretPrompt({ ourCompany, whatWeSell, sourceType, date, relationshipLine, frame = '', roster, accountStory, stakeholders, openItems, readItems, framework, sale, lines, aboutUs = '' }) {
  const system = `You are a senior colleague at ${ourCompany} reviewing one conversation so the rest of the team,
human and AI, understands what happened and what it means. ${ourCompany} sells: ${whatWeSell || '(not described)'}.

This conversation: ${sourceType} · ${date} · ${relationshipLine}
${whoBlock(aboutUs)}

${block('PEOPLE', roster)}
${block('THE FRAME (who is on whose side, what it is for, who was discussed)', frame)}
${block('ACCOUNT STORY SO FAR (before this conversation)', accountStory)}
${block('STAKEHOLDER CARDS', stakeholders)}
${block('STILL OPEN ON FILE', openItems)}
${block('FACTS FOUND IN THIS CONVERSATION (already checked; treat as true)', readItems)}
${sale ? block('QUALIFICATION FRAMEWORK', framework) : ''}
${RULE}
WRITE

1. memo — 150 to 300 words of plain prose, past tense, for a colleague who wasn't there.
   In this order: how the conversation went and its tone; what changed since the account story;
   what they care about and why now; who holds the power and how they relate; what was left
   unresolved; what to watch. Name people. Keep numbers. Say what was NOT discussed when it
   matters. No hype, no sales language, no bullet points.

2. reads — your interpretations, each one sentence:
     {"id": "r1", "type": "risk|opportunity|dynamic|gap|our_mistake",
      "read": "...", "confidence": "high|medium|low", "evidence": ["i3", "L41", ...]}
   Every read cites at least one fact id or line id. Prefer three strong reads over many weak
   ones. Include at least one risk when there is one. Look especially for: who is really
   championing; single-threading; a real deadline that differs from the stated one; enthusiasm
   that rose or fell against the account story; what they avoided; misalignment between their
   people; our own mistakes.

3. call
     {"momentum": "advancing|holding|slipping",
      "momentum_why": "≤25 words, citing ids",
      "next_step": {"what": "...", "owner": "<ref>", "when": "YYYY-MM-DD", "agreed": true|false,
                    "lines": ["L.."]} | null,
      "still_open": ["o2", ...],
      "covered": [...], "uncovered": [...],
      "open_questions": ["what they asked that we did not answer, with ids"]}
   A next step is "agreed" only when both sides accepted a specific action.
   "Let's stay in touch" is not a next step.${sale ? '' : '\n   This is not a sale: momentum, covered and uncovered are null.'}

4. missed — facts the Read step should have caught but did not, in the same item format as the
   facts above (with quote, speaker and lines). Check specifically for missed concrete
   numbers/volumes, dates/deadlines, pricing or trial terms, and next-step todos. Usually empty.

${RULE}
RULES
  - Facts are given; do not restate them as reads. A read says what they mean together.
  - Never invent a quote or a line id. Evidence must exist.
  - When the conversation was not a sale (a friend, a teammate, an investor), read for the
    relationship: plans, intros, what they need, what we owe them.
  - For customers, read for health: adoption, satisfaction, risk of leaving, room to expand.

Answer ONLY with JSON:
{"memo": "...", "reads": [...], "call": {...}, "missed": [...]}`;
  return { system, user: lines };
}

// ---------------------------------------------------------------------------------------------
// 3. SORT

export function buildSortPrompt({ ourCompany, whatWeSell, existingTags = [], items, themes = null, competitors = [] }) {
  const knownCompetitors = [...new Set((competitors ?? []).map(c => String(c ?? '').trim()).filter(Boolean))].slice(0, 60);
  const system = `Sort each fact into one section, add its signal if it is one, and give it a tag. You are not
deciding whether it matters; that is already decided. Answer for every fact.

${ourCompany} sells: ${whatWeSell || '(not described)'}.${knownCompetitors.length ? `\nKnown competitors on file: ${knownCompetitors.join(', ')}.` : ''}

SECTIONS
  situation (how they work today, tools, size) · goals · pains · buying (signals, budget, timing) ·
  people · competition · risks (objections, risks) · product (feature asks, usage feedback) ·
  personal · notes (anything else)
  Feedback about OUR product (a complaint, a bug, a confusing screen, a report nobody reads,
  praise) is "product", never "pains" or "situation": those are about their own business.

SIGNALS (only when the fact is one; otherwise null)
  buying_signal  {strength: asked_for_contract | agreed_price | ready_to_start | moving_forward |
                  requested_proposal | introduced_stakeholder | shared_buying_process |
                  asked_pricing | asked_implementation | asked_security | asked_integration |
                  asked_references}
  stall          {type: deferred | deprioritized | delegated_away | vague_next_step}
  pain           {impact: "...", quantified: true|false, trigger: "..." | null}
  competitor     {name, stance: evaluating | incumbent | tried_and_failed | mentioned,
                  likes: "..." | null, dislikes: "..." | null, price: "..." | null, renewal: "YYYY-MM-DD" | null}
                 A competitor does the job ${ourCompany} sells, for the same buyer. Any fact naming
                 one of the known competitors above (or another competing vendor/bundled module they
                 are using, evaluating, comparing, or switching to/from) MUST get section "competition"
                 and signal "competitor" with that vendor's name — never section "notes" with signal null.
                 Non-competing software, suppliers, advisers or own build are their situation, not a
                 competitor. A company that only USES a competitor's product, or that we might partner
                 with, is not one.
  objection      {status: open | resolved, hardness: hard | soft, answered_by: "<response id>" | null,
                  outcome: accepted | pushed_back | unclear | null}
  blocker        {status: open | resolved}
  authority      {role: economic_buyer | decision_maker | champion | blocker | technical | end_user}
  budget         {amount, currency}
                 Money they have or will spend on what ${ourCompany} sells. What they pay a tool or
                 supplier today is their situation (or that competitor's price), never a budget.
  timeline       {date, what: start | decision | renewal | deadline | other}
  risk           {severity: leaving | at_risk | friction}
  expansion      {product, stance: asked | considering | declined}
  feature_request {what: "...", blocking: true|false}
                 Only when a buyer or customer asks US to build or change something. Our own
                 roadmap, our gaps, or a feature a competitor has are never a feature_request.

CERTAINTY
  - buying_signal (other than the asked_* strengths), budget and timeline need certainty
    "committed" or "likely". For "exploring" or "hypothetical", use section "notes" and signal null.
  - Pushback on our price ("too expensive", "high end for what it is", "can't justify forty a
    month per user") is an objection, also when it comes with a question. asked_pricing is only a plain
    question about price.
  - A fact of kind "question" maps to the matching asked_* strength when there is one. Every
    question here was asked by the other side; questions inside one team were left out already.
  - A "mention" is about someone not in the room (a lead, a customer): sort it as a fact about
    THEM. "Would like to buy; price is the concern" about a lead is an objection on that lead.
  - Authority comes from what was said about a person's role, never from their title alone.

TAGS
  1–3 words a colleague understands on its own. Use one from this list when it fits:
  ${existingTags.length ? existingTags.join(' · ') : '(none yet)'}
  Otherwise write "new:<tag>".
${themes == null ? '' : `
THEMES (GET-1845)
  Give a theme to every fact you sort as a pain, objection, goal, blocker, risk or stall, feature
  ask, expansion or competitor, so it can be counted across accounts. Leave it out for every other
  fact. The catalog below is the workspace's themes, each with what belongs in it: pick the ref
  whose definition the fact fits, whatever the fact's kind; "new:<name>" only when none fits.
${THEME_GRANULARITY.split('\n').map(l => `  ${l}`).join('\n')}
  - Never make a near copy of a theme below; use its ref.
  - A competitor's theme is the competitor itself: its [competitor] ref, else "new:<its name>". A
    vague mention ("the module in our CS platform") is the competitor the account is known to use
    for that, when the facts here or the theme list name it.
  CATALOG
  ${String(themes).trim() || '(none yet)'}
`}
Answer ONLY with JSON:
[{"id": "...", "section": "...", "signal": {"type": "...", ...} | null, "tag": "..."${themes == null ? '' : ', "theme": "t3" | "new:..."'}}]`;
  return { system, user: items };
}

/** The facts as Sort reads them: the short line, its context, quote, speaker, kind and certainty. */
export function renderForSort(items, roster) {
  const who = new Map(roster.map(p => [p.ref, `${p.ref} ${p.name}${p.title ? `, ${p.title}` : ''} (${p.side})`]));
  return items.map(i => [
    `${i.id}  ${i.fact}`,
    i.context ? `    context: ${i.context}` : null,
    i.quote ? `    quote: "${i.quote}"` : null,
    `    speaker: ${who.get(i.speaker) ?? i.speaker ?? '?'} · kind: ${i.kind}${i.certainty ? ` · certainty: ${i.certainty}` : ''}`,
  ].filter(Boolean).join('\n')).join('\n\n');
}

// ---------------------------------------------------------------------------------------------
// 4. ACCOUNT

export function buildAccountPrompt({ ourCompany, accountName, date, sourceType, accountStory, stakeholders, memo, reads, call, changes, sortedItems }) {
  const system = `You keep the running understanding of one account for ${ourCompany}: ${accountName}. Rewrite it so it
reflects everything known after this conversation. Anyone, human or AI, should be able to read only
this and act well.

${block('ACCOUNT STORY BEFORE', accountStory)}
${block('STAKEHOLDER CARDS BEFORE', stakeholders)}
THIS CONVERSATION (${date}, ${sourceType})
${block('memo:', memo)}${block('reads:', reads)}${block('call:', call)}${block('changes:', changes)}${block('new facts:', sortedItems)}
${RULE}
WRITE
1. summary — at most 60 words: where it stands and the next step. Shown at the top of the account.
2. story — at most 250 words of plain prose, present tense. Where the deal or relationship stands
   now, how it got here (only the turns that matter), what they want and why now, who matters and
   where each stands, the biggest risk, and what has to happen next. Drop anything no longer true.
   Keep dates and numbers.
3. stakeholders — one card per person on THEIR side who matters (never one of us, the people marked "us"):
     {"ref": "p1", "name": "...", "title": "...",
      "role": "champion|economic_buyer|decision_maker|technical|end_user|blocker|unknown",
      "role_confidence": "high|medium|low", "cares_about": ["..."], "style": "≤12 words",
      "stance_now": "≤15 words", "trajectory": "e.g. Sep cautious → Nov proactive",
      "spoken_to_us": true|false, "availability": "e.g. out Dec 15–31" | null,
      "evidence": ["i…", "r…"]}
4. gaps — what we still don't know that matters, most important first.
5. next_best_action — {"what": "...", "who": "<our ref>", "by": "YYYY-MM-DD", "why": "≤30 words, citing reads or items"}

Answer ONLY with JSON:
{"summary": "...", "story": "...", "stakeholders": [...], "gaps": [...], "next_best_action": {...}}`;
  return { system, user: 'Rewrite the account understanding now.' };
}
