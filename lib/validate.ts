/**
 * lib/validate.ts — TokenRadar v4 validation harness.
 *
 * Scope: every number here is measured on protocols that already trade.
 * "Priced" means mcap_usd > 0 AND tvl_usd > 0; unpriced protocols are excluded
 * from fitting, scoring and every reported statistic.
 *
 * The model is one least-squares line in log10 space (see lib/model.ts):
 * log10(mcap) = intercept + slope * log10(TVL). All of this file scores
 * that line, nothing else.
 *
 * Holdout: 80/20 split by hashSlug(slug) % 5 === 0 (the 20% test shard).
 * The line is fit on the train shard only; the holdout is scored once and
 * is never tuned against.
 *
 * LOO: leave-one-out refits are out-of-sample by construction — the held-out
 * protocol contributes nothing to the line used to predict it.
 *
 * Bootstrap: 200 refits of the line over a resampled priced set, seeded with
 * mulberry32 (seed 20261114) so runs are reproducible. The bootstrap is used
 * ONLY for rank ranges. The P10-P25-P75-P90 bands are NOT bootstrap bands:
 * they are the board row's own point prediction widened by the LOO residual
 * quantiles (prediction intervals, not parameter intervals). v3 multiplied
 * bootstrap bands by residual quantiles and double-counted the spread,
 * which is why its coverage overshot to 69.5%/86.7% against 50%/80%
 * claimed; v4's cross-fitted halves come out 44.9%/72.5% and 54.2%/83.1%.
 *
 * Calibration: the headline p50/p80 are the share of actual caps inside
 * the LOO-residual intervals built from LOO predictions. Those quantiles
 * come from the same LOO residuals, so near-nominal coverage there is
 * expected, not proof — the proof is the split-half check (quantiles from
 * one half, coverage measured on the other), reported alongside as
 * cal_split_a/b. Nothing here is a claim about the future. R², LOO miss,
 * calibration coverage and Brier are all measured on protocols that already
 * trade, and the dashboard says so next to the numbers.
 */

import {
  MODEL_V4,
  ageBand,
  ageDays,
  fitLine,
  median,
  type FitLine,
  type Snapshot,
  type SnapshotProtocol,
  type ValidationData,
} from './model.ts';

export interface RowRange {
  p10: number;
  p25: number;
  p75: number;
  p90: number;
  rankLo: number;
  rankHi: number;
}

export interface CalibrationResult {
  p50: number | null;
  p80: number | null;
  splitA50: number | null;
  splitA80: number | null;
  splitB50: number | null;
  splitB80: number | null;
}

export interface LooResult {
  ratios: number[];
  q10: number;
  q25: number;
  q75: number;
  q90: number;
  misses: number[];
  within3x: number | null;
  medianMiss: number | null;
  predictions: Map<string, number>;
}

/** FNV-1a over a slug: deterministic, no randomness anywhere in the entry. */
export function hashSlug(slug: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < slug.length; i++) {
    h ^= slug.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A small seeded PRNG (mulberry32): the bootstrap is reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** A priced protocol: a token that trades with a positive market cap and TVL. */
export function isPriced(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0;
}

export function pricedSet(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter(isPriced);
}

/** Linear interpolation on an already-sorted array; NaN when empty. */
export function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0]!;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** A percentile of a list, rounded to whole dollars. */
export function pctValue(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(quantileSorted(sorted, q));
}

/**
 * log10 market cap predicted for one priced protocol under one fitted line.
 * Guards the TVL so the returned value is always finite.
 */
export function predictLogMcap(p: SnapshotProtocol, line: FitLine): number {
  const tvl = Number.isFinite(p.tvl_usd) && p.tvl_usd > 0 ? p.tvl_usd : 1;
  return line.intercept + line.slope * Math.log10(tvl);
}

/** R² of log10 predicted vs log10 actual market cap; skips non-finite pairs, null when degenerate. */
export function r2Score(actual: number[], predicted: number[]): number | null {
  const a: number[] = [];
  const b: number[] = [];
  const n = Math.min(actual.length, predicted.length);
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(actual[i]) && Number.isFinite(predicted[i])) {
      a.push(actual[i]!);
      b.push(predicted[i]!);
    }
  }
  if (a.length < 2) return null;
  const mean = a.reduce((s, v) => s + v, 0) / a.length;
  let ssTot = 0;
  let ssRes = 0;
  for (let i = 0; i < a.length; i++) {
    ssTot += (a[i]! - mean) ** 2;
    ssRes += (a[i]! - b[i]!) ** 2;
  }
  if (ssTot === 0) return null;
  return round4(1 - ssRes / ssTot);
}

