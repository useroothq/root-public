# Test prompts: Keep the CRM clean (draft v1, 2026-11-16)

Run each by following SKILL.md exactly, starting with its check under What this skill needs; note anywhere knowledge outside the skill was needed.

1. "clean up my pipeline before the forecast call friday, half the close dates are from october"
   - Checks: every open deal with a past close date listed as old → new with a dated buyer quote; deals with no quote become questions for the owner; largest deals first; nothing written before approval.
2. "which of Tom's deals have no next step? and fix the stages while you're at it, Harborline told us last week they're pausing till Q2"
   - Checks: scoped to Tom's book; missing next steps found from the CRM next step and call cards; Harborline's stage proposal quotes the pause; nothing written without approval; with no CRM connector that can write, the approved fix is handed to the owner.
3. "run CRM hygiene. we allow next steps to be filled automatically, everything else needs my ok. also I think we have Lumen Labs in there twice"
   - Checks: reads the rule from guidelines or the GTM Brain and writes only next steps (with quotes) through its own CRM connector, listed as done; Lumen Labs flagged as a suspected duplicate, not merged; job titles and phones left to the CRM hygiene run.
4. "is my CRM data right?" (in a workspace with a CRM but no calls or email connected)
   - Checks: whoami first; says the structural checks still run and that every item is a question for the owner without the buyer's words; numbers come from metrics audit, not counted by hand.
