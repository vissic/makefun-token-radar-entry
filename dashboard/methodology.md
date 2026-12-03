# Token Radar — model card

What this dashboard is: a token launch radar. It reads the sealed DefiLlama snapshot (758
protocols at or above $5M of TVL, fetched 2026-11-14), finds every protocol that records no
token and is not a wrapped, staked or bridged product of one that trades, and ranks 178 of them
by an implied launch value it states in the open, each with a costed farm plan. The whole
watchlist (40 protocols) is covered; 138 further rows are the early ones below the $50M floor
the radar exists to catch.

## The implied value, in one line

```
implied_value_usd = tvl^0.72 x e^intercept_cat x growth_mult x maturity_mult
```

- `intercept_cat` is the median of `ln(mcap) - 0.72 x ln(tvl)` across the snapshot's own
  live-token protocols of the same category, shrunk toward the global median with a prior of
  four phantom peers. No live peer in the category: the global intercept. Versioned child pools
  are excluded from the calibration because their market cap belongs to the parent family.
- `0.72` is the slope of `ln(mcap)` on `ln(tvl)` fitted across the snapshot's live-token
  protocols (the runtime refit on this snapshot: 0.72, R^2 0.51 over 100 winsorized points).
  Value grows with TVL but sub-linearly, so small protocols carry a larger ratio than large
  ones — as the peer market actually prices them.
- `growth_mult` is momentum measured against the tide: the snapshot-wide median seven-day TVL
  change (-8.23% here, a falling market). Excess over the tide is clamped to [-80, +100] points
  and applied at half weight. Holding flat in a falling market is outperformance.
- `maturity_mult` is how long the protocol has run with no token: a ramp from 0.55 to 1.0 over
  the first 540 days, a plateau to day 1095, then a 30% fade over the next three years.
  Unrecorded age reads as 400 days.
- The final ratio of implied value to TVL is bounded to [0.5%, 300%], the range the peer
  market itself sustains.

## The phantom children

The watchlist is computed with DefiLlama's parent-protocol record, which the snapshot's ten
fields do not carry. So any protocol at or above the floor that passes every visible watchlist
rule yet is absent from the watchlist must carry a parent the file cannot show — a child
product, and a child never launches the token its parent would. This inference removes 20 such
protocols (several with hundreds of millions of TVL) that a naive radar would rank near the
top. Below the floor the same inference is impossible, so the visible rules decide, uniformly.

## The farm layer

Rank answers what the token would be worth; the farm grade answers what one farmed $1,000
expects to yield: implied value x 8% airdrop share x the share of TVL $1,000 commands, weighted
by a launch likelihood read from the protocol's age and its momentum evidence. Every farm plan
is generated from the protocol's own category, chains, size and age — the position, the gas
class of its chain, the weekly cadence, the hold window, and the operational rules (dedicated
wallet, unbroken exposure, claims only through official channels, a planned exit).

## The honest labels

A protocol on the board *records* no token — a statement about DefiLlama's record, never about
the world. Implied values are the model's own claims, not prices and not predictions. The board
is a pure function of the snapshot's bytes: same input, same output, every run.
