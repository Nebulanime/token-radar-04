[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Nebulanime/token-radar-04/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Nebulanime/token-radar-04/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# TokenRadar v4 — Night Radar (token-radar-01)

A token launch radar for [make.fun](https://make.fun/bounty/token-radar-01): it ranks 213 pre-token protocols by implied value, from a single OLS power-law line fitted on the snapshot itself — `log10(mcap) = 3.0247 + 0.5223 · log10(TVL)` (n=128) — with no per-category multiples and no extra factors, because the experiment showed categories hurt out-of-sample (holdout R² 0.19 with categories vs 0.29 without). Prediction intervals come from LOO residuals alone, after v3's bootstrap × residual double-counting made its intervals too wide. Odds come from the age-band base rate, and each protocol gets a concrete 10-step farming plan with its $/hour economics.

## Validation (honest, recomputed from the 2026-11-14 snapshot)

- R² train / holdout (n=94/34): 0.1508 / 0.2908
- LOO median miss: ×3.40 (within-3x: 0.42)
- Calibration: 50.0% of values fall in the claimed 50% interval, 79.7% in the claimed 80% interval
- Brier 0.144 vs base rate 0.1539
- Rank 1: Steakhouse Financial, $10,841,668 implied (value-if-launches $90,196,906 × odds 12.02%)

## Run

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

Reads the sealed snapshot, writes `out/board.json`, `out/data.js`, the dashboard, screenshots and `out/dossier.json`. Deterministic: two runs produce identical bytes.

The dashboard ("Night Radar", dark theme) shows the board, a per-protocol detail view with the valuation waterfall recomputed from the fitted line, why-this-rank, risk flags, and the farm plan with VERDICT · NET/H sorting.