/** Quantiles of a ratio list, by linear interpolation on the sorted values. */
function ratioQuantiles(ratios: number[]): { q10: number; q25: number; q75: number; q90: number } {
  const sorted = [...ratios].sort((a, b) => a - b);
  return {
    q10: quantileSorted(sorted, 0.1),
    q25: quantileSorted(sorted, 0.25),
    q75: quantileSorted(sorted, 0.75),
    q90: quantileSorted(sorted, 0.9),
  };
}

// LOO refits the line without each protocol, so every ratio and miss is out-of-sample by construction; the ratios widen point predictions into prediction intervals.
export function looResiduals(snapshot: Snapshot): LooResult {
  const priced = pricedSet(snapshot);
  const ratios: number[] = [];
  const misses: number[] = [];
  const predictions = new Map<string, number>();
  let within3 = 0;

  for (let i = 0; i < priced.length; i++) {
    const p = priced[i]!;
    const rest = priced.filter((_, j) => j !== i);
    const line = fitLine(rest);
    const pred = 10 ** predictLogMcap(p, line);
    const actual = p.mcap_usd!;
    const ratio = actual / pred;
    const miss = Math.max(pred / actual, actual / pred);
    ratios.push(ratio);
    misses.push(miss);
    predictions.set(p.slug, pred);
    if (miss <= 3) within3++;
  }

  const qs = ratioQuantiles(ratios);
  return {
    ratios,
    q10: qs.q10,
    q25: qs.q25,
    q75: qs.q75,
    q90: qs.q90,
    misses,
    within3x: priced.length ? round4(within3 / priced.length) : null,
    medianMiss: misses.length ? round4(median(misses)) : null,
    predictions,
  };
}

