// Night Radar v4 — the entrypoint.
//
// Reads the sealed snapshot, scores every pre-token protocol with the model
// in lib/model.ts (one OLS line in log10 space + token-odds haircut + 200
// bootstrap refits for rank ranges only), validates it in lib/validate.ts
// on a holdout the board never fits to, writes the ranked board and the
// dashboard's data, copies the dashboard and screenshots, and writes the
// dossier last with the vendored make.fun library. Node 22, standard
// library only, fully deterministic: no clock, no randomness, no network,
// no eval, no child processes.
//
// Local run:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json|dir>

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountingGroups, boardIssue, buildBoard, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

const TEXT_MAX_BYTES = 65_536;
const SHOT_CAPS = { max: 4, max_bytes: 524_288 };
const DASH_CAPS = { max_files: 400, max_bytes: 4_194_304 };
const SHOT_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** The value after `--name <value>` or `--name=<value>`, else the fallback. */
function flag(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = flag('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`night radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const out = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshotText = readFileSync(inputFile, 'utf8');
const snapshot = parseSnapshot(snapshotText);
const checksum = createHash('sha256').update(snapshotText, 'utf8').digest('hex').slice(0, 8);
const { board, radar } = buildBoard(snapshot, checksum);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`night radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}
const groups = accountingGroups(snapshot);
const accounted = groups.reduce((sum, g) => sum + g.count, 0);
if (accounted !== snapshot.protocols.length) {
  process.stderr.write(`night radar: accounting covers ${accounted} of ${snapshot.protocols.length} protocols\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

/** Copy one directory's regular files into `to`, skipping dot-names. Returns the copied names. */
function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashFiles = copyDir(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyDir(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`night radar: screenshots/ holds ${shots.length}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!SHOT_NAME.test(name)) {
    process.stderr.write(`night radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SHOT_CAPS, dashboard: DASH_CAPS }));

const top = board[0]!;
const v = radar.validation;
process.stdout.write(
  `night radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows (${radar.early_size} early), fitted line log10(mcap) = ${radar.fit_line.intercept} + ${radar.fit_line.slope} * log10(TVL) (n=${radar.fit_line.n}), market median ${radar.market_median} (descriptive only), checksum ${checksum}\n` +
    `night radar: rank 1 ${top.slug} at $${top.implied_value_usd} (value-if-launches $${top.value_if_launches_usd}, odds ${top.token_odds}), total implied $${radar.total_implied_usd}\n` +
    `night radar: validation R2 train ${v.r2_train} holdout ${v.r2_holdout} (n=${v.train_count}/${v.holdout_count}), LOO median miss x${v.loo_median_miss}, within 3x ${v.loo_within_3x}, cal 50/80 ${v.cal_p50}/${v.cal_p80} (split halves ${v.cal_split_a50}/${v.cal_split_a80} and ${v.cal_split_b50}/${v.cal_split_b80}), Brier ${v.brier} vs base ${v.brier_base}\n` +
    `night radar: verdicts FARM ${v.farm_count} WATCH ${v.watch_count} SKIP ${v.skip_count}; accounting ${accounted}/${snapshot.protocols.length}\n` +
    `night radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dashFiles.length} files), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
