// Token Radar's model: one snapshot of the protocol universe in, one ranked board out.
//
// Everything in this file is derived from the snapshot's own ten fields per protocol. No protocol
// name is ever special-cased: one function scores every row, and the only lists of names anywhere
// are the exclusion rules the input README itself defines (version markers, exchange prefixes and
// the wrapped/staked/staking word rule), applied uniformly.
//
// The implied value model, stated in full (the dashboard carries the same text):
//
//   implied_value_usd = tvl_usd^BETA x exp(intercept_cat) x growth_mult x maturity_mult
//
//   intercept_cat : the median of ln(mcap) - BETA x ln(tvl) over the snapshot's live-token
//                   protocols of the same category (versioned child pools excluded, since their
//                   market cap belongs to the parent family), shrunk toward the global median
//                   intercept with a prior of SHRINK_PEERS phantom peers. A category with no
//                   live peers takes the global intercept.
//   BETA          : the slope of ln(mcap) on ln(tvl) across the snapshot's live-token protocols
//                   with mcap/tvl inside [2%, 300%] (the range the peer market sustains; outside
//                   it the ratio is an artifact of a tiny denominator). Fitted at 0.72 on this
//                   snapshot and refitted at runtime as a consistency check.
//   growth_mult   : 1 + GROWTH_WEIGHT x clamp(change_7d - tide, -80, +100) / 100, where tide is
//                   the median seven-day change across every protocol in the snapshot. Momentum
//                   is measured against the market's own tide: in a week when the whole index
//                   shed 8%, holding flat is outperformance.
//   maturity_mult : how long the protocol has run with no token. Ramps 0.55 -> 1.0 over the
//                   first 540 days (survival is evidence), holds to day 1095, then fades 30%
//                   over the next three years (a protocol still tokenless after six years is
//                   unlikely to launch one). Unknown age reads as 400 days.
//
// The board covers the watchlist (the floor, never the ceiling) and every pre-token protocol
// below it that passes the same visible rules, minus the phantom children: protocols at or above
// the floor that pass every visible rule yet are absent from the watchlist. The watchlist is
// computed with DefiLlama's parentProtocol record, which the snapshot does not carry, so such an
// absence is proof of a parent the file cannot show: a child product never launches the token,
// its parent does. Below the floor the same inference is impossible, so the visible rules decide.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

// ---------------------------------------------------------------- the model constants

export interface ModelConstants {
  beta: number;
  shrink_peers: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_ramp_days: number;
  maturity_plateau_days: number;
  maturity_fade_days: number;
  maturity_floor: number;
  maturity_fade_depth: number;
  unknown_age_days: number;
  ratio_floor: number;
  ratio_cap: number;
  airdrop_fraction: number;
  farm_capital_usd: number;
}

export const MODEL: ModelConstants = {
  beta: 0.72,
  shrink_peers: 4,
  growth_weight: 0.5,
  growth_floor: -80,
  growth_cap: 100,
  maturity_ramp_days: 540,
  maturity_plateau_days: 1095,
  maturity_fade_days: 1095,
  maturity_floor: 0.55,
  maturity_fade_depth: 0.3,
  unknown_age_days: 400,
  ratio_floor: 0.005,
  ratio_cap: 3.0,
  airdrop_fraction: 0.08,
  farm_capital_usd: 1000,
};

export const MODEL_VERSION = 'radar-2';

// ---------------------------------------------------------------- small helpers

const DAY_MS = 86_400_000;

export function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x));
}

export function median(xs: number[]): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Whole days from `listedAt` to `asOf`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

// ---------------------------------------------------------------- the snapshot's own rules

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
/** The exchange prefixes the watchlist rule excludes. */
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
/** The categories the watchlist rule excludes: wrapped, staked or bridged products. */
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
/** The wrapped/staked/staking whole-word rule. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Whether a protocol passes every visible watchlist rule: pre-token, not in an excluded category,
 * no version marker, no wrapped/staked/staking word, no exchange prefix. Visible, because
 * parentProtocol is not one of the snapshot's ten fields and cannot be read here.
 */
