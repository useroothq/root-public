# ICP layout (for brain/icp/core.md)

The ICP is one markdown document in this shape, proposed into brain/icp/core.md. The scoring model reads these headings, so keep them
exactly. Write each section from the analysis, with counts where they help.

```
# ICP: <one line, the single definition every lead is scored against>

<One short paragraph: who this market is and why it is one score across every product and motion.>

## The buyer

<4 to 8 sentences about the human, not the checkbox: who they are (role, seniority, kind of company),
their world (what they do all day, the systems they live in, who they answer to), their pain (the
friction that puts them in market), how they buy (what they value, where they show up), and why they buy
us (what changes for them).>

## Who is a fit (inclusion, highest first)

- **<segment>** (<0-100>). <why, with the evidence in counts>.
- **<firmographic envelope: industry and size band>** (<0-100>). <why>.

## Who is NOT a fit (hard disqualifiers)

- **<disqualifier>:** <what it means and the evidence>. Any one of these caps a lead below Not a fit.

## Trigger signals (reach out now)

<The when, not the who: friction, hiring, momentum, stack change, posted intent, each in this market's
terms. These feed the intent score, separate from fit.>

## Anchors

- **Fit:** <Company, why>.
- **Not a fit:** <Company or type, why>.

<!-- root:icp start -->
<!-- root:icp end -->
```

## How to set the anchor scores

- The sweet spot (best win rate with real volume) sits at 85 to 95.
- Segments that win but slower or smaller: 65 to 80.
- Workable but weak: 45 to 60. Below 45 is not worth listing as a fit segment; put it in disqualifiers if
  it is decisive, or leave it out.
- Don't give two segments the same score unless the data really can't separate them.

## Disqualifiers

Only decisive ones: a trait where wins are close to zero, or the deep-dive shows the loss is permanent
(compliance blocker, wrong use case, no budget by structure). A trait that only lowers the odds is a
lower segment score, not a disqualifier.

## Keep the learned block

If the current ICP has `<!-- root:icp start -->` … `<!-- root:icp end -->`, carry that block over
unchanged at the end. Root rewrites it from closed-deal outcomes.
