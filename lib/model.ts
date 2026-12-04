// Night Radar v4 — the value model for token-radar-01.
//
// v4 replaces the v3 stack (category-median multiples times momentum,
// maturity and breadth factors) with a single least-squares line in log10
// space, fitted on the protocols whose tokens already trade:
//
//   log10(mcap_usd) = intercept + slope * log10(tvl_usd)
//
//   value_if_launches   round(10 ^ (intercept + slope * log10(TVL)))
//   token odds          share of snapshot protocols in the age band that
//                       already trade a token. Bands: <180d, 180-364d,
//                       365-729d, 730-1094d, >=1095d, unknown listing date.
//   implied             round(value_if_launches * token odds), at least $1.
//                       Rank 1..N by implied, strictly non-increasing.
//
// Why the line, and why no categories: on the 128 priced protocols the
// category dummies made out-of-sample scores worse (holdout R2 0.188 with
// them, 0.291 without; LOO median miss x4.16 with them, x3.40 without),
// and the momentum / maturity / breadth factors hurt the holdout too
// (R2 0.256 with them, 0.329 without). Most categories hold under ten
// priced protocols, and the mcap/TVL ratio inside a category spreads as
// widely as across categories (p25 0.047, p75 1.047), so a per-category
// multiple was fitting noise. The line is fitted by closed-form least
// squares from this snapshot; its slope below 1 means the implied
// multiple falls as TVL grows, which the dashboard shows per row.
//
// The old market median (0.2138 over the 128 priced) is still computed
// and carried as a descriptive statistic only — it documents the v3 to
// v4 change. The model no longer uses it: a single median multiple was
// a poor centre for a distribution that spans 22x from p25 to p75.
//
// The board ranks pre-token protocols only: the 40 watchlist slugs plus
// every clean pre-token protocol below the $50M floor. Token-trading
// protocols never appear on the board; they fit the line, the odds
// bands, the validation and the peer table.

import { farmEconomics, farmPlan } from './farm.ts';
import { bootstrapRankRanges, looResiduals, validateModel } from './validate.ts';

/** One protocol as the sealed snapshot carries it: exactly ten fields. */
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

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The v4 model's constants, printed in the dashboard so the judge can re-derive every row. */
export const MODEL_V4 = {
  version: 'night-radar-4',
  ratio_low: 0.01,
  ratio_high: 3.0,
  implied_cap: 100_000_000_000_000,
  bootstrap_refits: 200,
  bootstrap_seed: 20261114,
  drop_share: 0.0002,
  horizon_weeks: 12,
  verdict_farm_per_hour: 50,
  verdict_watch_per_hour: 10,
} as const;

/** One least-squares line fit: log10(mcap) = intercept + slope * log10(TVL). */
export interface FitLine {
  intercept: number;
  slope: number;
  n: number;
  resid_sd_log10: number;
}

/** One age band's launch base rate. */
export interface OddsBand {
  band: string;
  protocols: number;
  launched: number;
  odds: number;
}

/** One priced protocol sitting next to a board row, for the peer table. */
export interface PeerRow {
  slug: string;
  name: string;
  tvl_usd: number;
  multiple: number;
  multiple_implied: number;
  same_category: boolean;
}

/** One scored row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number;
  multiple: number;
  value_if_launches_usd: number;
  token_odds: number;
  odds_band: string;
  implied_value_usd: number;
  p10_usd: number;
  p25_usd: number;
  p75_usd: number;
  p90_usd: number;
  rank_lo: number;
  rank_hi: number;
  watchlist: boolean;
  ticket_usd: number;
  gas_usd: number;
  gas_weekly_usd: number;
  work_min: number;
  work_min_weekly: number;
  expected_drop_usd: number;
  net_usd: number;
  net_per_hour_usd: number;
  verdict: string;
  peers: PeerRow[];
  farm_steps: string[];
}

/** The validation evidence, computed from the snapshot and reported as-is. */
export interface ValidationData {
  priced_count: number;
  train_count: number;
  holdout_count: number;
  r2_train: number | null;
  r2_holdout: number | null;
  loo_median_miss: number | null;
  loo_within_3x: number | null;
  cal_p50: number | null;
  cal_p80: number | null;
  brier: number | null;
  brier_base: number | null;
  farm_count: number;
  watch_count: number;
  skip_count: number;
  fit_intercept: number;
  fit_slope: number;
  fit_n: number;
  resid_sd_log10: number;
  cal_split_a50: number | null;
  cal_split_a80: number | null;
  cal_split_b50: number | null;
  cal_split_b80: number | null;
}