export function passesVisibleRules(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (EXCHANGES.some((e) => p.name.startsWith(e))) return false;
  return true;
}

/**
 * Whether a protocol is a phantom child: at or above the floor, passing every visible rule, yet
 * absent from the watchlist. Since the watchlist is the visible rules plus the invisible
 * parentProtocol check, such a protocol must carry a parent in DefiLlama's record. A child
 * product's token, if one ever exists, is the parent's: the child itself is not a launch.
 */
export function isPhantomChild(p: SnapshotProtocol, snapshot: Snapshot): boolean {
  return p.tvl_usd >= snapshot.floor_usd && passesVisibleRules(p) && !snapshot.watchlist.includes(p.slug);
}

// ---------------------------------------------------------------- the calibration

/** One category's calibration row: what the live-token peers say a token is worth per TVL. */
export interface CalibrationRow {
  category: string;
  peers: number;
  intercept: number;
  median_intercept: number;
  global_intercept: number;
  eff_ratio_100m: number;
  peer_names: string[];
  peer_ratios: number[];
}

export interface Calibration {
  beta: number;
  beta_fitted: number;
  tide: number;
  global_intercept: number;
  peers_total: number;
  rows: CalibrationRow[];
}

/**
 * Fit the power law's slope on the snapshot's live-token protocols, winsorized to the ratio
 * range the peer market sustains. Returned for the dashboard's derivation display; the model
 * itself runs on the stated constant so the board is stable against small sample noise.
 */
export function fitBeta(protocols: SnapshotProtocol[]): { beta: number; n: number; r2: number } {
  const pts = protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && !VERSIONED.test(p.name) && p.mcap_usd / p.tvl_usd >= 0.02 && p.mcap_usd / p.tvl_usd <= 3.0,
  );
  const xs = pts.map((p) => Math.log(p.tvl_usd));
  const ys = pts.map((p) => Math.log(p.mcap_usd!));
  const n = xs.length;
  if (n < 8) return { beta: MODEL.beta, n, r2: 0 };
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let sst = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) ** 2;
    sst += (ys[i]! - my) ** 2;
  }
  if (sxx === 0) return { beta: MODEL.beta, n, r2: 0 };
  const beta = sxy / sxx;
  let ssr = 0;
  for (let i = 0; i < n; i++) {
    const pred = my - beta * mx + beta * xs[i]!;
    ssr += (ys[i]! - pred) ** 2;
  }
  return { beta, n, r2: sst === 0 ? 0 : 1 - ssr / sst };
}

/**
 * Derive the whole calibration from the snapshot: the tide, the global intercept, and every
 * category's shrunk intercept with the peers behind it. Pure function of the snapshot's bytes.
 */
export function calibrate(snapshot: Snapshot, model: ModelConstants = MODEL): Calibration {
  const live = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && !VERSIONED.test(p.name));
  const byCat = new Map<string, { y: number; name: string; ratio: number }[]>();
  const allY: number[] = [];
  for (const p of live) {
    const y = Math.log(p.mcap_usd!) - model.beta * Math.log(p.tvl_usd);
    const key = p.category ?? '';
    if (!byCat.has(key)) byCat.set(key, []);
    byCat.get(key)!.push({ y, name: p.name, ratio: p.mcap_usd! / p.tvl_usd });
    allY.push(y);
  }
  const globalIntercept = median(allY);
  const tide = median(snapshot.protocols.filter((p) => p.change_7d !== null).map((p) => p.change_7d!));
  const rows: CalibrationRow[] = [];
  for (const [category, entries] of byCat) {
    const ys = entries.map((e) => e.y);
    const med = median(ys);
    const n = ys.length;
    const shrunk = (n * med + model.shrink_peers * globalIntercept) / (n + model.shrink_peers);
    rows.push({
      category,
      peers: n,
      intercept: shrunk,
      median_intercept: med,
      global_intercept: globalIntercept,
      eff_ratio_100m: Math.exp(shrunk) * Math.pow(100_000_000, model.beta - 1),
      peer_names: entries
        .slice()
        .sort((a, b) => b.ratio - a.ratio)
        .slice(0, 6)
        .map((e) => e.name),
      peer_ratios: entries.map((e) => e.ratio),
    });
  }
  rows.sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));
  const fitted = fitBeta(snapshot.protocols);
  return { beta: model.beta, beta_fitted: fitted.beta, tide, global_intercept: globalIntercept, peers_total: live.length, rows };
}

