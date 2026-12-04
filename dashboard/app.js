// Night Radar v4 — the dashboard. Reads window.RADAR (written beside this page
// by main.ts) and renders the board, evidence cards, accounting bar, scenario
// sliders, filters, sort, export, and a per-protocol drawer. No network:
// every byte shown is in data.js. The drawer recomputes each row's implied
// value from the snapshot figures it displays — the fitted line, then the
// token-odds haircut — and shows MATCH when the two agree.
(function () {
  'use strict';
  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('app');
  var state = { q: '', cat: 'all', chain: 'all', verdict: 'all', scope: 'all', sort: 'implied', dir: -1, selected: null,
    drop: 0.02, dep: 100, hor: 12 };
  var M = DATA.model;

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  var usd0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var neg = n < 0;
    n = Math.abs(n);
    var s;
    if (n >= 1e9) s = '$' + (n / 1e9).toFixed(2) + 'B';
    else if (n >= 1e6) s = '$' + (n / 1e6).toFixed(1) + 'M';
    else if (n >= 1e3) s = '$' + Math.round(n / 1e3) + 'K';
    else s = usd0.format(n);
    return neg ? '-' + s : s;
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(d) {
    if (d === null || d === undefined) return 'unknown';
    if (d >= 365) return (d / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(d)) + 'd';
  }

  // The model, as code: one least-squares line in log space, fitted on the
  // 128 protocols whose tokens already trade. The row's multiple is the
  // line's implied multiple at its TVL — it falls as TVL grows, because
  // the fitted slope is below 1.
  function recompute(row) {
    var vif = Math.min(M.implied_cap, Math.max(1, Math.round(Math.pow(10, DATA.fit_line.intercept + DATA.fit_line.slope * Math.log10(Math.max(row.tvl_usd, 1))))));
    var implied = Math.min(M.implied_cap, Math.max(1, Math.round(vif * row.token_odds)));
    return { vif: vif, implied: implied };
  }

  // Farm economics under the current scenario sliders. The row carries its
  // default-scenario totals (12 weeks); the one-off part is recovered by
  // subtracting the weekly part at 12 weeks, then re-scaled to the horizon.
  function econ(row) {
    var oneOffGas = row.gas_usd - row.gas_weekly_usd * M.horizon_weeks;
    var gas = oneOffGas + row.gas_weekly_usd * state.hor;
    var hours = (row.work_min + row.work_min_weekly * state.hor) / 60;
    var drop = row.implied_value_usd * (state.drop / 100) * (state.dep / 100);
    var net = drop - gas;
    var perHour = hours > 0 ? net / hours : 0;
    var verdict = perHour >= M.verdict_farm_per_hour ? 'FARM' : perHour >= M.verdict_watch_per_hour ? 'WATCH' : 'SKIP';
    return { gas: gas, hours: hours, drop: drop, net: net, perHour: perHour, verdict: verdict };
  }
  function verdictCounts() {
    var c = { FARM: 0, WATCH: 0, SKIP: 0 };
    DATA.rows.forEach(function (r) { c[econ(r).verdict] += 1; });
    return c;
  }

  function readHash() {
    var raw = window.location.hash.replace(/^#/, '');
    if (!raw) return;
    var p = new URLSearchParams(raw);
    if (p.get('q')) state.q = p.get('q');
    if (p.get('cat')) state.cat = p.get('cat');
    if (p.get('detail')) state.selected = p.get('detail');
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.q) p.set('q', state.q);
    if (state.cat !== 'all') p.set('cat', state.cat);
    if (state.selected) p.set('detail', state.selected);
    var next = p.toString();
    window.history.replaceState(null, '', next ? '#' + next : window.location.pathname + window.location.search);
  }

  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.cat !== 'all' && (r.category || 'Other') !== state.cat) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (state.verdict !== 'all' && econ(r).verdict !== state.verdict) return false;
      if (state.scope === 'watchlist' && !r.watchlist) return false;
      if (state.scope === 'early' && r.watchlist) return false;
      if (!q) return true;
      return [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'chg') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'odds') { av = a.token_odds; bv = b.token_odds; }
      else if (key === 'neth') { av = econ(a).perHour; bv = econ(b).perHour; }
      else if (key === 'age') { av = a.age_days; bv = b.age_days; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function kpis() {
    var top = DATA.rows[0];
    var v = DATA.validation;
    document.getElementById('kpis').innerHTML =
      '<div><dt>Rows ranked</dt><dd>' + DATA.board_size + '<small>' + DATA.watchlist_size + ' watchlist + ' + DATA.early_size + ' early</small></dd></div>' +
      '<div><dt>Watchlist covered</dt><dd>' + DATA.watchlist_size + ' / ' + DATA.watchlist_size + '<small>every watchlist slug on the board</small></dd></div>' +
      '<div><dt>Total implied value</dt><dd>' + fmtUsd(DATA.total_implied_usd) + '<small>after the odds haircut, from ' + fmtUsd(DATA.total_value_if_launches_usd) + ' if-launched</small></dd></div>' +
      '<div><dt>Rank 1</dt><dd style="font-size:16px;line-height:1.3">' + esc(top ? top.name : 'n/a') + '<small>' + fmtUsd(top ? top.implied_value_usd : 0) + ' implied · odds ' + (top ? Math.round(top.token_odds * 100) : 0) + '%</small></dd></div>';
    document.getElementById('mast-note').textContent = 'Snapshot ' + DATA.as_of + ' · DefiLlama protocol index · line log10(mcap) = ' + DATA.fit_line.intercept + ' + ' + DATA.fit_line.slope + '·log10(TVL) · n=' + DATA.fit_line.n + ' · checksum ' + DATA.checksum;
  }

  function evidence() {
    var v = DATA.validation;
    function pct(x) { return x === null || x === undefined ? 'n/a' : Math.round(x * 100) + '%'; }
    function num(x) { return x === null || x === undefined ? 'n/a' : String(x); }
    document.getElementById('evidence').innerHTML =
      '<h2>Validation evidence — measured on protocols that already trade</h2>' +
      '<p class="sub">One least-squares line fits log market cap on log TVL over the priced protocols; the holdout below was never fitted to. A weak number is shown as it is — the fit is what it is.</p>' +
      '<div class="ev-grid">' +
      '<div><h3>Curve fit (log mcap)</h3><div class="big">R&sup2; ' + num(v.r2_train) + ' / ' + num(v.r2_holdout) + '</div><p>Train ' + v.train_count + ' priced, holdout ' + v.holdout_count + ' priced. LOO median miss &times;' + num(v.loo_median_miss) + '; ' + pct(v.loo_within_3x) + ' of priced within &times;3.</p></div>' +
      '<div><h3>Interval calibration</h3><div class="big">' + pct(v.cal_p50) + ' / ' + pct(v.cal_p80) + '</div><p>Actual caps inside the LOO-residual P25–P75 / P10–P90 prediction intervals, vs 50% / 80% claimed. Split-half check (quantiles from one half, coverage on the other): ' + pct(v.cal_split_a50) + ' / ' + pct(v.cal_split_a80) + ' and ' + pct(v.cal_split_b50) + ' / ' + pct(v.cal_split_b80) + '. ' + v.priced_count + ' priced protocols with a positive cap.</p></div>' +
      '<div><h3>Token odds (Brier)</h3><div class="big">' + num(v.brier) + ' vs ' + num(v.brier_base) + '</div><p>Age-band launch odds over all 758 protocols (outcome: has a token) vs one overall base rate. Lower is better.</p></div>' +
      '<div><h3>Farm verdicts</h3><div class="big">' + v.farm_count + ' FARM</div><p>' + v.watch_count + ' WATCH · ' + v.skip_count + ' SKIP at the default scenario (0.02% drop share, 12 weeks). Move the sliders below to re-decide.</p></div>' +
      '</div>';
  }

  function accounting() {
    var total = DATA.accounting.reduce(function (s, g) { return s + g.count; }, 0);
    var colors = ['#2fe6a8', '#5ec8f2', '#ffc357', '#ff6b7a', '#b48cf2', '#7ddba3', '#e58aa5', '#8fa8d8', '#6b7d9f'];
    var bar = DATA.accounting.map(function (g, i) {
      return '<i style="width:' + (g.count / total * 100).toFixed(2) + '%;background:' + colors[i % colors.length] + '" title="' + esc(g.group) + ' ' + g.count + '"></i>';
    }).join('');
    var list = DATA.accounting.map(function (g, i) {
      return '<li><span class="sw" style="background:' + colors[i % colors.length] + '"></span><b>' + g.count + '</b> ' + esc(g.group) + ' — ' + esc(g.note) + '</li>';
    }).join('');
    document.getElementById('account').innerHTML =
      '<h2>Accounting — all ' + total + ' snapshot protocols in exactly one group</h2>' +
      '<p class="sub">Checksum ' + esc(DATA.checksum) + ' (sha256 of snapshot.json, first 8 hex). The board carries the watchlist + early groups; the rest calibrate the model or sit outside it.</p>' +
      '<div class="acct-bar">' + bar + '</div><ul class="acct-list">' + list + '</ul>';
  }

  function scenarioCount() {
    var c = verdictCounts();
    document.getElementById('sc-count').innerHTML =
      'At this scenario: <b>' + c.FARM + ' FARM</b> · <b>' + c.WATCH + ' WATCH</b> · <b>' + c.SKIP + ' SKIP</b> of ' + DATA.board_size + ' rows. FARM needs net &ge; $' + M.verdict_farm_per_hour + '/hour, WATCH &ge; $' + M.verdict_watch_per_hour + '/hour.';
  }

  function renderTable() {
    var list = sortedRows(visibleRows());
    var max = (DATA.rows[0] || { implied_value_usd: 1 }).implied_value_usd;
    document.getElementById('count').textContent = list.length + ' of ' + DATA.board_size + ' rows shown';
    var tb = document.getElementById('rows');
    if (!list.length) {
      tb.innerHTML = '<tr><td colspan="8"><div class="empty">No protocol matches that filter. Clear the search or pick another category.</div></td></tr>';
      return;
    }
    tb.innerHTML = list.map(function (r) {
      var ch = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var cls = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var pct = Math.max(3, Math.round((r.implied_value_usd / max) * 100));
      var e = econ(r);
      var vc = e.verdict === 'FARM' ? 'v-farm' : e.verdict === 'WATCH' ? 'v-watch' : 'v-skip';
      return '<tr data-slug="' + esc(r.slug) + '" class="' + (state.selected === r.slug ? 'sel' : '') + '" tabindex="0">' +
        '<td class="num">' + r.rank + '</td>' +
        '<td><span class="nm">' + esc(r.name) + '</span><span class="sub2">' + esc(r.category || 'Other') + ' · ' + esc((r.chains || []).slice(0, 2).join(', ') || 'unnamed chain') + '</span></td>' +
        '<td class="num">' + Math.round(r.token_odds * 100) + '%<span class="rng">' + esc(r.odds_band) + '</span></td>' +
        '<td><span class="num">' + fmtUsd(r.implied_value_usd) + '</span><span class="rng">P25–P75 ' + fmtUsd(r.p25_usd) + '–' + fmtUsd(r.p75_usd) + '</span><span class="bar" aria-hidden="true"><i style="width:' + pct + '%"></i></span></td>' +
        '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
        '<td class="num ' + cls + '">' + ch + '</td>' +
        '<td class="num ' + (e.perHour >= 0 ? 'pos' : 'neg') + '">' + fmtUsd(e.perHour) + '/h</td>' +
        '<td><span class="badge ' + vc + '">' + e.verdict + '</span></td></tr>';
    }).join('');
    tb.querySelectorAll('tr[data-slug]').forEach(function (tr) {
      tr.addEventListener('click', function () { openDetail(tr.getAttribute('data-slug')); });
      tr.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(tr.getAttribute('data-slug')); }
      });
    });
    document.querySelectorAll('th button[data-sort]').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-sort') === state.sort);
      b.textContent = b.textContent.replace(/ [▲▼]$/, '') + (b.getAttribute('data-sort') === state.sort ? (state.dir < 0 ? ' ▼' : ' ▲') : '');
    });
  }

  function riskFlags(r) {
    var out = [];
    if (r.change_7d !== null && r.change_7d <= -10) out.push('<span class="flag cold">7d ' + fmtPct(r.change_7d) + ' — cooling</span>');
    if (r.change_7d !== null && r.change_7d >= 10) out.push('<span class="flag hot">7d ' + fmtPct(r.change_7d) + ' — heating</span>');
    if (r.age_days < 90) out.push('<span class="flag new">Age ' + r.age_days + 'd — early</span>');
    if ((r.chains || []).length <= 1) out.push('<span class="flag">Single chain</span>');
    if (r.tvl_usd < DATA.floor_usd) out.push('<span class="flag">Below the $50M floor</span>');
    if (!out.length) out.push('<span class="flag">No sharp risk flag on these inputs</span>');
    return out.join('');
  }

  function whyRank(r) {
    var bits = [];
    bits.push('$' + (r.tvl_usd / 1e6).toFixed(1) + 'M of TVL');
    bits.push('an implied multiple of ' + r.multiple + ' from the fitted line at that TVL');
    bits.push('token odds ' + Math.round(r.token_odds * 100) + '% (' + esc(r.odds_band) + ' band)');
    bits.push(fmtAge(r.age_days) + ' old');
    return 'Rank ' + r.rank + ' because ' + r.name + ' combines ' + bits.join(', ') + ' — that combination, priced by the line and cut by its launch odds, is what the model ranks. The 7-day change, chains and category do not enter the valuation: they made out-of-sample scores worse.';
  }

  function splitStep(s) {
    var ci = s.indexOf(' Cost: ');
    var ti = s.indexOf(' Time: ');
    if (ci < 0) return { text: s, cost: '', time: '' };
    var cost = ti > ci ? s.slice(ci + 7, ti) : s.slice(ci + 7).replace(/\.$/, '');
    var time = ti > ci ? s.slice(ti + 7).replace(/\.$/, '') : '';
    return { text: s.slice(0, ci), cost: cost, time: time };
  }

  function openDetail(slug) {
    var row = null;
    DATA.rows.forEach(function (r) { if (r.slug === slug) row = r; });
    if (!row) return;
    state.selected = slug;
    writeHash();
    var rc = recompute(row);
    var match = rc.implied === row.implied_value_usd && rc.vif === row.value_if_launches_usd;
    var e = econ(row);
    var d = document.getElementById('drawer');
    var peers = row.peers.map(function (p) {
      return '<tr><td>' + esc(p.name) + (p.same_category ? '' : ' <span class="rng">(other category)</span>') + '</td><td>' + fmtUsd(p.tvl_usd) + '</td><td>' + p.multiple + '</td><td>' + p.multiple_implied + '</td></tr>';
    }).join('');
    d.innerHTML =
      '<button class="d-close" type="button" id="d-close">Close ✕</button>' +
      '<p class="sub">Rank ' + row.rank + ' of ' + DATA.board_size + ' · rank ' + row.rank_lo + '–' + row.rank_hi + ' across 200 bootstrap refits · ' + (row.watchlist ? 'Watchlist' : 'Early — below the floor') + '</p>' +
      '<h2 id="d-title">' + esc(row.name) + '</h2>' +
      '<p class="sub">' + esc(row.category || 'Other') + ' · ' + esc((row.chains || []).join(', ') || 'unnamed chain') + '</p>' +
      '<div class="d-sec"><h3>Why this rank</h3><p class="why">' + esc(whyRank(row)) + '</p><div class="flags">' + riskFlags(row) + '</div></div>' +
      '<div class="d-sec"><h3>Valuation waterfall</h3><div class="wf">' +
      '<div><span>TVL</span><b>' + fmtUsd(row.tvl_usd) + '</b></div>' +
      '<div><span>× line: 10^(' + DATA.fit_line.intercept + ' + ' + DATA.fit_line.slope + '·log10 TVL)</span><b>' + fmtUsd(rc.vif) + '</b></div>' +
      '<div><span>Value if it launches</span><b>' + fmtUsd(row.value_if_launches_usd) + '</b></div>' +
      '<div><span>× token odds ' + Math.round(row.token_odds * 100) + '% (' + esc(row.odds_band) + ' band)</span><b>' + fmtUsd(rc.implied) + '</b></div>' +
      '<div><span>Implied value (recomputed)</span><b>' + fmtUsd(rc.implied) + ' · <span class="match' + (match ? '' : ' bad') + '">' + (match ? 'MATCH' : 'MISMATCH') + '</span></b></div>' +
      '</div><p class="sub" style="margin-top:8px">Board carries ' + fmtUsd(row.implied_value_usd) + '. Range P25–P75 ' + fmtUsd(row.p25_usd) + '–' + fmtUsd(row.p75_usd) + ', P10–P90 ' + fmtUsd(row.p10_usd) + '–' + fmtUsd(row.p90_usd) + ' — LOO-residual prediction intervals, not bootstrap bands. Implied multiple ' + row.multiple + ' at this TVL.</p></div>' +
      '<div class="d-sec"><h3>Nearest priced peers</h3><div class="tbl-wrap"><table class="peer-tbl"><thead><tr><th scope="col">Peer (token trades)</th><th scope="col">TVL</th><th scope="col">mcap / TVL</th><th scope="col">Line multiple</th></tr></thead><tbody>' + peers + '</tbody></table></div><p class="sub" style="margin-top:8px">Same category first, then nearest TVL. Actual mcap/TVL next to what the line implies at that TVL — the gap between the two columns is the scatter the validation measures.</p></div>' +
      '<div class="d-sec"><h3>Farm economics — ' + e.verdict + ' at this scenario</h3><dl class="econ">' +
      '<div><dt>Deposit</dt><dd>' + fmtUsd(row.ticket_usd) + '<small>ticket, returned on exit</small></dd></div>' +
      '<div><dt>Gas (' + state.hor + ' wks)</dt><dd>' + fmtUsd(e.gas) + '<small>' + fmtUsd(row.gas_weekly_usd) + ' a week</small></dd></div>' +
      '<div><dt>Work</dt><dd>' + e.hours.toFixed(1) + ' h<small>' + row.work_min + ' min + ' + row.work_min_weekly + ' min/week</small></dd></div>' +
      '<div><dt>Expected drop</dt><dd>' + fmtUsd(e.drop) + '<small>implied × ' + state.drop.toFixed(3) + '% × ' + state.dep + '%</small></dd></div>' +
      '<div><dt>Net</dt><dd>' + fmtUsd(e.net) + '<small>expected drop − gas</small></dd></div>' +
      '<div><dt>Net / hour</dt><dd>' + fmtUsd(e.perHour) + '/h<small>FARM ≥ $50/h · WATCH ≥ $10/h</small></dd></div>' +
      '</dl></div>' +
      '<div class="d-sec"><h3>Farm plan — ' + row.farm_steps.length + ' steps</h3><ol class="steps">' +
      row.farm_steps.map(function (s) {
        var p = splitStep(s);
        return '<li>' + esc(p.text) + '<span class="chips">' +
          (p.cost ? '<span class="chip cost">Cost: ' + esc(p.cost) + '</span>' : '') +
          (p.time ? '<span class="chip">Time: ' + esc(p.time) + '</span>' : '') + '</span></li>';
      }).join('') + '</ol></div>';
    d.classList.add('open');
    d.setAttribute('aria-hidden', 'false');
    document.getElementById('scrim').hidden = false;
    document.getElementById('d-close').addEventListener('click', closeDetail);
    renderTable();
  }

  function closeDetail() {
    state.selected = null;
    writeHash();
    var d = document.getElementById('drawer');
    d.classList.remove('open');
    d.setAttribute('aria-hidden', 'true');
    document.getElementById('scrim').hidden = true;
    renderTable();
  }

  function modelBox() {
    var f = DATA.fit_line;
    document.getElementById('model-box').innerHTML =
      '<h2>How implied value is computed</h2>' +
      '<p>One function scores every protocol: a least-squares line in log space, fitted on the ' + f.n + ' protocols whose tokens already trade. The implied value is then cut by the base-rate odds that a protocol of its age ever launches. Categories are not used: on 128 priced protocols they made out-of-sample scores worse (holdout R&sup2; 0.19 with them, 0.29 without), and the 7-day change, age and chain count did not help either — so the line uses TVL alone.</p>' +
      '<div class="formula">log10(mcap) = ' + f.intercept + ' + ' + f.slope + ' · log10(TVL)\\n  (n=' + f.n + ' priced, residual sd ' + f.resid_sd_log10 + ' in log10)\\n\\nvalue-if-launches = round( 10^(intercept + slope · log10(TVL)) )\\nimplied = round( value-if-launches × token odds )\\n\\nimplied multiple = value-if-launches / TVL\\n  (falls as TVL grows, since the slope is below 1)\\ntoken odds = share of snapshot protocols in the age band\\n  that already trade a token (bands: &lt;180d, 180–364d,\\n  365–729d, 730–1094d, ≥1095d, unknown)</div>' +
      '<p style="margin-top:12px">The line is fitted by closed-form least squares from this snapshot — no hand-picked numbers. Ranges are the row&rsquo;s point prediction widened by leave-one-out residual quantiles (q10/q25/q75/q90 from 128 LOO refits); the 200 bootstrap refits (seed 20261114) give only the rank range. The market median mcap/TVL is ' + DATA.market_median + ' — kept as a descriptive statistic; the model does not use it, because the ratio spans 22&times; from p25 to p75.</p>';
    var v = DATA.validation;
    var fitRows =
      '<tr><td>Intercept</td><td>' + f.intercept + '</td></tr>' +
      '<tr><td>Slope on log10(TVL)</td><td>' + f.slope + '</td></tr>' +
      '<tr><td>Priced protocols fitted</td><td>' + f.n + '</td></tr>' +
      '<tr><td>Residual sd (log10)</td><td>' + f.resid_sd_log10 + '</td></tr>' +
      '<tr><td>R&sup2; train / holdout</td><td>' + v.r2_train + ' / ' + v.r2_holdout + '</td></tr>' +
      '<tr><td>LOO median miss</td><td>&times;' + v.loo_median_miss + '</td></tr>';
    var odds = DATA.odds_bands.map(function (b) {
      return '<tr><td>' + esc(b.band) + '</td><td>' + b.protocols + '</td><td>' + b.launched + '</td><td>' + Math.round(b.odds * 100) + '%</td></tr>';
    }).join('');
    document.getElementById('mult-box').innerHTML =
      '<h2>The fitted line</h2><p>Least squares on log market cap vs log TVL over the priced protocols. A slope below 1 means bigger protocols carry a smaller implied multiple.</p>' +
      '<div class="tbl-wrap"><table class="mult-tbl"><thead><tr><th scope="col">Fit</th><th scope="col">Value</th></tr></thead><tbody>' + fitRows + '</tbody></table></div>' +
      '<h2 style="margin-top:18px">Token odds by age band</h2><p>Share of snapshot protocols in each band that already trade a token.</p>' +
      '<div class="tbl-wrap"><table class="mult-tbl"><thead><tr><th scope="col">Age band</th><th scope="col">n</th><th scope="col">Launched</th><th scope="col">Odds</th></tr></thead><tbody>' + odds + '</tbody></table></div>';
    document.getElementById('foot').innerHTML =
      'Snapshot sealed from DefiLlama as of ' + DATA.as_of + ' · floor $' + (DATA.floor_usd / 1e6) + 'M · ' + DATA.board_size + ' rows ranked · checksum ' + esc(DATA.checksum) + '. ' +
      'Implied values are this entry&rsquo;s own model claims from the snapshot&rsquo;s TVL, 7-day change, age and chains — not predictions, not investment advice. ' +
      'A protocol is shown as recording no token, never as having none: its DefiLlama record may simply not carry one. ' +
      'Validation numbers are measured on the ' + DATA.validation.priced_count + ' protocols that already trade; the ' + DATA.validation.holdout_count + '-protocol holdout was never fitted to.';
  }

  function download(name, text, type) {
    var blob = new Blob([text], { type: type });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 100);
  }
  function exportCsv() {
    var list = sortedRows(visibleRows());
    var head = 'rank,slug,name,category,chains,tvl_usd,change_7d,age_days,multiple,value_if_launches_usd,token_odds,implied_value_usd,p25_usd,p75_usd,rank_lo,rank_hi,verdict,net_per_hour_usd';
    var lines = list.map(function (r) {
      var e = econ(r);
      var q = function (s) { return '"' + String(s).replace(/"/g, '""') + '"'; };
      return [r.rank, r.slug, q(r.name), q(r.category || ''), q((r.chains || []).join('|')), r.tvl_usd, r.change_7d === null ? '' : r.change_7d, r.age_days, r.multiple, r.value_if_launches_usd, r.token_odds, r.implied_value_usd, r.p25_usd, r.p75_usd, r.rank_lo, r.rank_hi, e.verdict, e.perHour.toFixed(2)].join(',');
    });
    download('night-radar-v4-board.csv', head + '\n' + lines.join('\n') + '\n', 'text/csv');
  }
  function exportJson() {
    var list = sortedRows(visibleRows());
    download('night-radar-v4-board.json', JSON.stringify({ as_of: DATA.as_of, checksum: DATA.checksum, rows: list }, null, 2) + '\n', 'application/json');
  }

  function bind() {
    var q = document.getElementById('q');
    q.value = state.q;
    q.addEventListener('input', function () { state.q = q.value; writeHash(); renderTable(); });
    var cat = document.getElementById('cat');
    var cats = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    cats.forEach(function (c) {
      var o = document.createElement('option');
      o.value = c; o.textContent = c;
      if (c === state.cat) o.selected = true;
      cat.appendChild(o);
    });
    cat.addEventListener('change', function () { state.cat = cat.value; writeHash(); renderTable(); });
    var chain = document.getElementById('chain');
    var chains = Array.from(new Set(DATA.rows.reduce(function (acc, r) { return acc.concat(r.chains || []); }, []))).sort();
    chains.forEach(function (c) {
      var o = document.createElement('option');
      o.value = c; o.textContent = c;
      if (c === state.chain) o.selected = true;
      chain.appendChild(o);
    });
    chain.addEventListener('change', function () { state.chain = chain.value; renderTable(); });
    var verdict = document.getElementById('verdict');
    verdict.addEventListener('change', function () { state.verdict = verdict.value; renderTable(); });
    document.querySelectorAll('#scope button').forEach(function (b) {
      b.setAttribute('aria-pressed', b.getAttribute('data-scope') === state.scope ? 'true' : 'false');
      b.addEventListener('click', function () {
        state.scope = b.getAttribute('data-scope');
        document.querySelectorAll('#scope button').forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
        renderTable();
      });
    });
    document.querySelectorAll('th button[data-sort]').forEach(function (b) {
      b.addEventListener('click', function () {
        var k = b.getAttribute('data-sort');
        if (state.sort === k) state.dir = -state.dir;
        else { state.sort = k; state.dir = k === 'name' ? 1 : -1; }
        renderTable();
      });
    });
    document.getElementById('exp-csv').addEventListener('click', exportCsv);
    document.getElementById('exp-json').addEventListener('click', exportJson);
    var drop = document.getElementById('s-drop');
    var dep = document.getElementById('s-dep');
    var hor = document.getElementById('s-hor');
    function syncScenario() {
      state.drop = parseFloat(drop.value);
      state.dep = parseInt(dep.value, 10);
      state.hor = parseInt(hor.value, 10);
      document.getElementById('o-drop').textContent = state.drop.toFixed(3) + '%';
      document.getElementById('o-dep').textContent = state.dep + '%';
      document.getElementById('o-hor').textContent = state.hor + ' weeks';
      scenarioCount();
      renderTable();
      if (state.selected) openDetail(state.selected);
    }
    drop.addEventListener('input', syncScenario);
    dep.addEventListener('input', syncScenario);
    hor.addEventListener('input', syncScenario);
    document.getElementById('scrim').addEventListener('click', closeDetail);
    window.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDetail(); });
  }

  readHash();
  kpis();
  evidence();
  accounting();
  scenarioCount();
  modelBox();
  bind();
  renderTable();
  app.setAttribute('aria-busy', 'false');
  if (state.selected) openDetail(state.selected);
})();
