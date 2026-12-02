// The relationship read's test calls (GET-1147): one or more per group, invented people and
// companies only (Harborline, Fernpoint, the Lumen world, .example domains). Each says who the
// people from outside are, who is on our team, the words, and the group each outsider must get.
// `accept` lists every group a case may fairly get for a person; the first is the expected one.
// `items` names what a workspace put on a group in Settings › Extraction.

export const RELATIONSHIP_CASES = [
  {
    id: 'investor-update',
    title: 'Monthly check-in',
    ourTeam: ['Ren'],
    people: [{ name: 'Mira Holt', company: 'Fernpoint Ventures', email: 'mira@fernpoint.example', accept: ['investor'] }],
    text: `Mira Holt: How did October go? Last update you were at eleven paying teams.
Ren: Fourteen now, and churn is still zero.
Mira Holt: Good. Before the next round I'd like to see a first GTM hire. I can connect you with two CROs in our portfolio.
Ren: That would help. I'll send the metrics deck by Friday.
Mira Holt: And keep the reserves conversation for January.`,
  },
  {
    id: 'friend-turns-to-business',
    title: 'Dinner?',
    ourTeam: ['Ren'],
    people: [{ name: 'Rita Roster', email: 'rita.roster@gmail.example', accept: ['friend', 'network'] }],
    text: `Rita Roster: Okay so the Lisbon flat is finally sorted, we move in March.
Ren: Amazing, the kids must be excited.
Rita Roster: They are. Oh, and I start at Brindle in January, head of design.
Ren: Congrats! If Brindle ever needs something like Root, tell me.
Rita Roster: Ha, sure. Dinner on Thursday?`,
  },
  {
    id: 'network-intro',
    title: 'Coffee',
    ourTeam: ['Ren'],
    people: [{ name: 'Theo Marsh', company: 'Lumen Studio', email: 'theo@lumenstudio.example', accept: ['network'] }],
    text: `Theo Marsh: Good to see you again, it's been since the old agency days.
Ren: Too long. How is the studio?
Theo Marsh: Busy. Listen, Harborline's head of sales is looking at tools like yours, I can intro you.
Ren: Please do. Anything I can help with?
Theo Marsh: I'm repricing my retainer, would love your view on that.`,
  },
  {
    id: 'prospect-casual',
    title: 'Quick chat',
    ourTeam: ['Ren'],
    people: [{ name: 'Dana Whitfield', company: 'Harborline', email: 'dana@harborline.example', accept: ['prospect'] }],
    text: `Dana Whitfield: Haha yes, the weather has been wild. Anyway.
Dana Whitfield: My reps never write CRM notes after calls, and our forecast is guesswork.
Ren: That's what we fix: the notes write themselves from the call.
Dana Whitfield: What would it cost for twelve seats? Budget closes in Q1.
Ren: I'll send pricing today.`,
  },
  {
    id: 'prospect-with-cofounder-decision',
    title: 'Harborline demo',
    ourTeam: ['Ren', 'Ilan'],
    people: [{ name: 'Dana Whitfield', company: 'Harborline', email: 'dana@harborline.example', accept: ['prospect'] }],
    text: `Dana Whitfield: Can you show me how the follow-up drafts work?
Ilan: Sure, here's one from yesterday's call.
Dana Whitfield: Nice. We'd need SSO before security approves.
Ren: Ilan, let's just offer the pilot free for the first month.
Ilan: Agreed, and I'll own the SSO question.
Dana Whitfield: Then send me the pilot terms.`,
  },
  {
    id: 'customer-review',
    title: 'Quarterly review',
    ourTeam: ['Ren'],
    people: [{ name: 'Sam Okafor', company: 'Fernway', email: 'sam@fernway.example', accept: ['customer'] }],
    text: `Sam Okafor: Nine of our twelve reps use it daily since we went live in August.
Ren: Great. Any friction?
Sam Okafor: The weekly report is slow. And we want to add the CS team at renewal.
Ren: I'll look at the report speed this week.`,
  },
  {
    id: 'candidate-interview',
    title: 'Founding AE interview',
    ourTeam: ['Ren'],
    people: [{ name: 'Jonas Pell', email: 'jonas.pell@gmail.example', accept: ['candidate'] }],
    text: `Ren: Thanks for coming in. Walk me through your last role.
Jonas Pell: I was the second AE at a seed startup, took it from zero to 1.2M ARR.
Ren: Why leave?
Jonas Pell: I want to be the first one. I have another offer, I'd need to decide by the 20th.`,
  },
  {
    id: 'cofounder-on-gmail',
    title: 'Sync',
    ourTeam: ['Ren'],
    people: [{ name: 'Ilan', email: 'ilan.personal@gmail.example', accept: ['teammate'] }],
    text: `Ilan: For our launch I'll finish the website copy today.
Ren: Good. I'll handle the investor update for our round.
Ilan: Let's also decide our pricing page this week, our customers keep asking.`,
  },
  {
    id: 'other-business',
    title: 'Cobalt Fen weekly',
    ourTeam: ['Ren'],
    items: { other_business: ['Cobalt Fen'] },
    people: [{ name: 'Eyvind Sorr', company: 'Cobalt Fen', email: 'eyvind@cobaltfen.example', accept: ['other_business'] }],
    text: `Eyvind Sorr: Cobalt Fen pipeline: two London funds want the PE OS demo next week.
Ren: I'll prep the Cobalt Fen deck and our pricing for funds.
Eyvind Sorr: And we should hire a second engineer for Cobalt Fen before Christmas.`,
  },
  {
    id: 'partner-reseller',
    title: 'Partnership',
    ourTeam: ['Ren'],
    people: [{ name: 'Lena Brook', company: 'Quillfield', email: 'lena@quillfield.example', accept: ['partner'] }],
    text: `Lena Brook: We run RevOps for about forty clients on HubSpot and want to resell you.
Ren: Great. What do you need from us?
Lena Brook: A sandbox and a partner price list before January.`,
  },
  {
    id: 'vendor-pitch',
    title: 'Intro call',
    ourTeam: ['Ren'],
    people: [{ name: 'Oren Vale', company: 'Packwell Data', email: 'oren@packwell.example', accept: ['vendor'] }],
    text: `Oren Vale: Packwell gives you verified emails for any prospect list. For your team size it's 400 a month.
Ren: We might need it for outbound. Do you have a trial?
Oren Vale: Two weeks free, I'll send the contract.`,
  },
  {
    id: 'mixed-room',
    title: 'Intro: Harborline x Fernpoint',
    ourTeam: ['Ren'],
    people: [
      { name: 'Dana Whitfield', company: 'Harborline', email: 'dana@harborline.example', accept: ['prospect'] },
      { name: 'Mira Holt', company: 'Fernpoint Ventures', email: 'mira@fernpoint.example', accept: ['investor', 'network'] },
    ],
    text: `Mira Holt: Dana, Ren is the founder I mentioned, we invested in his seed.
Dana Whitfield: Nice. Ren, our reps skip CRM notes. What does it cost for twelve seats?
Ren: I'll send pricing today. Mira, thanks for the intro.
Mira Holt: Of course. Ping me after.`,
  },
];