/** The intercept one category scores under, shrinking toward the global median by the peer count. */
export function interceptFor(category: string | null, cal: Calibration, model: ModelConstants = MODEL): { intercept: number; peers: number } {
  const key = category ?? '';
  const row = cal.rows.find((r) => r.category === key);
  if (row === undefined) return { intercept: cal.global_intercept, peers: 0 };
  return { intercept: row.intercept, peers: row.peers };
}

// ---------------------------------------------------------------- the multipliers

/** Momentum against the tide: excess seven-day growth, clamped, at half weight. */
export function growthMultiplier(change7d: number | null, tide: number, model: ModelConstants = MODEL): { mult: number; excess: number } {
  const chg = change7d === null ? tide : change7d;
  const excess = clamp(chg - tide, model.growth_floor, model.growth_cap);
  return { mult: 1 + (excess / 100) * model.growth_weight, excess };
}

/** How long the protocol has run with no token: a ramp up, a plateau, then a slow fade. */
export function maturityMultiplier(age: number | null, model: ModelConstants = MODEL): number {
  const a = age === null ? model.unknown_age_days : age;
  if (a < model.maturity_ramp_days) {
    return model.maturity_floor + (1 - model.maturity_floor) * Math.pow(a / model.maturity_ramp_days, 0.8);
  }
  if (a <= model.maturity_plateau_days) return 1;
  const over = Math.min(1, (a - model.maturity_plateau_days) / model.maturity_fade_days);
  return 1 - model.maturity_fade_depth * over;
}

/**
 * The launch-likelihood prior from the protocol's age, plus the momentum evidence: a strong
 * excess inflow in a falling market is the fingerprint of a live points program. Used by the
 * farm layer, never by the implied value.
 */
export function launchLikelihood(age: number | null, excess: number): number {
  const a = age === null ? 400 : age;
  let base: number;
  if (a < 90) base = 0.16;
  else if (a < 365) base = 0.3;
  else if (a < 730) base = 0.44;
  else if (a < 1460) base = 0.38;
  else base = 0.2;
  let adj = 0;
  if (excess > 50) adj += 0.12;
  else if (excess > 20) adj += 0.08;
  else if (excess < -30) adj -= 0.06;
  return clamp(base + adj, 0.05, 0.75);
}

// ---------------------------------------------------------------- rows and the board

export interface RiskFlag {
  id: string;
  label: string;
  detail: string;
  severity: 'info' | 'watch' | 'high';
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  token_status: 'pre-token';
  on_watchlist: boolean;
  early_below_floor: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    beta: number;
    category_intercept: number;
    peer_count: number;
    base_usd: number;
    excess_7d: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    eff_ratio: number;
  };
  farm: {
    launch_likelihood: number;
    ev_per_1000_usd: number;
    score: number;
    grade: string;
  };
  risk_flags: RiskFlag[];
  farm_steps: string[];
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** The implied value one protocol scores under the calibration. */
export function impliedValue(p: SnapshotProtocol, cal: Calibration, asOf: string, model: ModelConstants = MODEL): {
  implied: number;
  base: number;
  effRatio: number;
  growthMult: number;
  excess: number;
  maturityMult: number;
  peers: number;
  intercept: number;
  age: number | null;
} {
  const age = ageDays(asOf, p.listed_at);
  const { intercept, peers } = interceptFor(p.category, cal, model);
  const base = Math.exp(intercept) * Math.pow(p.tvl_usd, model.beta);
  const { mult: growthMult, excess } = growthMultiplier(p.change_7d, cal.tide, model);
  const maturityMult = maturityMultiplier(age, model);
  let implied = base * growthMult * maturityMult;
  // The sanity bound: the peer market never sustains a ratio outside [0.5%, 300%] of TVL.
  const ratio = implied / p.tvl_usd;
  if (ratio > model.ratio_cap) implied = p.tvl_usd * model.ratio_cap;
  if (ratio < model.ratio_floor) implied = p.tvl_usd * model.ratio_floor;
  return {
    implied: Math.max(1, Math.round(implied)),
    base,
    effRatio: implied / p.tvl_usd,
    growthMult,
    excess,
    maturityMult,
    peers,
    intercept,
    age,
  };
}