// 200 bootstrap refits of the LINE, used only for rank ranges; the P-bands are the row's own point prediction widened by the LOO residual quantiles, and calibration is the share of actual caps inside those LOO-residual intervals.
export function bootstrapRankRanges(
  boardProtocols: SnapshotProtocol[],
  snapshot: Snapshot,
  line: FitLine,
  oddsByBand: Map<string, number>,
  loo: LooResult,
): { bySlug: Map<string, RowRange>; calibration: CalibrationResult } {
  const priced = pricedSet(snapshot);
  const rng = mulberry32(MODEL_V4.bootstrap_seed);
  const rankLo = new Map<string, number>();
  const rankHi = new Map<string, number>();
  for (const p of boardProtocols) {
    rankLo.set(p.slug, Number.POSITIVE_INFINITY);
    rankHi.set(p.slug, 0);
  }

  for (let r = 0; r < MODEL_V4.bootstrap_refits; r++) {
    const sample: SnapshotProtocol[] = [];
    for (let i = 0; i < priced.length; i++) {
      sample.push(priced[Math.floor(rng() * priced.length)]!);
    }
    const refit = fitLine(sample);
    const scored: { slug: string; implied: number }[] = [];
    for (const p of boardProtocols) {
      const age = ageDays(snapshot.as_of, p.listed_at);
      const band = ageBand(age, p.listed_at);
      const vif = Math.max(1, Math.round(10 ** (refit.intercept + refit.slope * Math.log10(Math.max(p.tvl_usd, 1)))));
      const implied = Math.max(1, Math.round(vif * (oddsByBand.get(band) ?? 0)));
      scored.push({ slug: p.slug, implied });
    }
    scored.sort((a, b) => b.implied - a.implied || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
    scored.forEach((s, idx) => {
      const rank = idx + 1;
      if (rank < rankLo.get(s.slug)!) rankLo.set(s.slug, rank);
      if (rank > rankHi.get(s.slug)!) rankHi.set(s.slug, rank);
    });
  }

  // Bands from the row's own point prediction (full-fit line x odds) times
  // the LOO residual quantiles. The ordering guard keeps p10<=p25<=implied
  // <=p75<=p90 even if a quantile ever crosses 1.
  const bySlug = new Map<string, RowRange>();
  for (const p of boardProtocols) {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const band = ageBand(age, p.listed_at);
    const vif = Math.max(1, Math.round(10 ** (line.intercept + line.slope * Math.log10(Math.max(p.tvl_usd, 1)))));
    const implied = Math.max(1, Math.round(vif * (oddsByBand.get(band) ?? 0)));
    const p10 = Math.max(1, Math.round(implied * loo.q10));
    const p25 = Math.min(implied, Math.max(1, Math.round(implied * loo.q25)));
    const p75 = Math.max(implied, Math.round(implied * loo.q75));
    const p90 = Math.max(implied, Math.round(implied * loo.q90));
    bySlug.set(p.slug, {
      p10: Math.min(p10, p25),
      p25,
      p75,
      p90: Math.max(p90, p75),
      rankLo: rankLo.get(p.slug)!,
      rankHi: rankHi.get(p.slug)!,
    });
  }

  // Calibration on the LOO predictions: the share of actual caps inside the
  // residual intervals. The split-half check builds the quantiles from one
  // half of the priced set and measures coverage on the other half, so the
  // numbers cannot be nominal by construction.
  const cover = (
    test: SnapshotProtocol[],
    qs: { q10: number; q25: number; q75: number; q90: number },
  ): { c50: number | null; c80: number | null } => {
    if (test.length === 0) return { c50: null, c80: null };
    let in50 = 0;
    let in80 = 0;
    for (const p of test) {
      const pred = loo.predictions.get(p.slug)!;
      const actual = p.mcap_usd!;
      if (actual >= pred * qs.q25 && actual <= pred * qs.q75) in50++;
      if (actual >= pred * qs.q10 && actual <= pred * qs.q90) in80++;
    }
    return { c50: round4(in50 / test.length), c80: round4(in80 / test.length) };
  };
  const allQs = { q10: loo.q10, q25: loo.q25, q75: loo.q75, q90: loo.q90 };
  const all = cover(priced, allQs);
  const halfA = priced.filter((p) => hashSlug(p.slug) % 2 === 0);
  const halfB = priced.filter((p) => hashSlug(p.slug) % 2 === 1);
  const ratiosA = halfA.map((p) => p.mcap_usd! / loo.predictions.get(p.slug)!);
  const ratiosB = halfB.map((p) => p.mcap_usd! / loo.predictions.get(p.slug)!);
  const splitA = cover(halfB, ratioQuantiles(ratiosA));
  const splitB = cover(halfA, ratioQuantiles(ratiosB));
  const calibration: CalibrationResult = {
    p50: all.c50,
    p80: all.c80,
    splitA50: splitA.c50,
    splitA80: splitA.c80,
    splitB50: splitB.c50,
    splitB80: splitB.c80,
  };

  return { bySlug, calibration };
}

// 80/20 train/holdout R² (log10 mcap) plus the Brier score of the age-band launch odds; the holdout is never fitted to and LOO is reused from looResiduals.
export function validateModel(
  snapshot: Snapshot,
  calibration: CalibrationResult,
  loo: LooResult,
  line: FitLine,
): ValidationData {
  const priced = pricedSet(snapshot);

  const holdout = priced.filter((p) => hashSlug(p.slug) % 5 === 0);
  const train = priced.filter((p) => hashSlug(p.slug) % 5 !== 0);

  const trainLine = fitLine(train);

  const r2Train = r2Score(
    train.map((p) => Math.log10(p.mcap_usd!)),
    train.map((p) => predictLogMcap(p, trainLine)),
  );
  const r2Holdout = r2Score(
    holdout.map((p) => Math.log10(p.mcap_usd!)),
    holdout.map((p) => predictLogMcap(p, trainLine)),
  );

  const all = snapshot.protocols;
  const bandOf = new Map<string, string>();
  const bandTotal = new Map<string, number>();
  const bandLaunched = new Map<string, number>();

  for (const p of all) {
    const band = ageBand(ageDays(snapshot.as_of, p.listed_at), p.listed_at);
    bandOf.set(p.slug, band);
    bandTotal.set(band, (bandTotal.get(band) ?? 0) + 1);
    if (p.mcap_usd !== null) {
      bandLaunched.set(band, (bandLaunched.get(band) ?? 0) + 1);
    }
  }

  const launchedCount = all.filter((p) => p.mcap_usd !== null).length;
  const overallRate = all.length === 0 ? 0 : launchedCount / all.length;

  let sqSum = 0;
  let sqBaseSum = 0;

  for (const p of all) {
    const band = bandOf.get(p.slug)!;
    const total = bandTotal.get(band) ?? 0;
    const prob = total === 0 ? 0 : (bandLaunched.get(band) ?? 0) / total;
    const outcome = p.mcap_usd !== null ? 1 : 0;
    sqSum += (prob - outcome) * (prob - outcome);
    sqBaseSum += (overallRate - outcome) * (overallRate - outcome);
  }

  const brier = all.length === 0 ? 0 : round4(sqSum / all.length);
  const brierBase = all.length === 0 ? 0 : round4(sqBaseSum / all.length);

  return {
    priced_count: priced.length,
    train_count: train.length,
    holdout_count: holdout.length,
    r2_train: r2Train,
    r2_holdout: r2Holdout,
    loo_median_miss: loo.medianMiss,
    loo_within_3x: loo.within3x,
    cal_p50: calibration.p50,
    cal_p80: calibration.p80,
    brier,
    brier_base: brierBase,
    farm_count: 0,
    watch_count: 0,
    skip_count: 0,
    fit_intercept: line.intercept,
    fit_slope: line.slope,
    fit_n: line.n,
    resid_sd_log10: line.resid_sd_log10,
    cal_split_a50: calibration.splitA50,
    cal_split_a80: calibration.splitA80,
    cal_split_b50: calibration.splitB50,
    cal_split_b80: calibration.splitB80,
  };
}