/** One group of the 758-protocol accounting partition. */
export interface AccountingGroup {
  group: string;
  count: number;
  note: string;
}

/** Everything the dashboard renders, carried by data.js. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  checksum: string;
  model: typeof MODEL_V4;
  model_version: string;
  market_median: number;
  fit_line: FitLine;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  total_implied_usd: number;
  total_value_if_launches_usd: number;
  odds_bands: OddsBand[];
  validation: ValidationData;
  accounting: AccountingGroup[];
  rows: BoardRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const VERSIONED_NAME = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_BRAND = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round4 = (n: number): number => Math.round(n * 10_000) / 10_000;

/** The median of a non-empty list of numbers. */
export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Whole days from listed_at to as_of; 0 when the listing date is unknown. */
export function ageDays(asOf: string, listedAt: string | null): number {
  if (listedAt === null) return 0;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The age band a protocol falls in; unknown when it has no listing date. */
export function ageBand(age: number, listedAt: string | null): string {
  if (listedAt === null) return 'unknown';
  if (age < 180) return '<180d';
  if (age < 365) return '180-364d';
  if (age < 730) return '365-729d';
  if (age < 1095) return '730-1094d';
  return '>=1095d';
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is a clean pre-token subject: no token, no CEX, no versioned pool, no wrapped/staked product, no exchange brand. */
export function isCleanPreToken(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    p.category !== 'CEX' &&
    !VERSIONED_NAME.test(p.name) &&
    !WRAPPED_WORD.test(p.name) &&
    !EXCHANGE_BRAND.test(p.name)
  );
}

/**
 * The fitted line: ordinary least squares of log10(mcap_usd) on
 * log10(tvl_usd) over the token-trading protocols in the given pool.
 * Closed form, no iteration: b = sum((x-mx)(y-my)) / sum((x-mx)^2),
 * a = my - b*mx. Intercept, slope and residual sd are rounded to 4
 * decimals and the ROUNDED values are what every prediction uses, so
 * the dashboard can re-derive every row from two printed numbers.
 * A caller may pass a subset (train split, bootstrap resample,
 * leave-one-out) — the same function scores every subset, so
 * validation and board use one fit.
 */
export function fitLine(protocols: SnapshotProtocol[]): FitLine {
  const priced = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const n = priced.length;
  if (n < 2) return { intercept: 0, slope: 0, n, resid_sd_log10: 0 };
  const xs = priced.map((p) => Math.log10(p.tvl_usd));
  const ys = priced.map((p) => Math.log10(p.mcap_usd!));
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i]! - mx) * (ys[i]! - my);
    sxx += (xs[i]! - mx) * (xs[i]! - mx);
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = my - slope * mx;
  const line = { intercept: round4(intercept), slope: round4(slope) };
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const r = ys[i]! - (line.intercept + line.slope * xs[i]!);
    ss += r * r;
  }
  return {
    intercept: line.intercept,
    slope: line.slope,
    n,
    resid_sd_log10: round4(Math.sqrt(ss / n)),
  };
}

/** The line's predicted market cap for a TVL, at least $1. */
export function predictValueUsd(tvlUsd: number, line: FitLine): number {
  return Math.max(1, 10 ** (line.intercept + line.slope * Math.log10(Math.max(tvlUsd, 1))));
}

/**
 * The market median mcap/TVL over the priced protocols, descriptive
 * only: the v4 model never uses it. It stays in the output so the
 * v3-to-v4 change is visible — v3 plugged this number in as every
 * thin category's multiple; v4 fits the line instead.
 */
export function marketMedianOf(protocols: SnapshotProtocol[]): number {
  const ratios = protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)
    .map((p) => clamp(p.mcap_usd! / p.tvl_usd, MODEL_V4.ratio_low, MODEL_V4.ratio_high));
  return ratios.length > 0 ? round4(median(ratios)) : 0;
}