/** The risk flags one protocol carries, each derived from its own record. */
export function riskFlags(p: SnapshotProtocol, age: number | null, excess: number): RiskFlag[] {
  const flags: RiskFlag[] = [];
  if (age !== null && age < 120) {
    flags.push({
      id: 'young',
      label: 'young deployment',
      detail: `Tracked for ${age} days only: the contracts are the least battle-tested on the board. Cap exposure and prefer a dedicated wallet.`,
      severity: 'high',
    });
  }
  if (age === null) {
    flags.push({
      id: 'unknown-age',
      label: 'age unrecorded',
      detail: 'DefiLlama records no listing date, so the maturity input is the 400-day default: the model knows less about this row than its neighbours.',
      severity: 'watch',
    });
  }
  if (p.tvl_usd < 15_000_000) {
    flags.push({
      id: 'small-tvl',
      label: 'thin TVL',
      detail: 'Under $15M of value locked: a small exploit or a withdrawal wave can break the protocol, and the token, if one comes, will trade thin.',
      severity: 'high',
    });
  }
  if (p.chains.length <= 1) {
    flags.push({
      id: 'single-chain',
      label: 'single chain',
      detail: `Every dollar sits on ${p.chains[0] ?? 'one chain'}: a chain-level incident or a dying ecosystem takes the whole position with it.`,
      severity: 'watch',
    });
  }
  if (excess < -25) {
    flags.push({
      id: 'capital-flight',
      label: 'capital flight',
      detail: `Seven-day momentum is ${excess.toFixed(1)} points against the tide: depositors are leaving faster than the market. A shrinking base means less for the token to capture.`,
      severity: 'watch',
    });
  }
  if (excess > 60) {
    flags.push({
      id: 'crowded',
      label: 'crowded trade',
      detail: `Momentum is +${excess.toFixed(1)} points against the tide: farmers are piling in and the airdrop, if one comes, is split across fast-growing capital.`,
      severity: 'info',
    });
  }
  if (p.category === 'Stablecoin Wrapper' || p.category === 'Dual-Token Stablecoin') {
    flags.push({
      id: 'wrapper-adjacent',
      label: 'wrapper-adjacent',
      detail: 'The category sits close to the wrapped products the watchlist excludes: read the protocol as the issuer of its own asset, not as a wrapper of another.',
      severity: 'watch',
    });
  }
  if (p.category === null) {
    flags.push({
      id: 'no-category',
      label: 'uncategorised',
      detail: 'DefiLlama records no category: the model prices this row off the global peer intercept, the least specific calibration there is.',
      severity: 'watch',
    });
  }
  return flags;
}

// ---------------------------------------------------------------- the farm plans

interface ChainClass {
  cls: 'ethereum' | 'l2' | 'solana' | 'bitcoin' | 'cosmos' | 'cheap';
  gasIn: string;
  gasOut: string;
}

/** Gas costs by chain class, stated as the ranges a farmer actually pays. */
function chainClass(chain: string): ChainClass {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { cls: 'ethereum', gasIn: '$4-12', gasOut: '$4-12' };
  if (['arbitrum', 'optimism', 'base', 'polygon', 'unichain', 'linea', 'scroll', 'blast', 'sonic', 'ink', 'megaeth', 'monad', 'plasma'].some((x) => c.includes(x))) {
    return { cls: 'l2', gasIn: '$0.10-0.60', gasOut: '$0.10-0.60' };
  }
  if (c.includes('solana')) return { cls: 'solana', gasIn: 'under $0.02', gasOut: 'under $0.02' };
  if (c.includes('bitcoin') || c.includes('lightning')) return { cls: 'bitcoin', gasIn: '$1-5 on-chain or a few cents on Lightning', gasOut: '$1-5 on-chain or a few cents on Lightning' };
  if (c.includes('binance') || c.includes('bsc')) return { cls: 'cheap', gasIn: '$0.10-0.30', gasOut: '$0.10-0.30' };
  return { cls: 'cheap', gasIn: '$0.05-0.50', gasOut: '$0.05-0.50' };
}

