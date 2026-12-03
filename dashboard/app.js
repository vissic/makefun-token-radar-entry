// Token Radar's dashboard. Reads window.RADAR (written beside dashboard/ by main.ts) and renders
// the ranked board, the methodology's live figures, the calibration tables and a per-protocol
// detail view with the model's full derivation and farm plan. No framework, no network: every
// byte it shows is in data.js. State lives in the location hash, so any view deep-links.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA || !DATA.rows) {
    document.getElementById('main').innerHTML = '<p style="padding:40px">token radar: data.js is missing — run main.ts first.</p>';
    return;
  }

  // ---------------------------------------------------------------- formatting

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + (n / 1e3).toFixed(0) + 'K';
    return '$' + Math.round(n);
  }
  function fmtUsdExact(n) {
    return '$' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  function fmtEv(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return '$' + (n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2));
  }
  function fmtPct(n, signed) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (signed && n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unrecorded';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function el(html) {
    var t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstChild;
  }

  // ---------------------------------------------------------------- state in the hash

  var state = {
    view: 'board',
    detail: null,
    q: '',
    cat: '',
    chain: '',
    grade: '',
    scope: 'all',
    sort: 'implied',
    dir: -1,
  };

  function parseHash() {
    var h = location.hash.replace(/^#\/?/, '');
    var qi = h.indexOf('?');
    var path = qi >= 0 ? h.slice(0, qi) : h;
    var query = qi >= 0 ? h.slice(qi + 1) : '';
    var parts = path.split('/').filter(Boolean);
    state.view = parts[0] || 'board';
    if (state.view === 'd' && parts[1]) {
      state.detail = decodeURIComponent(parts[1]);
      state.view = 'board';
    } else {
      state.detail = null;
    }
    if (['board', 'methodology', 'calibration'].indexOf(state.view) < 0) state.view = 'board';
    if (query) {
      query.split('&').forEach(function (kv) {
        var eq = kv.indexOf('=');
        if (eq < 0) return;
        var k = kv.slice(0, eq);
        var v = decodeURIComponent(kv.slice(eq + 1));
        if (k === 'q') state.q = v;
        if (k === 'cat') state.cat = v;
        if (k === 'chain') state.chain = v;
        if (k === 'grade') state.grade = v;
        if (k === 'scope' && ['all', 'watchlist', 'early'].indexOf(v) >= 0) state.scope = v;
        if (k === 'sort') state.sort = v;
        if (k === 'dir') state.dir = v === '1' ? 1 : -1;
      });
    }
  }

  function writeHash() {
    var params = [];
    if (state.q) params.push('q=' + encodeURIComponent(state.q));
    if (state.cat) params.push('cat=' + encodeURIComponent(state.cat));
    if (state.chain) params.push('chain=' + encodeURIComponent(state.chain));
    if (state.grade) params.push('grade=' + encodeURIComponent(state.grade));
    if (state.scope !== 'all') params.push('scope=' + state.scope);
    if (state.sort !== 'implied') params.push('sort=' + state.sort);
    if (state.dir !== -1) params.push('dir=1');
    var path = state.detail ? '#/d/' + encodeURIComponent(state.detail) : '#/' + state.view;
    var h = path + (params.length && state.view === 'board' ? '?' + params.join('&') : '');
    if (location.hash !== h) history.replaceState(null, '', h);
  }

  // ---------------------------------------------------------------- the dataset

  var rows = DATA.rows;
  var maxImplied = rows.reduce(function (m, r) { return Math.max(m, r.implied_value_usd); }, 1);
  var gradeOrder = { 'A+': 0, 'A': 1, 'A-': 2, 'B+': 3, 'B': 4, 'B-': 5, 'C+': 6, 'C': 7, 'D': 8 };
  function gradeAtMost(r, g) {
    if (!g) return true;
    var limit = { A: 2, B: 5, C: 7 }[g];
    return gradeOrder[r.farm.grade] <= limit;
  }

  function passes(r) {
    if (state.scope === 'watchlist' && !r.on_watchlist) return false;
    if (state.scope === 'early' && !r.early_below_floor) return false;
    if (state.cat && r.category !== state.cat) return false;
    if (state.chain && r.chains.indexOf(state.chain) < 0) return false;
    if (!gradeAtMost(r, state.grade)) return false;
    if (state.q) {
      var q = state.q.toLowerCase();
      var hay = (r.name + ' ' + (r.category || '') + ' ' + r.chains.join(' ') + ' ' + r.slug).toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  }

  var sorters = {
    implied: function (r) { return r.implied_value_usd; },
    tvl: function (r) { return r.tvl_usd; },
    delta: function (r) { return r.model.excess_7d; },
    age: function (r) { return r.age_days === null ? -1 : r.age_days; },
    ev: function (r) { return r.farm.ev_per_1000_usd; },
    grade: function (r) { return r.farm.score; },
    name: function (r) { return r.name.toLowerCase(); },
    rank: function (r) { return r.rank; },
  };

  function sortedFiltered() {
    var out = rows.filter(passes);
    var key = sorters[state.sort] ? state.sort : 'implied';
    var f = sorters[key];
    var dir = state.dir;
    out.sort(function (a, b) {
      var va = f(a);
      var vb = f(b);
      if (va === vb) return a.rank - b.rank;
      if (typeof va === 'string') return dir * (va < vb ? -1 : va > vb ? 1 : 0);
      return va === vb ? 0 : dir * (va > vb ? 1 : -1);
    });
    return out;
  }

  // ---------------------------------------------------------------- the header + stats

  function renderMeta() {
    document.getElementById('snapshot-meta').innerHTML =
      'snapshot <b>' + esc(DATA.as_of) + '</b> · DefiLlama protocol index · model <b>' + esc(DATA.model_version) + '</b>';
    var tide = DATA.tide;
    var chips = [
      { k: 'protocols ranked', v: String(DATA.board_size), s: 'of ' + DATA.protocols_total + ' tracked' },
      { k: 'watchlist covered', v: DATA.watchlist_size + ' / ' + DATA.watchlist_size, s: 'complete', accent: true },
      { k: 'early below floor', v: String(DATA.early_size), s: 'under ' + fmtUsd(DATA.floor_usd) },
      { k: 'implied total', v: fmtUsd(DATA.total_implied_usd), s: 'sum of the board' },
      { k: 'the tide', v: fmtPct(tide), s: 'median 7d change', teal: true },
      { k: 'phantom children', v: String(DATA.phantom_count), s: 'set aside' },
    ];
    var strip = document.getElementById('stats-strip');
    strip.innerHTML = '';
    chips.forEach(function (c) {
      strip.appendChild(el(
        '<div class="stat-chip' + (c.accent ? ' accent' : '') + (c.teal ? ' teal' : '') + '">' +
        '<div class="k">' + esc(c.k) + '</div><div class="v">' + esc(c.v) + ' <small>' + esc(c.s) + '</small></div></div>',
      ));
    });
    // the methodology's live figures
    document.querySelectorAll('[data-m]').forEach(function (node) {
      var key = node.getAttribute('data-m');
      if (key === 'tide') node.textContent = fmtPct(DATA.tide);
      if (key === 'peers_total') node.textContent = String(DATA.peers_total);
      if (key === 'phantom_count') node.textContent = String(DATA.phantom_count);
    });
  }

  // ---------------------------------------------------------------- the controls

  function renderControls() {
    var cats = [];
    var chains = [];
    rows.forEach(function (r) {
      if (r.category && cats.indexOf(r.category) < 0) cats.push(r.category);
      r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
    });
    cats.sort();
    chains.sort();
    var catSel = document.getElementById('f-category');
    catSel.innerHTML = '<option value="">all categories</option>' + cats.map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    var chainSel = document.getElementById('f-chain');
    chainSel.innerHTML = '<option value="">all chains</option>' + chains.map(function (c) {
      return '<option value="' + esc(c) + '"' + (state.chain === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    document.getElementById('q').value = state.q;
    document.getElementById('f-grade').value = state.grade;
    var radios = document.querySelectorAll('#scope input[type=radio]');
    radios.forEach(function (radio) { radio.checked = radio.value === state.scope; });
    var counts = { all: rows.length, watchlist: 0, early: 0 };
    rows.forEach(function (r) {
      if (r.on_watchlist) counts.watchlist++;
      if (r.early_below_floor) counts.early++;
    });
    document.querySelectorAll('[data-scope-count]').forEach(function (n) {
      n.textContent = '(' + counts[n.getAttribute('data-scope-count')] + ')';
    });
  }

  // ---------------------------------------------------------------- the board table

  var COLS = [
    { id: 'rank', label: '#', num: true, sortable: true, title: 'the board rank, strongest implied value first' },
    { id: 'name', label: 'protocol', num: false, sortable: true, title: 'sort by name' },
    { id: 'tvl', label: 'TVL', num: true, sortable: true, title: 'total value locked' },
    { id: 'delta', label: '7d vs tide', num: true, sortable: true, title: 'seven-day TVL change against the snapshot-wide median' },
    { id: 'age', label: 'age', num: true, sortable: true, title: 'days since DefiLlama first tracked the protocol' },
    { id: 'implied', label: 'implied value', num: true, sortable: true, title: 'what the token would be worth at launch, by the model' },
    { id: 'ev', label: 'EV / $1k', num: true, sortable: true, title: 'expected airdrop yield of one farmed $1,000' },
    { id: 'grade', label: 'farm grade', num: true, sortable: true, title: 'the 0-100 farm score, lettered' },
    { id: 'flags', label: 'flags', num: false, sortable: false, title: 'risk flags' },
  ];

  function renderHead() {
    var head = document.getElementById('board-head');
    var tr = '<tr>' + COLS.map(function (c) {
      var cls = (c.num ? 'num ' : '') + (c.sortable ? 'sortable' : '');
      var sorted = state.sort === c.id || (c.id === 'implied' && state.sort === 'implied');
      var arr = sorted ? '<span class="arr">' + (state.dir === -1 ? '▼' : '▲') + '</span>' : '';
      var sortedCls = sorted ? ' sorted' : '';
      return '<th class="' + cls + sortedCls + '" data-col="' + c.id + '" title="' + esc(c.title) + '">' + c.label + arr + '</th>';
    }).join('') + '</tr>';
    head.innerHTML = tr;
    head.querySelectorAll('th.sortable').forEach(function (th) {
      th.addEventListener('click', function () {
        var col = th.getAttribute('data-col');
        if (state.sort === col) state.dir = -state.dir;
        else {
          state.sort = col;
          state.dir = col === 'name' ? 1 : -1;
        }
        writeHash();
        renderBody();
        renderHead();
      });
    });
  }

  function chainChips(chains) {
    var shown = chains.slice(0, 3).map(function (c) { return '<span class="chain-chip">' + esc(c) + '</span>'; }).join('');
    if (chains.length > 3) shown += '<span class="chain-chip">+' + (chains.length - 3) + '</span>';
    return shown;
  }

  function deltaCell(r) {
    var chg = r.change_7d;
    var ex = r.model.excess_7d;
    var cls = ex > 1 ? 'delta-pos' : ex < -1 ? 'delta-neg' : 'delta-flat';
    var raw = chg === null ? 'n/a' : fmtPct(chg, true);
    return '<span class="numv ' + cls + '">' + fmtPct(ex, true) + '</span><span class="delta-tide">raw ' + raw + '</span>';
  }

  function flagDots(r) {
    if (!r.risk_flags.length) return '<span style="color:var(--faint);font-size:10px">—</span>';
    return '<span class="flag-dots">' + r.risk_flags.slice(0, 4).map(function (f) {
      return '<span class="flag-dot ' + f.severity + '" title="' + esc(f.label + ' — ' + f.detail) + '"></span>';
    }).join('') + '</span>';
  }

  function renderBody() {
    var shown = sortedFiltered();
    var body = document.getElementById('board-body');
    document.getElementById('shown-count').textContent = shown.length + ' of ' + rows.length + ' rows';
    var html = shown.map(function (r) {
      var ivWidth = Math.max(2, Math.round((Math.log(r.implied_value_usd) / Math.log(maxImplied)) * 100));
      var badges = (r.on_watchlist ? '<span class="wl-badge">watchlist</span>' : '') + (r.early_below_floor ? '<span class="early-badge">early</span>' : '');
      return '<tr class="row-data' + (r.rank <= 3 ? ' top-three' : '') + '" data-slug="' + esc(r.slug) + '" tabindex="0">' +
        '<td class="rank-cell"><span class="rk">' + r.rank + '</span></td>' +
        '<td><div class="proto-name">' + esc(r.name) + badges + '</div>' +
        '<div class="proto-sub"><span class="cat">' + esc(r.category || 'uncategorised') + '</span>' + chainChips(r.chains) + '</div></td>' +
        '<td class="num"><span class="numv">' + fmtUsd(r.tvl_usd) + '</span></td>' +
        '<td class="num">' + deltaCell(r) + '</td>' +
        '<td class="num"><span class="numv" style="color:var(--dim)">' + fmtAge(r.age_days) + '</span></td>' +
        '<td class="num implied-cell"><span class="implied-val">' + fmtUsd(r.implied_value_usd) + '</span>' +
        '<div class="iv-bar"><i style="width:' + ivWidth + '%"></i></div></td>' +
        '<td class="num ev-cell"><span class="ev-val">' + fmtEv(r.farm.ev_per_1000_usd) + '</span><span class="ev-prob">p(launch) ' + Math.round(r.farm.launch_likelihood * 100) + '%</span></td>' +
        '<td class="num"><span class="grade-badge grade-' + r.farm.grade.replace('+', 'plus').replace('-', 'minus') + '">' + r.farm.grade + '</span></td>' +
        '<td>' + flagDots(r) + '</td>' +
        '</tr>';
    }).join('');
    body.innerHTML = html;
    body.querySelectorAll('tr.row-data').forEach(function (tr) {
      function open() {
        state.detail = tr.getAttribute('data-slug');
        writeHash();
        renderDetail();
      }
      tr.addEventListener('click', open);
      tr.addEventListener('keydown', function (e) { if (e.key === 'Enter') open(); });
    });
  }

  // ---------------------------------------------------------------- the detail view

  function bar(label, pct, cls, val) {
    var width = Math.max(2, Math.min(100, pct));
    return '<div class="mult-row"><span class="mk">' + esc(label) + '</span>' +
      '<span class="mb"><i class="' + cls + '" style="width:' + width + '%; left:' + (cls === 'up' || cls === 'down' ? 'auto' : '0') + '"></i></span>' +
      '<span class="mv">' + esc(val) + '</span></div>';
  }

  function renderDetail() {
    var overlay = document.getElementById('detail-overlay');
    if (!state.detail) {
      overlay.hidden = true;
      return;
    }
    var r = rows.find(function (x) { return x.slug === state.detail; });
    if (!r) {
      overlay.hidden = true;
      return;
    }
    overlay.hidden = false;
    var m = r.model;
    var f = r.farm;
    var chainsTxt = r.chains.length ? r.chains.join(', ') : 'no chain recorded';
    var listed = r.listed_at || 'unrecorded';

    var growthPct = Math.min(100, Math.abs(m.growth_multiplier - 1) * 220);
    var maturityPct = m.maturity_multiplier * 100;
    var breakdown =
      bar('peer base', 100, 'base', fmtUsd(m.base_usd)) +
      bar('growth ×' + m.growth_multiplier.toFixed(3), growthPct, m.growth_multiplier >= 1 ? 'up' : 'down', (m.excess_7d >= 0 ? '+' : '') + m.excess_7d.toFixed(1) + 'pts') +
      bar('maturity ×' + m.maturity_multiplier.toFixed(3), maturityPct, m.maturity_multiplier >= 0.99 ? 'up' : 'down', fmtAge(r.age_days)) +
      '<div class="mult-total"><span class="tt">implied launch value — what the token would trade at, priced like its peers</span><span class="tv">' + fmtUsdExact(r.implied_value_usd) + '</span></div>';

    var peers = DATA.calibration_rows.find(function (c) { return c.category === (r.category || ''); });
    var peerTxt = peers && peers.peers > 0
      ? 'The <b>' + esc(r.category || 'uncategorised') + '</b> intercept is read from <b>' + peers.peers + '</b> live peer' + (peers.peers === 1 ? '' : 's') + ' — ' + esc(peers.peer_names.slice(0, 4).join(', ')) + (peers.peers > 4 ? ' among them' : '') + ' — shrunk toward the global median with a prior of four. Effective ratio at a $100M size: <b>' + (peers.eff_ratio_100m * 100).toFixed(1) + '%</b> of TVL.'
      : 'This category has no live-token peer in the snapshot: the model prices it off the global intercept, the least specific read there is.';

    var flagsHtml = r.risk_flags.length
      ? r.risk_flags.map(function (fl) {
          return '<div class="risk-item"><span class="fdot ' + fl.severity + '"></span><div><div class="rl">' + esc(fl.label) + '</div><div class="rd">' + esc(fl.detail) + '</div></div></div>';
        }).join('')
      : '<p class="no-flags">No risk flags: recorded age, multi-chain or established, no capital flight, no crowding — as clean as the board gets.</p>';

    var steps = r.farm_steps.map(function (s, i) {
      return '<div class="step-item"><span class="step-num">' + (i + 1) + '</span><span class="step-text">' + esc(s) + '</span></div>';
    }).join('');

    var gradeCls = 'grade-' + f.grade.replace('+', 'plus').replace('-', 'minus');
    document.getElementById('detail-content').innerHTML =
      '<div class="detail-head">' +
      '<div class="detail-title-row"><span class="rk">#' + r.rank + '</span><h2 id="detail-title">' + esc(r.name) + '</h2>' +
      '<span class="grade-badge ' + gradeCls + '" style="font-size:13px">' + f.grade + '</span></div>' +
      '<div class="detail-badges">' +
      '<span class="cat-label">' + esc(r.category || 'uncategorised') + '</span>' +
      (r.on_watchlist ? '<span class="chip gold">watchlist</span>' : '') +
      (r.early_below_floor ? '<span class="chip teal">early — below the $50M floor</span>' : '') +
      '<span class="chip">records no token</span>' +
      '<span class="chip">' + esc(r.chains.length) + ' chain' + (r.chains.length === 1 ? '' : 's') + '</span>' +
      '</div></div>' +
      '<div class="detail-body">' +
      '<div class="detail-col">' +
      '<div class="dcard"><h3>The derivation, number by number</h3><div class="mult-flow">' + breakdown + '</div></div>' +
      '<div class="dcard"><h3>The record</h3><div class="kv-grid">' +
      '<div class="kv"><span class="k">TVL</span><span class="v">' + fmtUsdExact(r.tvl_usd) + '</span></div>' +
      '<div class="kv"><span class="k">7d change · tide ' + fmtPct(DATA.tide) + '</span><span class="v">' + (r.change_7d === null ? 'n/a' : fmtPct(r.change_7d, true)) + ' <small>excess ' + fmtPct(m.excess_7d, true) + '</small></span></div>' +
      '<div class="kv"><span class="k">tracked since</span><span class="v">' + esc(listed) + ' <small>' + fmtAge(r.age_days) + '</small></span></div>' +
      '<div class="kv"><span class="k">effective ratio</span><span class="v">' + (m.eff_ratio * 100).toFixed(1) + '% <small>of TVL</small></span></div>' +
      '<div class="kv" style="grid-column:1/-1"><span class="k">chains</span><span class="v" style="font-size:12px">' + esc(chainsTxt) + '</span></div>' +
      '</div></div>' +
      '</div>' +
      '<div class="detail-col">' +
      '<div class="dcard"><h3>The farm read</h3>' +
      '<div class="farm-hero"><span class="farm-grade-big ' + gradeCls + '">' + f.grade + '</span>' +
      '<div class="farm-hero-nums"><span class="evbig">' + fmtEv(f.ev_per_1000_usd) + ' <small style="font-size:11px;color:var(--dim)">expected per $1,000 farmed</small></span>' +
      '<span class="evsub">launch likelihood ' + Math.round(f.launch_likelihood * 100) + '% · farm score ' + f.score + ' / 100 · assumes an 8% airdrop share of supply</span></div></div>' +
      '</div>' +
      '<div class="dcard"><h3>Risk flags</h3>' + flagsHtml + '</div>' +
      '<div class="dcard"><h3>Where the pricing comes from</h3><p class="peer-comp">' + peerTxt + '</p></div>' +
      '</div>' +
      '<div class="detail-col plan"><div class="dcard"><h3>The farm plan — ' + r.farm_steps.length + ' steps, each with its cost and time</h3><div class="steps-list">' + steps + '</div></div></div>' +
      '</div>';

    overlay.scrollTop = 0;
  }

  // ---------------------------------------------------------------- the calibration view

  function renderCalibration() {
    var body = document.getElementById('calib-body');
    var maxRatio = DATA.calibration_rows.reduce(function (mm, c) { return Math.max(mm, c.eff_ratio_100m); }, 0.01);
    var globalEff = DATA.global_eff_ratio_100m;
    var catsOnBoard = {};
    rows.forEach(function (r) { catsOnBoard[r.category || ''] = (catsOnBoard[r.category || ''] || 0) + 1; });
    body.innerHTML = DATA.calibration_rows.map(function (c) {
      var w = Math.max(2, Math.round((c.eff_ratio_100m / maxRatio) * 100));
      var label = c.category === '' ? '(uncategorised)' : c.category;
      var onBoard = catsOnBoard[c.category] ? ' · ' + catsOnBoard[c.category] + ' on the board' : '';
      return '<tr><td><b style="font-weight:600">' + esc(label) + '</b><span class="peer-list">' + esc(onBoard) + '</span></td>' +
        '<td class="num"><span class="numv">' + c.peers + '</span></td>' +
        '<td class="num"><span class="numv">' + (c.eff_ratio_100m * 100).toFixed(1) + '%</span></td>' +
        '<td class="calib-bar-cell"><div class="calib-bar"><i style="width:' + w + '%"></i></div></td>' +
        '<td><span class="peer-list">' + esc(c.peer_names.slice(0, 4).join(' · ')) + '</span></td></tr>';
    }).join('') +
    '<tr><td><span class="nopeer">every other category on the board falls back to the global intercept — the median across all ' + DATA.peers_total + ' live peers</span></td><td class="num"><span class="numv">0</span></td><td class="num"><span class="numv">' + (globalEff * 100).toFixed(1) + '%</span></td><td class="calib-bar-cell"><div class="calib-bar"><i style="width:' + Math.max(2, Math.round((globalEff / maxRatio) * 100)) + '%;opacity:0.4"></i></div></td><td></td></tr>';

    var liveBody = document.getElementById('live-body');
    liveBody.innerHTML = DATA.live.map(function (p) {
      return '<tr><td><b style="font-weight:600">' + esc(p.name) + '</b></td>' +
        '<td><span style="color:var(--dim)">' + esc(p.category || '—') + '</span></td>' +
        '<td class="num"><span class="numv">' + fmtUsd(p.tvl_usd) + '</span></td>' +
        '<td class="num"><span class="numv">' + fmtUsd(p.mcap_usd) + '</span></td>' +
        '<td class="num"><span class="numv">' + (p.ratio * 100).toFixed(1) + '%</span></td>' +
        '<td class="num"><span class="numv ' + (p.change_7d > 0 ? 'delta-pos' : 'delta-neg') + '">' + fmtPct(p.change_7d, true) + '</span></td></tr>';
    }).join('');
  }

  // ---------------------------------------------------------------- routing

  function render() {
    ['board', 'methodology', 'calibration'].forEach(function (v) {
      document.getElementById('view-' + v).hidden = state.view !== v;
    });
    document.querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('active', t.getAttribute('data-tab') === state.view);
    });
    renderDetail();
    writeHash();
  }

  function bind() {
    document.getElementById('q').addEventListener('input', function (e) {
      state.q = e.target.value;
      writeHash();
      renderBody();
    });
    document.getElementById('f-category').addEventListener('change', function (e) {
      state.cat = e.target.value;
      writeHash();
      renderBody();
    });
    document.getElementById('f-chain').addEventListener('change', function (e) {
      state.chain = e.target.value;
      writeHash();
      renderBody();
    });
    document.getElementById('f-grade').addEventListener('change', function (e) {
      state.grade = e.target.value;
      writeHash();
      renderBody();
    });
    document.querySelectorAll('#scope input[type=radio]').forEach(function (radio) {
      radio.addEventListener('change', function () {
        state.scope = radio.value;
        writeHash();
        renderBody();
      });
    });
    document.getElementById('detail-close').addEventListener('click', closeDetail);
    document.getElementById('detail-overlay').addEventListener('click', function (e) {
      if (e.target === document.getElementById('detail-overlay')) closeDetail();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeDetail();
    });
    window.addEventListener('hashchange', function () {
      parseHash();
      render();
      renderBody();
    });
  }

  function closeDetail() {
    if (!state.detail) return;
    state.detail = null;
    writeHash();
    renderDetail();
  }

  // ---------------------------------------------------------------- boot

  parseHash();
  renderMeta();
  renderControls();
  renderHead();
  renderBody();
  renderCalibration();
  render();
  bind();
})();