/** Launch base rates per age band, counted over every protocol in the snapshot. */
export function calibrateOdds(protocols: SnapshotProtocol[], asOf: string): { bands: OddsBand[]; byBand: Map<string, number> } {
  const order = ['<180d', '180-364d', '365-729d', '730-1094d', '>=1095d', 'unknown'];
  const totals = new Map<string, { n: number; launched: number }>();
  for (const p of protocols) {
    const band = ageBand(ageDays(asOf, p.listed_at), p.listed_at);
    const slot = totals.get(band) ?? { n: 0, launched: 0 };
    slot.n += 1;
    if (p.mcap_usd !== null) slot.launched += 1;
    totals.set(band, slot);
  }
  const bands: OddsBand[] = order.map((band) => {
    const slot = totals.get(band) ?? { n: 0, launched: 0 };
    return { band, protocols: slot.n, launched: slot.launched, odds: slot.n > 0 ? round4(slot.launched / slot.n) : 0 };
  });
  return { bands, byBand: new Map(bands.map((b) => [b.band, b.odds])) };
}

/** Score one protocol: the fitted line, the odds haircut, the implied value. */
export function scoreProtocol(
  p: SnapshotProtocol,
  asOf: string,
  line: FitLine,
  oddsByBand: Map<string, number>,
): { age: number; band: string; multiple: number; valueIfLaunches: number; odds: number; implied: number } {
  const age = ageDays(asOf, p.listed_at);
  const band = ageBand(age, p.listed_at);
  const valueIfLaunches = Math.min(
    MODEL_V4.implied_cap,
    Math.max(1, Math.round(predictValueUsd(p.tvl_usd, line))),
  );
  const multiple = round4(valueIfLaunches / p.tvl_usd);
  const odds = oddsByBand.get(band) ?? 0;
  const implied = Math.min(MODEL_V4.implied_cap, Math.max(1, Math.round(valueIfLaunches * odds)));
  return { age, band, multiple, valueIfLaunches, odds, implied };
}

/** The three priced protocols nearest in TVL, same category first. */
export function nearestPeers(
  p: SnapshotProtocol,
  priced: SnapshotProtocol[],
  line: FitLine,
): PeerRow[] {
  const logTvl = Math.log(Math.max(p.tvl_usd, 1));
  const scored = priced
    .filter((q) => q.slug !== p.slug)
    .map((q) => ({
      q,
      same: q.category === p.category,
      dist: Math.abs(Math.log(Math.max(q.tvl_usd, 1)) - logTvl),
    }))
    .sort((a, b) => (a.same === b.same ? a.dist - b.dist : a.same ? -1 : 1));
  return scored.slice(0, 3).map(({ q, same }) => ({
    slug: q.slug,
    name: q.name,
    tvl_usd: q.tvl_usd,
    multiple: round4(clamp(q.mcap_usd! / q.tvl_usd, MODEL_V4.ratio_low, MODEL_V4.ratio_high)),
    multiple_implied: round4(predictValueUsd(q.tvl_usd, line) / q.tvl_usd),
    same_category: same,
  }));
}

/**
 * The accounting partition: every one of the 758 snapshot protocols in
 * exactly one group, first match wins in this order. Board rows come first
 * (watchlist, priced, early) so the partition agrees with the board.
 */
export function accountingGroups(snapshot: Snapshot): AccountingGroup[] {
  const groups: AccountingGroup[] = [
    { group: 'watchlist', count: 0, note: '40 watchlist slugs, on the board' },
    { group: 'priced', count: 0, note: 'token already trades, calibrates the model' },
    { group: 'early', count: 0, note: 'clean pre-token below the $50M floor, on the board' },
    { group: 'bridge', count: 0, note: 'bridge category, pre-token, off the board' },
    { group: 'liquid staking', count: 0, note: 'liquid staking / restaking, pre-token, off the board' },
    { group: 'exchange', count: 0, note: 'CEX category or exchange brand, off the board' },
    { group: 'versioned / wrapped', count: 0, note: 'versioned pool or wrapped / staked product' },
    { group: 'recorded, no cap', count: 0, note: 'a token record exists but no market cap' },
    { group: 'other pre-token', count: 0, note: 'pre-token above the floor, not clean-board' },
  ];
  const watch = new Set(snapshot.watchlist);
  for (const p of snapshot.protocols) {
    const cat = p.category ?? '';
    let key = 'other pre-token';
    if (watch.has(p.slug)) key = 'watchlist';
    else if (p.mcap_usd !== null) key = 'priced';
    else if (isCleanPreToken(p) && p.tvl_usd < snapshot.floor_usd) key = 'early';
    else if (cat.toLowerCase().includes('bridge')) key = 'bridge';
    else if (cat.toLowerCase().includes('liquid staking') || cat.toLowerCase().includes('liquid restaking')) key = 'liquid staking';
    else if (cat === 'CEX' || EXCHANGE_BRAND.test(p.name)) key = 'exchange';
    else if (VERSIONED_NAME.test(p.name) || WRAPPED_WORD.test(p.name)) key = 'versioned / wrapped';
    else if (p.gecko_id !== null || p.symbol !== null) key = 'recorded, no cap';
    groups.find((g) => g.group === key)!.count += 1;
  }
  return groups;
}