/** Capital sizing: enough to be a real position, scaled to what the protocol's deposits look like. */
export function capitalFor(tvl: number): number {
  if (tvl >= 2_000_000_000) return 1000;
  if (tvl >= 500_000_000) return 750;
  if (tvl >= 100_000_000) return 500;
  if (tvl >= 25_000_000) return 250;
  return 150;
}

/** The position's hold window: younger protocols need longer coverage to catch their snapshot. */
export function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 75;
  if (age < 365) return 60;
  return 45;
}

/** The category playbook's core position step, in words a farmer follows. */
export function coreAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('risk curator')) return `Deposit $${capital} of USDC into ${name}'s flagship curated vault on ${chain} (its largest by assets), the vault a lender would pick anyway, and keep the shares in the farming wallet`;
  if (c.includes('capital allocator') || c.includes('curator')) return `Deposit $${capital} of USDC into ${name}'s largest allocation vault on ${chain} and keep the vault shares in the farming wallet`;
  if (c.includes('lend') || c.includes('uncollateralized')) return `Supply $${capital} of USDC in ${name}'s main market on ${chain}, then borrow 25-30% of it back in the same asset and redeposit: a small leveraged position that reads as a real user`;
  if (c === 'cdp' || c.includes('cdp')) return `Deposit $${capital} of a blue-chip collateral in ${name} on ${chain} and mint about 30% of it in the protocol's stable asset, keeping the collateral ratio above 250%`;
  if (c.includes('dex') || c === 'farm' || c.includes('leveraged farm')) return `Provide $${capital} of liquidity in ${name}'s deepest pool on ${chain} (the pair with the most volume, usually a stable or the chain's blue-chip), wide enough not to need daily management`;
  if (c.includes('derivatives') || c.includes('perpetual') || c.includes('option') || c.includes('interest rate')) return `Deposit $${capital} of USDC as margin on ${name} (${chain}) and hold a small delta-neutral position: long and short the same size across two wallets is a waste, so instead open one small position and hedge it on a liquid venue`;
  if (c.includes('yield aggreg') || c.includes('yield') || c.includes('indexes')) return `Deposit $${capital} into ${name}'s highest-TVL vault or index on ${chain} and let it compound`;
  if (c.includes('basis trading')) return `Deposit $${capital} of USDC into ${name}'s delta-neutral basis vault on ${chain}: the yield is funding plus the token expectation, and the position carries no directional exposure`;
  if (c.includes('rwa')) return `Subscribe or mint $${capital} of ${name}'s yield asset on ${chain} (some real-world-asset protocols ask for a light KYC step; budget ten minutes for it) and hold the asset in the farming wallet`;
  if (c === 'chain') return `Bridge $${capital} of the chain's gas asset to ${name}, then use it across two or three of the chain's own flagship apps: chains reward broad usage of their ecosystem, not one deposit`;
  if (c.includes('staking pool') || c.includes('restaking')) return `Stake or restake $${capital} of the chain's asset through ${name} on ${chain} and keep the receipt position in the farming wallet`;
  if (c.includes('prediction')) return `Fund $${capital} on ${name} and take three or four small positions across different markets rather than one large one, so the account reads as a real trader`;
  if (c.includes('payment')) return `Run $${capital} of volume through ${name}: open or fund a channel or payment position and route a few small payments, since the network rewards liquidity and real usage`;
  if (c.includes('stablecoin') || c.includes('stable') || c.includes('wrapper')) return `Mint $${capital} of the protocol's stable asset directly through ${name} on ${chain} (minting, not buying, is what the issuer sees) and hold or LP it`;
  if (c.includes('insurance')) return `Buy $${capital} of cover or deposit into the cover pool on ${name} (${chain}) and keep the position through the window`;
  if (c.includes('privacy')) return `Move $${capital} through ${name} on ${chain} in two or three transactions over a week: privacy protocols weight usage over time, not a single deposit`;
  if (c.includes('governance incentives')) return `Deposit $${capital} of vote-escrowed or gauge-eligible assets through ${name} on ${chain} and vote in one gauge round`;
  if (c.includes('cedefi') || c.includes('otc')) return `Deposit $${capital} of USDC with ${name} on ${chain} and leave it through the window; CeDeFi products measure balances, not transactions`;
  if (c.includes('anchor btc') || c.includes('decentralized btc') || c.includes('btc')) return `Deposit $${capital} of BTC or the chain's BTC representation into ${name} on ${chain} and hold the position`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open`;
}

/** The recurring weekly action, matched to the position the core step opened. */
function weeklyAction(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c === 'cdp' || c.includes('cdp')) return 'check the health factor once a week and top up or repay $20-50 so it never drifts toward liquidation, and add one small supply or repay transaction so every week shows activity';
  if (c.includes('dex') || c === 'farm') return 'make one small swap ($20-50) through the pool each week and compound or re-stake the fees the position earns';
  if (c.includes('derivatives') || c.includes('option')) return 'adjust the hedge once a week (a $20-50 trade) so the position stays near delta-neutral and the account keeps trading';
  if (c.includes('chain')) return 'use one more of the chain\'s apps each week and keep a small balance moving; breadth across the ecosystem is what counts';
  if (c.includes('prediction')) return 'take or close one small position a week in a different market';
  if (c.includes('rwa') || c.includes('cedefi')) return 'check the position weekly; balance-based products need no transactions, just unbroken exposure';
  return 'make one qualifying interaction each week (a small deposit, a swap, a claim-and-restake) so no week is empty';
}

/**
 * A protocol's farm plan: seven steps, each concrete about the action, its cost and its time.
 * Derived from the protocol's own record (category, chains, TVL, age, risk flags), never from
 * a list of names. The first chain named is the execution venue; the others are fallbacks.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, flags: RiskFlag[]): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const cc = chainClass(chain);
  const capital = capitalFor(p.tvl_usd);
  const hold = holdDaysFor(age);
  const gasWeekly = cc.cls === 'ethereum' ? '$3-8' : cc.cls === 'solana' ? 'under $0.10' : '$0.20-1.50';
  const action = coreAction(p, capital, chain);
  const weekly = weeklyAction(p);
  const young = flags.some((f) => f.id === 'young' || f.id === 'small-tvl');
  const steps: string[] = [
    `Set up a dedicated farming wallet (never your main vault), write the seed phrase down offline and fund it with $${capital + 50} so the position plus gas is covered. Cost: nothing but 15 minutes of setup. Time: 15 minutes.`,
    `Bridge or withdraw the funds to ${chain}: an exchange withdrawal to the right network is the cheap path, a canonical bridge the fallback. Cost: ${cc.gasIn} of gas plus any exchange withdrawal fee, about $2-10 in all. Time: 10-30 minutes including confirmations.`,
    `${action}. Cost: the $${capital} position itself plus ${cc.gasIn} of gas for the approval and the deposit. Time: 20-30 minutes including reading the protocol's own docs once.`,
    `Keep the position open and ${weekly}. Cost: about ${gasWeekly} of gas a week. Time: 10 minutes a week, in one fixed slot so the cadence never slips.`,
    `Hold for at least ${hold} days: most snapshot systems reward unbroken exposure across their own epochs, and a position that arrives and leaves inside one week is the fingerprint of a farmer they filter out. Cost: the capital stays deployed. Time: ${hold} days.`,
    `Watch the protocol's own announcements, blog or dashboard for a points or rewards programme and register the wallet the moment one opens; never sign a claim transaction from a link a stranger posts, the real portal is linked from the protocol's own channels. Cost: nothing, and never pay to claim. Time: 5 minutes a week.`,
    `Keep a farm log of the wallet, the dates, the transactions and the position size, and plan the exit: after any airdrop lands, unwind the position in two or three steps rather than one, since a thin token dumps hardest in the first hour. Cost: ${cc.gasOut} of gas to exit. Time: 30 minutes at the end.`,
  ];
  if (young) {
    steps.splice(
      1,
      0,
      `Size down for risk: this row carries a young-or-thin flag, so treat $${capital} as the ceiling, not the target, and never deploy money you cannot lose to a contract exploit. Cost: the discipline is free. Time: one honest minute before funding.`,
    );
  }
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s));
}

// ---------------------------------------------------------------- the farm score

/** Letter grades for the farm score, top to bottom. */
export function gradeFor(score: number): string {
  if (score >= 80) return 'A+';
  if (score >= 68) return 'A';
  if (score >= 58) return 'A-';
  if (score >= 48) return 'B+';
  if (score >= 38) return 'B';
  if (score >= 28) return 'B-';
  if (score >= 18) return 'C+';
  if (score >= 10) return 'C';
  return 'D';
}

/**
 * The farm layer: the expected airdrop yield of one farmed $1,000, then a 0-100 score over the
 * board. Airdrop share and launch likelihood are stated constants of the model, so a reader can
 * reproduce every number from the snapshot alone.
 */
export function farmLayer(implied: number, tvl: number, age: number | null, excess: number, model: ModelConstants = MODEL): {
  launchLikelihood: number;
  evPer1000: number;
} {
  const prob = launchLikelihood(age, excess);
  const ev = implied * model.airdrop_fraction * (model.farm_capital_usd / Math.max(1, tvl)) * prob;
  return { launchLikelihood: prob, evPer1000: ev / model.farm_capital_usd * 1000 };
}

// ---------------------------------------------------------------- the board

/** The protocols the board ranks: the watchlist plus every pre-token protocol passing the visible rules, minus phantom children. */
export function selectBoardProtocols(snapshot: Snapshot): { ranked: SnapshotProtocol[]; phantoms: SnapshotProtocol[]; excluded: SnapshotProtocol[] } {
  const watch = new Set(snapshot.watchlist);
  const ranked: SnapshotProtocol[] = [];
  const phantoms: SnapshotProtocol[] = [];
  const excluded: SnapshotProtocol[] = [];
  for (const p of snapshot.protocols) {
    if (!isPreToken(p)) continue;
    if (isPhantomChild(p, snapshot)) {
      phantoms.push(p);
      continue;
    }
    if (passesVisibleRules(p)) {
      ranked.push(p);
    } else {
      excluded.push(p);
    }
  }
  // The watchlist is the floor: every slug must be present even if the visible rules somehow
  // disagreed with it (they cannot, but coverage is the gate's row and is never gambled on).
  const have = new Set(ranked.map((p) => p.slug));
  for (const slug of snapshot.watchlist) {
    if (!have.has(slug)) {
      const p = snapshot.protocols.find((q) => q.slug === slug);
      if (p !== undefined) ranked.push(p);
    }
  }
  return { ranked, phantoms, excluded };
}