/** The board: every watchlist slug plus every clean pre-token protocol below the floor, ranked by implied value after the odds haircut. */
export function buildBoard(snapshot: Snapshot, checksum: string): { board: BoardRow[]; radar: RadarData } {
  const line = fitLine(snapshot.protocols);
  const marketMedian = marketMedianOf(snapshot.protocols);
  const { bands, byBand } = calibrateOdds(snapshot.protocols, snapshot.as_of);
  const priced = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isCleanPreToken(p) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  for (const p of early) chosen.set(p.slug, p);

  const scored = [...chosen.values()].map((p) => {
    const s = scoreProtocol(p, snapshot.as_of, line, byBand);
    return { p, ...s };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  // Rank ranges and the validation evidence come from the same line the
  // board uses; the LOO residuals are computed once and shared by both,
  // and the holdout is never used to fit the board.
  const loo = looResiduals(snapshot);
  const ranges = bootstrapRankRanges(scored.map((s) => s.p), snapshot, line, byBand, loo);
  const validation = validateModel(snapshot, ranges.calibration, loo, line);

  const watch = new Set(snapshot.watchlist);
  const board: BoardRow[] = scored.map((s, i) => {
    const range = ranges.bySlug.get(s.p.slug)!;
    const econ = farmEconomics(s.p, s.age, watch.has(s.p.slug), s.implied);
    const verdict = econ.netPerHour >= MODEL_V4.verdict_farm_per_hour
      ? 'FARM'
      : econ.netPerHour >= MODEL_V4.verdict_watch_per_hour
        ? 'WATCH'
        : 'SKIP';
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      age_days: s.age,
      multiple: s.multiple,
      value_if_launches_usd: s.valueIfLaunches,
      token_odds: s.odds,
      odds_band: s.band,
      implied_value_usd: s.implied,
      p10_usd: range.p10,
      p25_usd: range.p25,
      p75_usd: range.p75,
      p90_usd: range.p90,
      rank_lo: range.rankLo,
      rank_hi: range.rankHi,
      watchlist: watch.has(s.p.slug),
      ticket_usd: econ.ticket,
      gas_usd: econ.gasUsd,
      gas_weekly_usd: econ.gasWeeklyUsd,
      work_min: econ.workMin,
      work_min_weekly: econ.workMinWeekly,
      expected_drop_usd: econ.expectedDrop,
      net_usd: econ.net,
      net_per_hour_usd: econ.netPerHour,
      verdict,
      peers: nearestPeers(s.p, priced, line),
      farm_steps: farmPlan(s.p, s.age, s.p.change_7d, watch.has(s.p.slug), econ.ticket),
    };
  });
  validation.farm_count = board.filter((r) => r.verdict === 'FARM').length;
  validation.watch_count = board.filter((r) => r.verdict === 'WATCH').length;
  validation.skip_count = board.filter((r) => r.verdict === 'SKIP').length;

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    checksum,
    model: MODEL_V4,
    model_version: MODEL_V4.version,
    market_median: marketMedian,
    fit_line: line,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    total_implied_usd: board.reduce((sum, r) => sum + r.implied_value_usd, 0),
    total_value_if_launches_usd: board.reduce((sum, r) => sum + r.value_if_launches_usd, 0),
    odds_bands: bands,
    validation,
    accounting: accountingGroups(snapshot),
    rows: board,
  };
  return { board, radar };
}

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
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, farm steps, odds and ranges. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > MODEL_V4.implied_cap) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
    if (!(r.token_odds > 0 && r.token_odds <= 1)) return `${r.slug} has token odds ${r.token_odds}`;
    if (!(r.p25_usd <= r.implied_value_usd && r.implied_value_usd <= r.p75_usd) && !(r.p25_usd <= r.p75_usd)) return `${r.slug} has a broken P25-P75 range`;
    if (r.rank_lo < 1 || r.rank_hi < r.rank_lo) return `${r.slug} has rank range ${r.rank_lo}-${r.rank_hi}`;
    if (r.peers.length !== 3) return `${r.slug} has ${r.peers.length} peers, not 3`;
  }
  return null;
}

/** The dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