/** The whole board: every ranked protocol scored, sorted by implied value, ranks 1..N. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; calibration: Calibration; phantoms: SnapshotProtocol[] } {
  const calibration = calibrate(snapshot, model);
  const { ranked, phantoms } = selectBoardProtocols(snapshot);
  const watch = new Set(snapshot.watchlist);

  interface Scored {
    p: SnapshotProtocol;
    v: ReturnType<typeof impliedValue>;
  }
  const scored: Scored[] = ranked.map((p) => ({ p, v: impliedValue(p, calibration, snapshot.as_of, model) }));
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : 1));

  // The farm score log-scales the expected yield across the board's own spread, so it reads 0-100
  // whatever the market does; the EV in dollars per $1,000 is the raw number beside it.
  const evs = scored.map((s) => farmLayer(s.v.implied, s.p.tvl_usd, s.v.age, s.v.excess, model).evPer1000);
  const maxEv = Math.max(...evs, 1e-9);
  const minEv = Math.min(...evs);
  const logSpan = Math.log(maxEv / Math.max(minEv, 1e-9)) || 1;

  const board: BoardRow[] = scored.map((s, i) => {
    const { p, v } = s;
    const flags = riskFlags(p, v.age, v.excess);
    const fl = farmLayer(v.implied, p.tvl_usd, v.age, v.excess, model);
    const logScore = 100 * (Math.log(fl.evPer1000 / Math.max(minEv, 1e-9)) / logSpan);
    const score = Math.round(clamp(logScore, 0, 100) * 10) / 10;
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      token_status: 'pre-token',
      on_watchlist: watch.has(p.slug),
      early_below_floor: p.tvl_usd < snapshot.floor_usd,
      age_days: v.age,
      implied_value_usd: v.implied,
      model: {
        beta: model.beta,
        category_intercept: round4(v.intercept),
        peer_count: v.peers,
        base_usd: Math.round(v.base),
        excess_7d: round4(v.excess),
        growth_multiplier: round4(v.growthMult),
        maturity_multiplier: round4(v.maturityMult),
        eff_ratio: round4(v.effRatio),
      },
      farm: {
        launch_likelihood: round4(fl.launchLikelihood),
        ev_per_1000_usd: Math.round(fl.evPer1000 * 100) / 100,
        score,
        grade: gradeFor(score),
      },
      risk_flags: flags,
      farm_steps: farmSteps(p, v.age, flags),
    };
  });
  return { board, calibration, phantoms };
}

// ---------------------------------------------------------------- live-token context

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  ratio: number;
}

/** The snapshot's live-token protocols, by market cap: the radar's reality check, never ranked. */
export function liveRows(snapshot: Snapshot, cap = 30): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
    .slice(0, cap)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      ratio: Math.round((p.mcap_usd! / p.tvl_usd) * 10000) / 10000,
    }));
}

// ---------------------------------------------------------------- validation

/** Why a board is not one the gate takes, or null. The same checks the scorer's rows state. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100-4000`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value: a board that ranks nothing by value is not a ranking`;
  }
  const protoSlugs = new Set(snapshot.protocols.map((p) => p.slug));
  for (const r of board) {
    if (!protoSlugs.has(r.slug)) return `${r.slug} is not one of the snapshot's protocols`;
    if (!r.name) return `${r.slug} has an empty name`;
    if (!Number.isSafeInteger(r.rank) || r.rank <= 0) return `${r.slug} has rank ${r.rank}`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) return `${r.slug} has implied value ${r.implied_value_usd}`;
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
  }
  return null;
}

// ---------------------------------------------------------------- the dashboard's data

/** Everything data.js carries: the board, the calibration, the phantom read, the live context. */
export function radarData(snapshot: Snapshot, built: { board: BoardRow[]; calibration: Calibration; phantoms: SnapshotProtocol[] }): Record<string, unknown> {
  const { board, calibration, phantoms } = built;
  const totalImplied = board.reduce((n, r) => n + r.implied_value_usd, 0);
  return {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: MODEL,
    model_version: MODEL_VERSION,
    tide: Math.round(calibration.tide * 10000) / 10000,
    beta_fitted: Math.round(calibration.beta_fitted * 1000) / 1000,
    global_intercept: Math.round(calibration.global_intercept * 10000) / 10000,
    global_eff_ratio_100m: Math.round(Math.exp(calibration.global_intercept) * Math.pow(100_000_000, MODEL.beta - 1) * 10000) / 10000,
    peers_total: calibration.peers_total,
    watchlist_size: snapshot.watchlist.length,
    protocols_total: snapshot.protocols.length,
    board_size: board.length,
    early_size: board.filter((r) => r.early_below_floor).length,
    total_implied_usd: totalImplied,
    phantom_count: phantoms.length,
    calibration_rows: calibration.rows.map((r) => ({
      category: r.category,
      peers: r.peers,
      eff_ratio_100m: Math.round(r.eff_ratio_100m * 10000) / 10000,
      intercept: Math.round(r.intercept * 10000) / 10000,
      peer_names: r.peer_names,
    })),
    rows: board,
    live: liveRows(snapshot),
  };
}

/** data.js as one script: no fetch, no network, the whole dataset in window.RADAR. */
export function dataScript(radar: Record<string, unknown>): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}

// ---------------------------------------------------------------- the snapshot parser

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}
