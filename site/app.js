/* Market Setups — static site. Reads data/*.json written by pipeline/refresh.py. No external calls. */
(function () {
  'use strict';

  // ------------------------------------------------------------------ helpers
  const app = document.getElementById('app');
  const cache = {};
  function getJSON(path) {
    if (!cache[path]) cache[path] = fetch('data/' + path, {cache: 'no-cache'}).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
    return cache[path];
  }
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'style') e.style.cssText = v; // CSSOM, allowed under the CSP (style attributes are not)
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return e;
  }
  const safeHref = (u) => (typeof u === 'string' && /^https?:\/\//.test(u) ? u : null);
  const px = (v) => v == null || v === '' ? '—' : Math.abs(v) < 1 ? Number(v).toFixed(4) : Math.abs(v) < 10 ? Number(v).toFixed(3) : Number(v).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
  const usd = (v, d = 2) => v == null ? '—' : (v < 0 ? '−$' : '$') + Math.abs(v).toLocaleString('en-US', {minimumFractionDigits: d, maximumFractionDigits: d});
  const pct = (v, d = 1) => v == null ? '—' : (v * 100).toFixed(d) + '%';
  const chg = (v) => v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2) + '%';
  const int = (v) => v == null ? '—' : Number(v).toLocaleString('en-US');
  const Rf = (v) => v == null ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(2) + 'R';
  const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const assetPath = (s) => 'asset/' + s.replace('/', '_') + '.json';
  const link = (s) => '#/a/' + encodeURIComponent(s);
  const STATUS = {
    triggered: ['ok', 'Entry triggered'], waiting: ['warn', 'Waiting for a break'], forming: ['', 'Range forming'],
    too_tight: ['bad', 'Stop too tight'], no_data: ['bad', 'No data'], error: ['bad', 'Fetch failed'],
  };
  const pill = (status) => { const [c, t] = STATUS[status] || ['', status]; return h('span', {class: 'pill ' + c, text: t}); };
  function loading() { app.replaceChildren(h('div', {class: 'skeleton', style: 'height:40px'}), h('div', {class: 'skeleton', style: 'height:300px'})); }
  function failed(msg) { app.replaceChildren(h('div', {class: 'card empty', text: msg})); }
  function oddsbar(t, s, n) {
    if (t == null) return h('div', {class: 'oddsbar', title: 'No odds'});
    return h('div', {class: 'oddsbar', role: 'img', 'aria-label': `Target first ${pct(t)}, stop first ${pct(s)}, neither ${pct(n)}`},
      h('span', {class: 't', style: `width:${t * 100}%`}), h('span', {class: 's', style: `width:${s * 100}%`}), h('span', {class: 'n', style: `width:${n * 100}%`}));
  }

  // sortable table: cols [{key, label, right, fmt(row) -> node|string, sort(row)}]
  function table(rows, cols, opts = {}) {
    let sort = opts.sort || null;
    const tbody = h('tbody');
    const ths = cols.map((c) => {
      const th = h('th', {class: c.right ? 'r' : '', scope: 'col', tabindex: '0', text: c.label});
      const go = () => { sort = {key: c.key, dir: sort && sort.key === c.key ? -sort.dir : (c.right ? -1 : 1)}; draw(); };
      th.addEventListener('click', go);
      th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      return th;
    });
    function draw() {
      const col = sort && cols.find((c) => c.key === sort.key);
      const val = (r) => (col.sort ? col.sort(r) : r[col.key]);
      const rs = sort ? [...rows].sort((a, b) => { const x = val(a), y = val(b); return ((x == null) - (y == null)) || (x < y ? -1 : x > y ? 1 : 0) * sort.dir; }) : rows;
      ths.forEach((th, i) => th.setAttribute('aria-sort', sort && cols[i].key === sort.key ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'));
      tbody.replaceChildren(...(rs.length ? rs.slice(0, opts.limit || 5000).map((r) => h('tr', {}, ...cols.map((c) => {
        const v = c.fmt ? c.fmt(r) : r[c.key];
        const td = h('td', {class: (c.right ? 'r ' : '') + (c.cls ? c.cls(r) : '')});
        td.append(v instanceof Node ? v : document.createTextNode(v == null ? '' : String(v)));
        return td;
      }))) : [h('tr', {}, h('td', {colspan: cols.length, class: 'empty', text: opts.empty || 'Nothing matches.'}))]));
    }
    draw();
    return h('div', {class: 'tablewrap' + (opts.tall ? ' tall' : '')}, h('table', {}, h('thead', {}, h('tr', {}, ...ths)), tbody));
  }
  const symCell = (r) => h('a', {class: 'symlink', href: link(r.symbol), text: r.symbol});
  const tags = (arr) => h('span', {}, ...(arr || []).map((t) => h('span', {class: 'tag', text: t})));

  function tooltip(box) { const t = h('div', {class: 'tip', hidden: true}); box.append(t); return t; }
  function placeTip(tip, box, x, y) {
    tip.hidden = false;
    const W = box.clientWidth, tw = tip.offsetWidth;
    tip.style.left = Math.max(0, Math.min(W - tw, x + 14 > W - tw ? x - tw - 14 : x + 14)) + 'px';
    tip.style.top = Math.max(0, y) + 'px';
  }
  // re-render charts on resize
  const redraws = new Set();
  let rto;
  window.addEventListener('resize', () => { clearTimeout(rto); rto = setTimeout(() => redraws.forEach((f) => f()), 150); });
  function chart(box, draw) { const f = () => { if (box.isConnected) draw(); else redraws.delete(f); }; redraws.add(f); requestAnimationFrame(f); return box; }

  // ------------------------------------------------------------------ status bar
  getJSON('summary.json').then((s) => {
    const ageH = (Date.now() - Date.parse(s.run_at_utc)) / 36e5;
    document.getElementById('status-text').textContent = `Updated ${s.run_at_et} ET` + (s.partial ? ' · partial data' : '');
    document.getElementById('status-dot').classList.toggle('stale', ageH > 30 || s.partial);
  }).catch(() => { document.getElementById('status-text').textContent = 'No data yet'; });

  // ------------------------------------------------------------------ sizing + risk (the pack's Budget and Risk rules)
  function size(a, account, riskPct, cfg) {
    const coin = a.board && a.board.class === 'Crypto';
    const step = coin ? 1e-6 : 1;
    const fl = (x) => Math.floor(x / step + 1e-9) * step;
    const cents = (x) => Math.round(x * 100) / 100;
    const maxLoss = cents(account * riskPct / 100);
    const rps = a.entry - a.stop, entry = a.entry;
    const caps = [
      {limit: 'Max loss', how: `${usd(maxLoss)} ÷ ${px(rps)} risk per unit`, qty: fl(maxLoss / rps)},
      {limit: 'Position cap', how: `${cfg.max_position_pct}% of ${usd(account, 0)} ÷ ${px(entry)}`, qty: fl(account * cfg.max_position_pct / 100 / entry)},
      {limit: 'Max order', how: `${cfg.max_order_pct}% of ${usd(account, 0)} ÷ ${px(entry)}`, qty: fl(account * cfg.max_order_pct / 100 / entry)},
      {limit: 'Cash', how: `${usd(account, 0)} less ${cfg.cash_buffer_pct}% buffer ÷ ${px(entry)}`, qty: fl(account * (1 - cfg.cash_buffer_pct / 100) / entry)},
    ];
    const qty = Math.min(...caps.map((c) => c.qty));
    caps.forEach((c) => { c.binds = c.qty === qty; });
    const loss = cents(qty * rps), gain = cents(qty * (a.target - entry)), cost = cents(qty * entry);
    const daily = cents(account * cfg.max_daily_loss_pct / 100);
    const rr = Math.round((a.target - entry) / rps * 100) / 100;
    const reasons = [];
    if (!(qty > 0)) reasons.push(`Stop too far for this max loss: one ${coin ? 'unit' : 'share'} risks ${px(rps)}`);
    if (loss > maxLoss + 1e-9) reasons.push('Loss at stop over the max loss');
    if (loss > daily + 1e-9) reasons.push('Loss at stop over the daily loss limit');
    if (rr < cfg.min_reward_risk) reasons.push(`Reward:risk below ${cfg.min_reward_risk}`);
    const jc = cfg.journal;
    if (jc) {
      const share = 2 * (coin ? jc.cost_pct_crypto : jc.cost_pct_stock) / 100 * entry / rps;
      if (share > jc.max_cost_share_pct / 100) reasons.push(`Costs eat ${Math.round(share * 100)}% of the risk (limit ${jc.max_cost_share_pct}%): the stop is too tight to pay for the round trip`);
    }
    if (!coin && a.entry_time && (a.entry_time < cfg.no_entries_before || a.entry_time > cfg.no_entries_after))
      reasons.push(`Entry at ${a.entry_time} is outside the ${cfg.no_entries_before}–${cfg.no_entries_after} window`);
    return {coin, maxLoss, qty: coin ? Math.round(qty * 1e6) / 1e6 : qty, caps, loss, gain, cost, daily, rr, cashAfter: cents(account - cost),
      verdict: reasons.length ? 'BLOCK' : 'PASS', reasons};
  }

  function barEnd(t) { const [hh, mm] = t.split(':').map(Number); const m = hh * 60 + mm + 5; return m >= 1440 ? '24:00' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
  function barSlot(t, coin) { const [hh, mm] = t.split(':').map(Number); return ((hh * 60 + mm - (coin ? 0 : 570)) + 1440) % 1440 / 5; }
  // what the session's own bars after the entry did: first touch of target or stop (both in one bar counts as stop)
  function soFar(d, coin) {
    if (d.status !== 'triggered') return null;
    for (const b of d.bars || []) {
      if (barSlot(b.time, coin) <= d.entry_slot) continue;
      if (b.low <= d.stop) return {hit: 'stop', time: barEnd(b.time)};
      if (b.high >= d.target) return {hit: 'target', time: barEnd(b.time)};
    }
    return {hit: null, last: (d.bars || []).length ? d.bars[d.bars.length - 1].close : null};
  }

  // ------------------------------------------------------------------ pages
  const pages = {};

  pages.overview = async function () {
    const [s, cov, opps] = await Promise.all([getJSON('summary.json'), getJSON('covered.json'), getJSON('opps.json')]);
    const all = s.classes.reduce((a, c) => ({scanned: a.scanned + c.scanned, fired: a.fired + c.fired}), {scanned: 0, fired: 0});
    const trig = cov.filter((c) => c.status === 'triggered');
    const open = trig.filter((c) => !(c.so_far && c.so_far.hit)), hitT = trig.filter((c) => c.so_far && c.so_far.hit === 'target').length, hitS = trig.length - open.length - hitT;
    const lean = trig.filter((c) => c.p_target != null && c.p_target / (c.p_target + c.p_stop) - 0.5 >= 0.05).length;
    const kc = (c) => s.classes.find((x) => x.class === c) || {scanned: 0, fired: 0};
    const rank = (c) => c.status !== 'triggered' ? 2 : c.so_far && c.so_far.hit ? 1 : 0;
    const plans = [...cov].sort((a, b) => rank(a) - rank(b) || (b.p_target || 0) - (a.p_target || 0));
    let filter = '';
    const oppsBox = h('div');
    const drawOpps = () => oppsBox.replaceChildren(table(opps.filter((o) => !filter || o.class === filter), [
      {key: 'symbol', label: 'Ticker', fmt: symCell}, {key: 'class', label: 'Class'},
      {key: 'signals', label: 'Signals', fmt: (r) => tags(r.signals), sort: (r) => r.signals.length},
      {key: 'close', label: 'Close', right: true, fmt: (r) => px(r.close)},
      {key: 'chg_1d_pct', label: '1 day', right: true, fmt: (r) => chg(r.chg_1d_pct), cls: (r) => cls(r.chg_1d_pct)},
      {key: 'rsi', label: 'RSI', right: true, fmt: (r) => r.rsi == null ? '—' : r.rsi.toFixed(1)},
      {key: 'dollar_vol_m', label: '$ vol (M)', right: true, fmt: (r) => r.dollar_vol_m == null ? '—' : int(Math.round(r.dollar_vol_m))},
      {key: 'p_target', label: 'Odds', fmt: (r) => r.p_target == null ? (r.covered ? 'no entry' : '') : `${pct(r.p_target)} / ${pct(r.p_stop)}`},
    ], {tall: true, empty: 'No chart fired a setup in this class.'}));
    drawOpps();
    const seg = h('div', {class: 'seg', role: 'group', 'aria-label': 'Asset class'}, ...['', 'Stock', 'Metal ETF', 'Crypto'].map((c) =>
      h('button', {'aria-pressed': c === filter ? 'true' : 'false', text: c || 'All', onclick: (e) => { filter = c; seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false')); drawOpps(); }})));

    const setupBox = h('div', {class: 'chart', role: 'img', 'aria-label': 'Number of charts matching each setup'});
    chart(setupBox, () => barsH(setupBox, s.setups.map((x) => ({label: x.setup, value: x.charts}))));

    app.replaceChildren(
      h('section', {}, h('h1', {text: 'Today’s setups across stocks, gold, silver and crypto'}),
        h('p', {class: 'lead', style: 'margin-top:8px'}, h('b', {text: int(all.fired)}), ' of ', h('b', {text: int(all.scanned)}), ' charts matched at least one rule. ',
          h('b', {text: int(trig.length)}), ' of ', h('b', {text: int(cov.length)}), ` covered assets triggered an entry this session: ${hitT} have already reached the target, ${hitS} the stop, and `, h('b', {text: int(open.length)}), ' are still open; ',
          h('b', {text: int(lean)}), lean === 1 ? ' leans' : ' lean', ' toward the target by more than 5 points in the replays.'),
        h('p', {class: 'disclaimer', style: 'margin-top:12px', text: 'A setup is a chart matching a mechanical rule, not a recommendation. Odds come from replaying each asset’s own last ~60 days; the future can differ. Paper trading only.'})),
      h('section', {class: 'grid g-kpi'},
        kpi('Stocks scanned', int(kc('Stock').scanned), `${int(kc('Stock').fired)} fired · most traded at $5+`),
        kpi('Gold & silver ETFs', int(kc('Metal ETF').scanned), `${int(kc('Metal ETF').fired)} fired`),
        kpi('Coins', int(kc('Crypto').scanned), `${int(kc('Crypto').fired)} fired`),
        kpi('Opening-range breakouts', int(s.orb_hits), `by 10:15 AM ET on ${s.orb_day || '—'}`),
        kpi('Open trade plans', int(open.length), `${int(trig.length)} triggered · ${hitT} target · ${hitS} stop`)),
      h('section', {class: 'card'},
        h('div', {class: 'card-head'}, h('div', {}, h('h2', {text: 'Trade plans'}), h('p', {class: 'muted small', text: 'Watchlist, gold, silver, coins and the most-traded breakouts. Bar: target first / stop first / neither, from 10,000 replays. Click for the full pipeline.'}))),
        h('div', {class: 'grid g-cards'}, ...plans.map(planCard))),
      h('section', {class: 'grid g-2'},
        h('div', {class: 'card'}, h('h2', {text: 'Which rules fired'}), h('p', {class: 'muted small', style: 'margin-bottom:10px', text: 'Charts matching each rule; one chart can match several.'}), setupBox),
        h('div', {class: 'card'}, h('h2', {text: 'How the odds split'}), h('p', {class: 'muted small', style: 'margin-bottom:10px', text: 'Every triggered plan’s simulated target-first vs stop-first share. Above the line leans to the target.'}),
          (() => { const b = h('div', {class: 'chart', role: 'img', 'aria-label': 'Scatter of target-first versus stop-first probability for each live plan'}); chart(b, () => scatterOdds(b, trig)); return b; })())),
      h('section', {class: 'card'}, h('div', {class: 'card-head'}, h('div', {}, h('h2', {text: 'Opportunities: every chart that fired'}),
        h('p', {class: 'muted small', text: 'Most signals first, then dollar volume. That favours busy charts, not better ones; on a broad up-day a large share of the market fires at once.'})), seg), oppsBox));
  };

  function kpi(label, big, sub) { return h('div', {class: 'card kpi'}, h('div', {class: 'label', text: label}), h('div', {class: 'big', text: big}), h('div', {class: 'sub', text: sub})); }

  function planCard(c) {
    const lv = (l, v) => h('div', {}, l, h('b', {text: v}));
    return h('a', {class: 'card plan', href: link(c.symbol)},
      h('div', {class: 'top'}, h('span', {class: 'sym', text: c.symbol}),
        c.cost_blocked && !(c.so_far && c.so_far.hit) ? h('span', {class: 'pill bad', text: 'Blocked: costs', title: `Round-trip costs would be ${Math.round(c.cost_share * 100)}% of the risk`}) :
        c.so_far && c.so_far.hit ? h('span', {class: 'pill ' + (c.so_far.hit === 'target' ? 'ok' : 'bad'), text: `${c.so_far.hit === 'target' ? 'Hit target' : 'Hit stop'} ${c.so_far.time}`}) : pill(c.status)),
      h('div', {class: 'xs muted', text: `${c.class} · ${c.why} · ${c.session}`}),
      c.status === 'triggered'
        ? h('div', {class: 'levels'}, lv('Entry', px(c.entry)), lv('Stop', px(c.stop)), lv('Target', px(c.target)))
        : h('div', {class: 'small muted', text: c.error ? c.error : c.status === 'waiting' ? 'Range set, no close above its high yet.' : c.status === 'forming' ? 'Opening range still forming.' : ''}),
      oddsbar(c.p_target, c.p_stop, c.p_neither),
      h('div', {class: 'xs muted', text: c.p_target != null ? `Target ${pct(c.p_target)} · stop ${pct(c.p_stop)} · record ${c.hist_target}/${c.hist_stop}/${c.hist_close} of ${c.hist_triggered}` : (c.verdict || '')}));
  }

  pages.stocks = async function () {
    const [board, cov] = await Promise.all([getJSON('board.json'), getJSON('covered.json')]);
    const covSet = new Set(cov.map((c) => c.symbol));
    const rows = board.filter((b) => b.class === 'Stock');
    let f = '', q = '';
    const box = h('div');
    const draw = () => box.replaceChildren(table(rows.filter((r) => (!q || r.symbol.includes(q)) &&
      (!f || (f === '*' ? r.setups.length || r.orb_at : f === 'orb' ? r.orb_at : f === 'cov' ? covSet.has(r.symbol) : r.setups.includes(f)))), [
      {key: 'symbol', label: 'Ticker', fmt: symCell}, {key: 'close', label: 'Close', right: true, fmt: (r) => px(r.close)},
      {key: 'chg_1d_pct', label: '1 day', right: true, fmt: (r) => chg(r.chg_1d_pct), cls: (r) => cls(r.chg_1d_pct)},
      {key: 'chg_20d_pct', label: '20 days', right: true, fmt: (r) => chg(r.chg_20d_pct), cls: (r) => cls(r.chg_20d_pct)},
      {key: 'rsi', label: 'RSI', right: true, fmt: (r) => r.rsi == null ? '—' : r.rsi.toFixed(1)},
      {key: 'dollar_vol_m', label: '$ vol (M)', right: true, fmt: (r) => int(Math.round(r.dollar_vol_m || 0))},
      {key: 'setups', label: 'Setups', fmt: (r) => tags(r.setups), sort: (r) => r.setups.length},
      {key: 'orb_at', label: 'Opening-range break', fmt: (r) => r.orb_at || ''},
      {key: 'cov', label: 'Plan', fmt: (r) => covSet.has(r.symbol) ? h('a', {href: link(r.symbol), text: 'Full plan →'}) : '', sort: (r) => covSet.has(r.symbol)},
    ], {tall: true, sort: {key: 'dollar_vol_m', dir: -1}}));
    const sel = h('select', {'aria-label': 'Filter by setup', onchange: (e) => { f = e.target.value; draw(); }},
      ...[['', 'All stocks'], ['*', 'Any setup fired'], ['cov', 'Has a full plan'], ['orb', 'Opening-range breakout'], ['20-day breakout'], ['Bull flag'], ['Reclaimed 20-day avg'], ['Oversold (RSI<30)'], ['Oversold bounce']]
        .map(([v, t]) => h('option', {value: v, text: t || v})));
    const search = h('input', {type: 'search', placeholder: 'Find ticker', 'aria-label': 'Find ticker', oninput: (e) => { q = e.target.value.trim().toUpperCase(); draw(); }});
    draw();
    app.replaceChildren(h('h1', {text: 'Stocks'}),
      h('p', {class: 'lead', text: `The ${int(rows.length)} most-traded US stocks at $5 or more, scanned for daily setups and the opening-range breakout. Stocks with a full plan link to it.`}),
      h('section', {class: 'card'}, h('div', {class: 'toolbar'}, sel, search), box));
  };

  pages.metals = async function () {
    const cov = await getJSON('covered.json');
    const ms = cov.filter((c) => c.class === 'Metal ETF');
    const docs = await Promise.all(ms.map((m) => getJSON(assetPath(m.symbol)).catch(() => null)));
    app.replaceChildren(h('h1', {text: 'Gold & Silver'}),
      h('p', {class: 'lead', text: 'Through their ETFs, GLD and SLV, which trade like stocks: the same daily scans, the same opening-range plan and the same replay odds.'}),
      h('section', {class: 'grid g-2'}, ...ms.map((m, i) => assetSummaryCard(m, docs[i]))));
  };

  pages.crypto = async function () {
    const cov = await getJSON('covered.json');
    const cs = cov.filter((c) => c.class === 'Crypto');
    app.replaceChildren(h('h1', {text: 'Crypto'}),
      h('p', {class: 'lead', text: 'Coins trade around the clock, so the opening range here is the first 15 minutes after 00:00 UTC, and a session is the UTC day. Same rule, stop and replay method as stocks (see Method).'}),
      h('section', {class: 'grid g-cards'}, ...cs.map(planCard)),
      h('section', {class: 'card'}, h('h2', {text: 'All coins'}), table(cs, [
        {key: 'symbol', label: 'Coin', fmt: symCell}, {key: 'close', label: 'Last daily close', right: true, fmt: (r) => px(r.close)},
        {key: 'status', label: 'Status', fmt: (r) => pill(r.status)},
        {key: 'entry', label: 'Entry', right: true, fmt: (r) => px(r.entry)}, {key: 'stop', label: 'Stop', right: true, fmt: (r) => px(r.stop)},
        {key: 'p_target', label: 'Target first', right: true, fmt: (r) => pct(r.p_target)}, {key: 'p_stop', label: 'Stop first', right: true, fmt: (r) => pct(r.p_stop)},
        {key: 'setups', label: 'Daily setups', fmt: (r) => tags(r.setups), sort: (r) => r.setups.length},
      ], {sort: {key: 'p_target', dir: -1}})),
      h('p', {class: 'muted small', text: 'To change the coin list, edit "coins" in config.json in the site’s repository; the next refresh picks it up.'}));
  };

  function assetSummaryCard(m, d) {
    const box = h('div', {class: 'chart', role: 'img', 'aria-label': m.symbol + ' daily closes with 20-day average'});
    if (d) chart(box, () => dailyChart(box, d.closes, 220));
    const b = (d && d.board) || {};
    return h('div', {class: 'card'},
      h('div', {class: 'card-head'}, h('div', {}, h('h2', {}, h('a', {href: link(m.symbol), text: m.symbol === 'GLD' ? 'Gold · GLD' : m.symbol === 'SLV' ? 'Silver · SLV' : m.symbol})), h('div', {class: 'muted small', text: `RSI ${b.rsi ?? '—'} · 1 day `}, h('span', {class: cls(b.chg_1d_pct), text: chg(b.chg_1d_pct)}), ' · 20 days ', h('span', {class: cls(b.chg_20d_pct), text: chg(b.chg_20d_pct)}))),
        h('div', {style: 'text-align:right'}, h('div', {style: 'font-size:26px;font-weight:700', class: 'num', text: px(b.close)}), pill(m.status))),
      box, h('div', {style: 'margin-top:10px'}, tags(b.setups && b.setups.length ? b.setups : ['No daily setup'])),
      h('div', {style: 'margin-top:10px'}, oddsbar(m.p_target, m.p_stop, m.p_neither)),
      h('p', {class: 'small', style: 'margin-top:8px'}, h('a', {href: link(m.symbol), text: 'Open the full trade pipeline →'})));
  }

  pages.news = async function () {
    const news = await getJSON('news.json');
    const tickers = [...new Set(news.map((n) => n.ticker))].sort();
    let t = '', g = '', q = '';
    const box = h('div');
    const draw = () => {
      const rows = news.filter((n) => (!t || n.ticker === t) && (!g || n.tags.includes(g)) && (!q || n.title.toLowerCase().includes(q)));
      box.replaceChildren(table(rows, [
        {key: 'time_et', label: 'ET', fmt: (r) => r.time_et.slice(5)}, {key: 'ticker', label: 'Ticker', fmt: (r) => h('a', {href: link(r.ticker), text: r.ticker})},
        {key: 'title', label: 'Headline', fmt: (r) => safeHref(r.link) ? h('a', {href: r.link, target: '_blank', rel: 'noopener noreferrer', text: r.title}) : r.title},
        {key: 'tags', label: 'Tags', fmt: (r) => tags(r.tags), sort: (r) => r.tags.join()},
      ], {tall: true, sort: {key: 'time_et', dir: -1}, empty: 'No headlines match.'}));
    };
    draw();
    app.replaceChildren(h('h1', {text: 'News'}),
      h('p', {class: 'lead', text: `${int(news.length)} headlines from the last 24 hours on everything that fired, the covered assets, gold, silver and the coins. A headline is a lead, not a fact: read the story before acting.`}),
      h('section', {class: 'card'}, h('div', {class: 'toolbar'},
        h('select', {'aria-label': 'Ticker', onchange: (e) => { t = e.target.value; draw(); }}, h('option', {value: '', text: 'All tickers'}), ...tickers.map((x) => h('option', {value: x, text: x}))),
        h('select', {'aria-label': 'Tag', onchange: (e) => { g = e.target.value; draw(); }}, ...['', 'earnings', 'analyst', 'deal', 'macro', 'regulatory', 'halt'].map((x) => h('option', {value: x, text: x || 'Any tag'}))),
        h('input', {type: 'search', placeholder: 'Search headlines', 'aria-label': 'Search headlines', oninput: (e) => { q = e.target.value.toLowerCase(); draw(); }})), box));
  };

  pages.scorecard = async function () {
    const sc = await getJSON('scorecard.json').catch(() => null);
    const head = [h('h1', {text: 'Scorecard: did the plans work?'}),
      h('p', {class: 'lead', text: 'Every plan from the 10:20 AM ET run is logged, then settled at a later run against what the market actually did. Results are net of estimated costs, and plans too tight to pay their costs are blocked.'})];
    if (!sc || !sc.started) {
      app.replaceChildren(...head, h('section', {class: 'card empty', text: 'The journal starts with the next 10:20 AM ET weekday run. The first results appear the morning after.'}));
      return;
    }
    const R = sc.rule, A = sc.actionable;
    const cmp = (label, f) => h('tr', {}, h('td', {text: label}), h('td', {class: 'r', text: R.n ? f(R) : '—'}), h('td', {class: 'r', text: A.n ? f(A) : '—'}));
    const usd0 = (v) => usd(v, 0);
    const early = R.n < 200;
    const eqBox = h('div', {class: 'chart', role: 'img', 'aria-label': 'Cumulative result in R, rule record and actionable'});
    chart(eqBox, () => equityChart(eqBox, R.equity || [], A.equity || [], sc.per_r));
    const calBox = h('div', {class: 'chart', role: 'img', 'aria-label': 'Predicted versus actual target-first rate'});
    chart(calBox, () => calibChart(calBox, sc.calibration));
    const grp = (rows) => table(rows, [
      {key: 'group', label: 'Group'}, {key: 'n', label: 'Trades', right: true},
      {key: 'win_rate', label: 'Win rate', right: true, fmt: (r) => pct(r.win_rate)},
      {key: 'avg_r', label: 'Avg R', right: true, fmt: (r) => Rf(r.avg_r), cls: (r) => cls(r.avg_r)},
      {key: 'total_r', label: 'Total R', right: true, fmt: (r) => Rf(r.total_r), cls: (r) => cls(r.total_r)},
      {key: 'dollars', label: `$ at ${usd0(sc.per_r)}/R`, right: true, fmt: (r) => usd0(r.dollars), cls: (r) => cls(r.dollars)}], {empty: 'No settled trades yet.'});
    let tally = 'rule';
    const logBox = h('div');
    const drawLog = () => logBox.replaceChildren(table(sc.log.filter((r) => tally === 'all' || (tally === 'rule' ? r.status === 'settled' : tally === 'blocked' ? r.status === 'blocked' : r.status === 'settled' && r.act_r_net != null && r.act_r_net !== '' && !(r.act_cost_share > (sc.blocked.limit_pct || 100) / 100))), [
      {key: 'day', label: 'Session'}, {key: 'symbol', label: 'Ticker', fmt: symCell}, {key: 'class', label: 'Class'},
      {key: 'published_et', label: 'Published ET'},
      {key: 'status', label: 'Status', fmt: (r) => r.status === 'settled' ? (r.outcome || '') : r.status === 'no_trade' ? 'no trigger' : r.status === 'blocked' ? `blocked: costs ${Math.round((r.cost_share || 0) * 100)}% of risk` : r.status},
      {key: 'entry_time', label: 'Entry at'}, {key: 'entry', label: 'Entry', right: true, fmt: (r) => px(r.entry)},
      {key: 'exit_time', label: 'Exit at'}, {key: 'exit', label: 'Exit', right: true, fmt: (r) => px(r.exit)},
      {key: 'r_net', label: 'Rule R', right: true, fmt: (r) => r.r_net == null || r.r_net === '' ? '' : Rf(+r.r_net), cls: (r) => cls(+r.r_net), sort: (r) => r.r_net === '' ? null : +r.r_net},
      {key: 'act_r_net', label: 'Actionable R', right: true, fmt: (r) => r.act_r_net == null || r.act_r_net === '' ? '' : Rf(+r.act_r_net), cls: (r) => cls(+r.act_r_net), sort: (r) => r.act_r_net === '' ? null : +r.act_r_net},
      {key: 'p_target', label: 'Predicted', right: true, fmt: (r) => r.p_target ? pct(+r.p_target) : ''}],
      {tall: true, sort: {key: 'day', dir: -1}, empty: 'Nothing in this view yet.'}));
    drawLog();
    const seg = h('div', {class: 'seg', role: 'group', 'aria-label': 'Which trades'}, ...[['rule', 'Rule record'], ['act', 'Actionable'], ['blocked', 'Blocked'], ['all', 'Everything logged']].map(([v, t]) =>
      h('button', {'aria-pressed': v === tally ? 'true' : 'false', text: t, onclick: (e) => { tally = v; seg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false')); drawLog(); }})));
    app.replaceChildren(...head,
      h('p', {class: 'disclaimer', style: 'margin-top:4px', text: early
        ? `Early days: ${int(R.n)} settled trades since ${sc.started}. Below about 200 trades (roughly 4–8 weeks) one good or bad day can swing everything; read these as a log, not a verdict.`
        : `${int(R.n)} settled trades since ${sc.started}. Past results, net of assumed costs; the future can differ.`}),
      sc.timing && sc.timing.stock_sessions ? h('p', {class: 'small ' + (sc.timing.on_time < sc.timing.stock_sessions ? 'down' : 'muted'), style: 'margin:-4px 0 4px',
        text: `Publish timing: ${sc.timing.on_time} of ${sc.timing.stock_sessions} stock sessions went out by 10:45 AM ET. GitHub sometimes starts scheduled runs hours late; late snapshots are logged with their real publish time (see the trade log), and "actionable" then means still open at that later time.`}) : null,
      sc.blocked && sc.blocked.n ? h('p', {class: 'small muted', style: 'margin:0 0 4px',
        text: `Cost filter: ${int(sc.blocked.n)} plans were blocked because round-trip costs exceeded ${sc.blocked.limit_pct}% of their risk. Left out of both tallies; had they been traded they would have made ${Rf(sc.blocked.would_r)} (${usd(sc.blocked.would_r * sc.per_r, 0)}).`}) : null,
      h('section', {class: 'grid g-kpi'},
        kpi('Rule record', R.n ? Rf(R.total_r) : '—', R.n ? `${int(R.n)} trades · ${usd0(R.dollars)} at ${usd0(sc.per_r)}/R` : 'no settled trades yet'),
        kpi('Actionable', A.n ? Rf(A.total_r) : '—', A.n ? `${int(A.n)} trades · ${usd0(A.dollars)}` : 'no settled trades yet'),
        kpi('Win rate (rule)', R.n ? pct(R.win_rate) : '—', R.n ? `${R.target} target · ${R.stop} stop · ${R.close} close` : ''),
        kpi('Worst drawdown (rule)', R.n ? (R.max_dd_r < 0 ? Rf(R.max_dd_r) : 'None yet') : '—', R.n && R.max_dd_r < 0 ? usd0(R.max_dd_dollars) : 'peak-to-trough, by session'),
        kpi('Waiting to settle', int(sc.pending), `last settled ${sc.last_settled || '—'}`)),
      h('section', {class: 'grid g-2'},
        h('div', {class: 'card'}, h('h2', {text: 'Running total, in R'}),
          h('p', {class: 'muted small', style: 'margin-bottom:10px', text: `Summed by session, net of costs. 1R = ${usd0(sc.per_r)} at the site’s default $5,000 and 1% (not compounded).`}), eqBox,
          h('div', {class: 'legend'}, h('span', {}, h('span', {class: 'sw', style: 'background:var(--accent)'}), 'Rule record'), h('span', {}, h('span', {class: 'sw', style: 'background:var(--neutral)'}), 'Actionable'))),
        h('div', {class: 'card'}, h('h2', {text: 'Rule record vs actionable'}),
          h('p', {class: 'muted small', style: 'margin-bottom:10px', text: 'Rule record: every trigger in a published session; it tests the method. Actionable: only plans still open when the page went out, entered at the price the page showed; it is what a reader could have traded.'}),
          h('table', {}, h('thead', {}, h('tr', {}, h('th', {text: ''}), h('th', {class: 'r', text: 'Rule record'}), h('th', {class: 'r', text: 'Actionable'}))),
            h('tbody', {}, cmp('Trades', (x) => int(x.n)), cmp('Win rate', (x) => pct(x.win_rate)), cmp('Average R', (x) => Rf(x.avg_r)),
              cmp('Total R, net', (x) => Rf(x.total_r)), cmp('Total R, before costs', (x) => Rf(x.total_r_gross)),
              cmp('Profit factor', (x) => x.profit_factor == null ? '—' : x.profit_factor.toFixed(2)),
              cmp('Worst drawdown', (x) => Rf(x.max_dd_r)), cmp('Sharpe (daily, annualised)', (x) => x.sharpe == null ? 'needs 5+ days' : x.sharpe.toFixed(2)),
              cmp('In dollars', (x) => usd0(x.dollars)))))),
      h('section', {class: 'grid g-2'},
        h('div', {class: 'card'}, h('h2', {text: 'By asset class'}), h('h3', {class: 'small muted', text: 'Rule record', style: 'margin:6px 0'}), grp(sc.rule_by_class),
          h('h3', {class: 'small muted', text: 'Actionable', style: 'margin:12px 0 6px'}), grp(sc.act_by_class)),
        h('div', {class: 'card'}, h('h2', {text: 'By why it was covered'}), h('h3', {class: 'small muted', text: 'Rule record', style: 'margin:6px 0'}), grp(sc.rule_by_why),
          h('h3', {class: 'small muted', text: 'Actionable', style: 'margin:12px 0 6px'}), grp(sc.act_by_why))),
      h('section', {class: 'card'}, h('h2', {text: 'Were the odds right?'}),
        h('p', {class: 'muted small', style: 'margin-bottom:10px', text: 'Plans grouped by the Time Machine’s predicted chance of reaching the target first, against how often they actually did. Points on the dashed line mean the predictions were accurate; small groups are noisy.'}), calBox),
      h('section', {class: 'card'}, h('div', {class: 'card-head'}, h('div', {}, h('h2', {text: 'Trade log'}),
        h('p', {class: 'muted small'}, `Costs assumed per side: stocks and ETFs ${sc.costs.stock_pct}%, crypto ${sc.costs.crypto_pct}%. Exit times marked * used the last bar available. `, h('a', {href: 'data/journal.csv', download: 'journal.csv', text: 'Download the full journal (CSV)'}))), seg), logBox));
  };

  function equityChart(box, rule, act, perR) {
    if (!rule.length) { box.replaceChildren(h('p', {class: 'empty', text: 'No settled sessions yet.'})); return; }
    const H = 260, m = {t: 12, r: 14, b: 26};
    const {svg, W} = svgIn(box, H);
    const parse = (s) => new Date(s.day + 'T00:00:00Z');
    const all = rule.concat(act);
    const y = d3.scaleLinear().domain(d3.extent(all.map((p) => p.r).concat([0]))).nice().range([H - m.b, m.t]);
    const left = leftAxis(svg, y, W, m.r, (v) => Rf(v), 5);
    const days = d3.extent(all, parse);
    const x = days[0].getTime() === days[1].getTime() ? d3.scaleUtc().domain([d3.utcDay.offset(days[0], -1), d3.utcDay.offset(days[1], 1)]).range([left, W - m.r]) : d3.scaleUtc().domain(days).range([left, W - m.r]);
    const uniq = [...new Set(all.map((p) => p.day))].map((d) => new Date(d + 'T00:00:00Z'));
    const ax = d3.axisBottom(x).tickFormat(d3.utcFormat('%b %-d')).tickSizeOuter(0);
    if (uniq.length <= 8) ax.tickValues(uniq); else ax.ticks(W < 500 ? 3 : 6);
    svg.append('g').attr('transform', `translate(0,${H - m.b})`).call(ax);
    svg.append('line').attr('x1', left).attr('x2', W - m.r).attr('y1', y(0)).attr('y2', y(0)).style('stroke', css('--line'));
    const tip = tooltip(box);
    [[act, css('--neutral'), 'Actionable'], [rule, css('--accent'), 'Rule record']].forEach(([pts, col, name]) => {
      if (!pts.length) return;
      svg.append('path').datum(pts).attr('d', d3.line().x((p) => x(parse(p))).y((p) => y(p.r))).attr('fill', 'none').style('stroke', col).attr('stroke-width', 2);
      svg.selectAll(null).data(pts).join('circle').attr('cx', (p) => x(parse(p))).attr('cy', (p) => y(p.r)).attr('r', pts.length > 40 ? 2 : 4).style('fill', col)
        .on('pointermove', (ev, p) => { tip.textContent = `${name} · ${p.day}: ${Rf(p.r)} (${usd(p.r * perR, 0)})`; const [a, b] = d3.pointer(ev, box); placeTip(tip, box, a, b - 30); })
        .on('pointerleave', () => { tip.hidden = true; });
    });
  }

  function calibChart(box, rows) {
    if (!rows.length) { box.replaceChildren(h('p', {class: 'empty', text: 'No settled predictions yet.'})); return; }
    const H = 260, m = {t: 12, r: 14, b: 34};
    const {svg, W} = svgIn(box, H);
    const mx = Math.max(0.7, d3.max(rows, (r) => Math.max(r.predicted, r.actual)) + 0.05);
    const y = d3.scaleLinear().domain([0, mx]).range([H - m.b, m.t]);
    const left = leftAxis(svg, y, W, m.r, d3.format('.0%'), 4);
    const x = d3.scaleLinear().domain([0, mx]).range([left, W - m.r]);
    svg.append('g').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(5).tickFormat(d3.format('.0%')));
    svg.append('text').attr('x', W - m.r).attr('y', H - 4).attr('text-anchor', 'end').text('predicted →');
    svg.append('text').attr('x', left + 4).attr('y', m.t + 10).text('↑ actual');
    svg.append('line').attr('x1', x(0)).attr('y1', y(0)).attr('x2', x(mx)).attr('y2', y(mx)).style('stroke', css('--neutral')).attr('stroke-dasharray', '4 4');
    const rr = d3.scaleSqrt().domain([0, d3.max(rows, (r) => r.n)]).range([3, 14]);
    const tip = tooltip(box);
    svg.selectAll('circle').data(rows).join('circle').attr('cx', (r) => x(r.predicted)).attr('cy', (r) => y(r.actual)).attr('r', (r) => rr(r.n))
      .style('fill', css('--accent')).style('fill-opacity', 0.6).style('stroke', css('--accent'))
      .on('pointermove', (ev, r) => { tip.textContent = `Predicted ${r.bin}: ${r.n} plans, predicted ${pct(r.predicted)}, actual ${pct(r.actual)}`; const [a, b] = d3.pointer(ev, box); placeTip(tip, box, a, b - 30); })
      .on('pointerleave', () => { tip.hidden = true; });
  }

  pages.about = async function () {
    const s = await getJSON('summary.json').catch(() => ({}));
    const p = (t) => h('p', {text: t, style: 'margin-bottom:10px'});
    app.replaceChildren(h('h1', {text: 'Method'}),
      h('section', {class: 'card'}, h('h2', {text: 'What runs, and when'}),
        p('Twice each weekday, at about 9:05 and 10:20 AM New York time, a scheduled job reinstalls the open-source Day Trader skill pack and runs its own tools on free Yahoo Finance data:'),
        h('ol', {}, h('li', {text: 'Scanner: every US common stock from Nasdaq Trader’s lists; the most-traded at $5 or more, plus GLD, SLV and the coins, get the daily-chart rules (20-day closing-high breakout, bull flag, reclaimed 20-day average, oversold, oversold bounce). After 10:15 AM it also finds opening-range breakouts.'}),
          h('li', {text: 'Trade plan for each covered asset: the opening range is the first 15 minutes; entry is the first 5-minute bar to close above its high; the stop is the range midpoint rounded down to the cent; the target is one times the risk (1R).'}),
          h('li', {text: 'Time Machine: the rest of the session is rebuilt 10,000 times (seed 19) from the asset’s own 5-minute bars at that time of day over its last ~59 sessions, and the same rule is replayed on every one of those real sessions.'}),
          h('li', {text: 'Sizing and risk check run in your browser with the pack’s rules: whole shares (fractional units for coins) inside your max loss, position cap, max order and cash after a buffer; PASS or BLOCK on max loss, daily loss limit, reward:risk and the entry window.'}),
          h('li', {text: 'News Monitor: Yahoo Finance headlines per ticker, tagged. No SEC filings are fetched.'}),
          h('li', {text: 'Journal: every plan published at 10:20 AM ET is logged, then settled the next morning with the same rule (stop first, then target, else out at the session’s last close), net of assumed costs. Plans whose round-trip cost would exceed 20% of their risk are blocked by the risk check and left out of the tallies. See Scorecard.'})),
        h('h2', {text: 'Crypto', style: 'margin-top:14px'}),
        p('The pack’s tools are built for New York market hours. For coins the same simulation code runs on UTC days (288 five-minute bars) with the opening range at 00:00–00:15 UTC. This adaptation is checked by reproducing the pack’s published TSLA result exactly (target first 29.4%, stop first 25.5%, record 13/15/5 of 33) when set to New York sessions.'),
        h('h2', {text: 'Limits of this', style: 'margin-top:14px'}),
        p('A simulation built from 60 days of an asset’s own bars cannot see earnings, halts, news or regime changes. A stop is a plan, not a guarantee: it can fill worse. Yahoo’s data is free, unofficial and delayed, and can be rate-limited, in which case the page says the data is partial. Nothing here is advice, and this site cannot place orders.'),
        h('p', {class: 'muted small', text: `Last run ${s.run_at_et || '—'} ET (${s.mode || '—'}) · pack commit ${s.pack_sha ? s.pack_sha.slice(0, 10) : '—'} · universe ${int(s.universe_n)} · scanned ${int(s.scanned_n)}`})));
  };

  pages.asset = async function (sym) {
    let d;
    try { d = await getJSON(assetPath(sym)); } catch (e) {
      const board = await getJSON('board.json');
      const b = board.find((x) => x.symbol === sym);
      if (!b) return failed(`No data for ${sym}.`);
      app.replaceChildren(h('div', {class: 'crumbs'}, h('a', {href: '#/stocks', text: 'Stocks'}), ' / ' + sym),
        h('h1', {text: sym}), h('section', {class: 'card'}, h('p', {}, `Close ${px(b.close)} · 1 day `, h('span', {class: cls(b.chg_1d_pct), text: chg(b.chg_1d_pct)}), ` · RSI ${b.rsi ?? '—'}`),
          h('div', {style: 'margin-top:8px'}, tags(b.setups.length ? b.setups : ['No daily setup'])), b.orb_at ? h('p', {class: 'small', style: 'margin-top:8px', text: `Opening-range breakout at ${b.orb_at}.`}) : null,
          h('p', {class: 'muted small', style: 'margin-top:12px', text: 'This stock is scanned but not in today’s coverage, so it has no full trade plan or odds. Coverage: the watchlist, gold, silver, coins and the 25 most-traded opening-range breakouts.'})));
      return;
    }
    const cfgDoc = await getJSON('config.json');
    const cfg = Object.assign({}, cfgDoc.account, {journal: cfgDoc.journal});
    const b = d.board || {};
    const coin = b.class === 'Crypto';
    const tz = coin ? 'UTC' : 'ET';
    const trig = d.status === 'triggered';
    const mc = d.mc, hi = d.history;
    const back = coin ? ['#/crypto', 'Crypto'] : b.class === 'Metal ETF' ? ['#/metals', 'Gold & Silver'] : ['#/stocks', 'Stocks'];

    const sf = soFar(d, coin);
    const step = (name, value, state) => h('div', {class: 'step ' + (state || '')}, h('div', {class: 'h', text: name}), h('div', {class: 'v', text: value}));
    const steps = h('div', {class: 'steps'},
      step('Scan', (b.setups && b.setups.length ? b.setups.join(', ') : 'no daily setup') + (b.orb_at ? ' · ORB ' + b.orb_at : ''), 'done'),
      step('Opening range', d.or_high != null ? `${px(d.or_low)} – ${px(d.or_high)}` : 'forming', d.or_high != null ? 'done' : 'stop'),
      step('Entry', trig ? `${px(d.entry)} at ${d.entry_time} ${tz}` : d.status === 'waiting' ? 'no close above the range yet' : '—', trig ? 'done' : 'stop'),
      step('Stop · target', trig ? `${px(d.stop)} · ${px(d.target)}` : '—', trig ? 'done' : ''),
      step('So far', !sf ? '—' : sf.hit ? `${sf.hit === 'target' ? 'hit target' : 'hit stop'} at ${sf.time} ${tz}` : `open · last ${px(sf.last)}`, !sf ? '' : sf.hit === 'stop' ? 'stop' : 'done'),
      step('Time Machine', mc ? `${pct(mc.p_target)} target · ${pct(mc.p_stop)} stop` : d.mc_error || '—', mc ? 'done' : ''),
      step('Size · risk · ticket', trig ? 'below, at your settings' : '—', trig ? 'done' : ''));

    const priceBox = h('div', {class: 'chart', role: 'img', 'aria-label': `${sym} 5-minute bars for ${d.day || 'the session'} with opening range, entry, stop, target and simulated price fan`});
    chart(priceBox, () => priceChart(priceBox, d, coin));
    const dailyBox = h('div', {class: 'chart', role: 'img', 'aria-label': `${sym} daily closes, last 60 sessions, with 20-day average`});
    chart(dailyBox, () => dailyChart(dailyBox, d.closes, 240));

    const parts = [
      h('div', {class: 'crumbs'}, h('a', {href: back[0], text: back[1]}), ' / ' + sym),
      h('section', {class: 'asset-head'},
        h('div', {}, h('h1', {text: sym}), h('div', {class: 'muted small', text: `${b.class || ''} · ${d.why} · ${coin ? 'UTC day' : 'New York session'} ${d.day || ''}`})),
        h('div', {style: 'text-align:right'}, h('div', {class: 'price', text: px(b.close)}), h('div', {class: 'small'}, 'last daily close · 1 day ', h('span', {class: cls(b.chg_1d_pct), text: chg(b.chg_1d_pct)}), ' · ', pill(d.status)))),
      h('section', {class: 'card'}, h('h2', {text: 'The pipeline for this asset', style: 'margin-bottom:10px'}), steps,
        d.verdict ? h('p', {style: 'margin-top:12px;font-weight:600', text: d.verdict}) : null,
        sf && sf.hit ? h('p', {class: 'small ' + (sf.hit === 'target' ? 'up' : 'down'), text: `This session has already ${sf.hit === 'target' ? 'reached the target' : 'hit the stop'} (${sf.time} ${tz}), so the plan below is a record of today, not a trade to take now.`}) : null,
        d.error ? h('p', {class: 'down small', style: 'margin-top:8px', text: d.error}) : null),
      h('section', {class: 'card'}, h('h2', {text: trig ? 'Session so far, the plan and 10,000 replays of the rest' : 'Session so far'}),
        h('p', {class: 'muted small', style: 'margin-bottom:8px', text: trig ? `5-minute candles (${tz}). The shaded fan shows where the replays traded after the entry: darker = middle half, lighter = 90%.` : `5-minute candles (${tz}).`}),
        priceBox,
        h('div', {class: 'legend'}, h('span', {}, h('span', {class: 'sw', style: 'background:var(--neutral)'}), 'Opening range'), trig ? [h('span', {}, h('span', {class: 'sw', style: 'background:var(--ok)'}), 'Target'), h('span', {}, h('span', {class: 'sw', style: 'background:var(--bad)'}), 'Stop'), h('span', {}, h('span', {class: 'sw', style: 'background:var(--fg)'}), 'Entry'), h('span', {}, h('span', {class: 'sw', style: 'background:var(--accent)'}), 'Simulated range')] : null)),
    ];

    if (trig && mc) {
      const oddsBox = h('div', {class: 'chart', role: 'img', 'aria-label': 'Outcome shares: simulation versus the real record'});
      chart(oddsBox, () => oddsChart(oddsBox, mc, hi));
      parts.push(h('section', {class: 'grid g-2'},
        h('div', {class: 'card'}, h('h2', {text: 'Odds: simulation vs the real record'}),
          h('p', {class: 'muted small', style: 'margin-bottom:10px', text: `10,000 replays drawn from ${int(d.pool_sessions)} past sessions; the record replays the same rule on those real sessions (${hi.triggered} triggered).`}),
          oddsBox,
          h('p', {class: 'small', style: 'margin-top:10px'}, `Simulated close: middle ${px(mc.median_close)}, 90% between ${px(mc.p5_close)} and ${px(mc.p95_close)}. Average result ${Rf(mc.avg_R)} in replays, ${Rf(hi.avg_R)} in the record.`)),
        sizingCard(d, cfg)));
    } else {
      parts.push(h('section', {class: 'card'}, h('h2', {text: 'No trade plan yet'}),
        h('p', {class: 'muted', text: d.status === 'forming' ? `The opening range forms in the first 15 minutes of the ${coin ? 'UTC day (00:00–00:15 UTC)' : 'session (9:30–9:45 AM ET)'}; the next refresh will show it.` :
          d.status === 'waiting' ? `No 5-minute bar has closed above the range high of ${px(d.or_high)} yet, so there is no entry, stop or target to size or simulate.` : (d.error || 'No plan for this session.')})));
    }

    parts.push(h('section', {class: 'card'}, h('h2', {text: 'Daily closes, last 60 sessions'}), dailyBox,
      h('div', {class: 'legend'}, h('span', {}, h('span', {class: 'sw', style: 'background:var(--accent)'}), 'Close'), h('span', {}, h('span', {class: 'sw', style: 'background:var(--neutral)'}), '20-day average'))));

    const rec = ((await getJSON('scorecard.json').catch(() => ({}))).by_symbol || {})[sym];
    parts.splice(3, 0, h('p', {class: 'small muted', style: 'margin:-4px 0 4px'}, 'Live record on this site: ',
      rec ? h('b', {class: cls(rec.total_r), text: `${rec.n} settled ${rec.n === 1 ? 'trade' : 'trades'}, ${rec.target} target / ${rec.stop} stop / ${rec.close} close, ${Rf(rec.total_r)} net`}) : 'none settled yet',
      ' · ', h('a', {href: '#/scorecard', text: 'Scorecard'})));
    const nws = d.news || [];
    parts.push(h('section', {class: 'grid g-2'},
      h('div', {class: 'card'}, h('h2', {text: 'Headlines, last 24 hours'}), nws.length ? h('ul', {style: 'padding-left:18px;margin:8px 0 0'}, ...nws.map((n) => h('li', {style: 'margin-bottom:8px'},
        safeHref(n.link) ? h('a', {href: n.link, target: '_blank', rel: 'noopener noreferrer', text: n.title}) : n.title, h('div', {class: 'xs muted'}, n.time_et + ' ET ', tags(n.tags))))) : h('p', {class: 'muted small', text: 'No headlines on this ticker in the last 24 hours.'})),
      hi && hi.trades ? h('div', {class: 'card'}, h('h2', {text: `Latest past triggers of the rule (${hi.trades.length} of ${hi.triggered})`}), table(hi.trades, [
        {key: 'date', label: 'Date'}, {key: 'time', label: 'Entry ' + tz}, {key: 'entry', label: 'Entry', right: true, fmt: (r) => px(r.entry)},
        {key: 'outcome', label: 'Outcome', fmt: (r) => r.outcome, cls: (r) => r.outcome === 'target' ? 'up' : r.outcome === 'stop' ? 'down' : ''},
        {key: 'R', label: 'Result', right: true, fmt: (r) => Rf(r.R), cls: (r) => cls(r.R)}], {tall: true, sort: {key: 'date', dir: -1}})) : h('div')));

    app.replaceChildren(...parts);
  };

  function sizingCard(d, cfg) {
    let account = cfg.budget, risk = cfg.risk_pct;
    const out = h('div');
    const acc = h('input', {type: 'range', min: '1000', max: '250000', step: '500', value: String(account), 'aria-label': 'Account size'});
    const rk = h('input', {type: 'range', min: '0.1', max: '3', step: '0.1', value: String(risk), 'aria-label': 'Max loss per trade, percent of account'});
    const accL = h('b'), rkL = h('b');
    const draw = () => {
      const s = size(d, account, risk, cfg);
      accL.textContent = usd(account, 0); rkL.textContent = `${risk.toFixed(1)}% = ${usd(s.maxLoss)}`;
      const unit = s.coin ? 'units' : 'shares';
      const ticket = s.qty > 0 ? Object.assign({symbol: d.symbol.replace('-USD', '/USD'), side: 'buy', qty: String(s.qty), type: 'market',
        time_in_force: s.coin ? 'gtc' : 'day'}, s.coin ? {} : {order_class: 'bracket', take_profit_limit_price: String(d.target), stop_loss_stop_price: String(d.stop)}) : null;
      out.replaceChildren(
        h('div', {class: 'grid g-kpi', style: 'margin:6px 0 12px'},
          h('div', {}, h('div', {class: 'xs muted', text: 'SIZE'}), h('div', {style: 'font-size:22px;font-weight:700', class: 'num', text: `${s.coin ? s.qty : int(s.qty)} ${unit}`}), h('div', {class: 'xs muted', text: `cost ${usd(s.cost)}`})),
          h('div', {}, h('div', {class: 'xs muted', text: 'LOSS AT STOP'}), h('div', {style: 'font-size:22px;font-weight:700', class: 'num down', text: usd(s.loss)}), h('div', {class: 'xs muted', text: `gain at target ${usd(s.gain)}`})),
          h('div', {}, h('div', {class: 'xs muted', text: 'RISK CHECK'}), h('div', {class: 'verdict ' + (s.verdict === 'PASS' ? 'up' : 'down'), text: s.verdict}))),
        s.reasons.length ? h('p', {class: 'small down', text: s.reasons.join('; ')}) : h('p', {class: 'small muted', text: `Within max loss, daily loss limit (${usd(s.daily)}), reward:risk ${s.rr.toFixed(2)}${s.coin ? '' : ' and the entry window'}.`}),
        h('table', {style: 'margin-top:8px'}, h('thead', {}, h('tr', {}, h('th', {text: 'Limit'}), h('th', {text: 'How'}), h('th', {class: 'r', text: unit}))),
          h('tbody', {}, ...s.caps.map((c) => h('tr', {style: c.binds ? 'font-weight:700' : ''}, h('td', {text: c.limit + (c.binds ? ' ← decides' : '')}), h('td', {class: 'small', text: c.how}), h('td', {class: 'r', text: s.coin ? String(Math.round(c.qty * 1e6) / 1e6) : int(c.qty)}))))),
        h('details', {style: 'margin-top:12px'}, h('summary', {text: 'Order ticket (paper only, not sent anywhere)'}),
          ticket ? h('pre', {class: 'ticket', text: JSON.stringify(ticket, null, 2)}) : h('p', {class: 'muted small', text: 'No ticket: the size is zero at these settings.'}),
          s.coin ? h('p', {class: 'xs muted', style: 'margin-top:6px', text: 'Brokers such as Alpaca take no bracket orders for crypto: the stop and target go in as two separate orders after the fill.'}) :
            h('p', {class: 'xs muted', style: 'margin-top:6px', text: 'In the shape of Alpaca’s place_stock_order. A stop can fill worse than its price in a fast market.'})));
    };
    acc.addEventListener('input', () => { account = Number(acc.value); draw(); });
    rk.addEventListener('input', () => { risk = Number(rk.value); draw(); });
    draw();
    return h('div', {class: 'card'}, h('h2', {text: 'Size it to your account'}),
      h('p', {class: 'muted small', style: 'margin-bottom:10px', text: 'Nothing is saved or sent: the numbers update in your browser.'}),
      h('div', {class: 'slider'}, h('label', {}, 'Account size', accL), acc),
      h('div', {class: 'slider'}, h('label', {}, 'Max loss per trade', rkL), rk),
      h('button', {class: 'btn', text: `Reset to ${usd(cfg.budget, 0)} and ${cfg.risk_pct}%`, onclick: () => { account = cfg.budget; risk = cfg.risk_pct; acc.value = account; rk.value = risk; draw(); }}),
      out);
  }

  // ------------------------------------------------------------------ charts
  function svgIn(box, H, label) {
    box.replaceChildren();
    const W = Math.max(280, box.clientWidth);
    const svg = d3.select(box).append('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('height', H).attr('role', 'img').attr('aria-label', label || box.getAttribute('aria-label') || '');
    return {svg, W};
  }
  function leftAxis(svg, y, W, right, fmt, ticks = 5) {
    const g = svg.append('g').attr('class', 'grid').call(d3.axisLeft(y).ticks(ticks).tickFormat(fmt));
    const left = 6 + d3.max(g.selectAll('text').nodes(), (n) => n.getComputedTextLength() || 30) + 8;
    g.attr('transform', `translate(${left},0)`).call(d3.axisLeft(y).ticks(ticks).tickFormat(fmt).tickSize(-(W - left - right))).call((s) => s.select('.domain').remove());
    return left;
  }

  function barsH(box, rows) {
    const bh = 24, gap = 8, H = rows.length * (bh + gap);
    const {svg, W} = svgIn(box, H);
    const lab = svg.selectAll('text.l').data(rows).join('text').attr('x', 0).attr('y', (r, i) => i * (bh + gap) + bh / 2 + 4).text((r) => r.label).style('fill', css('--fg')).style('font-size', '12.5px');
    const lw = d3.max(lab.nodes(), (n) => n.getComputedTextLength()) + 12;
    const x = d3.scaleLinear().domain([0, d3.max(rows, (r) => r.value) || 1]).range([0, Math.max(40, W - lw - 44)]);
    rows.forEach((r, i) => {
      const y = i * (bh + gap);
      svg.append('rect').attr('x', lw).attr('y', y).attr('height', bh).attr('rx', 4).attr('width', Math.max(2, x(r.value))).style('fill', css('--accent'));
      svg.append('text').attr('x', lw + x(r.value) + 6).attr('y', y + bh / 2 + 4).text(int(r.value)).style('fill', css('--fg'));
    });
  }

  function scatterOdds(box, rows) {
    rows = rows.filter((r) => r.p_target != null);
    const H = 260, m = {t: 10, r: 14, b: 34};
    const {svg, W} = svgIn(box, H);
    if (!rows.length) { box.replaceChildren(h('p', {class: 'empty', text: 'No live plans with odds right now.'})); return; }
    const mx = Math.max(0.6, d3.max(rows, (r) => Math.max(r.p_target, r.p_stop)) + 0.05);
    const y = d3.scaleLinear().domain([0, mx]).range([H - m.b, m.t]);
    const left = leftAxis(svg, y, W, m.r, d3.format('.0%'), 4);
    const x = d3.scaleLinear().domain([0, mx]).range([left, W - m.r]);
    svg.append('g').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(4).tickFormat(d3.format('.0%')));
    svg.append('text').attr('x', W - m.r).attr('y', H - 4).attr('text-anchor', 'end').text('stop first →');
    svg.append('text').attr('x', left + 4).attr('y', m.t + 10).text('↑ target first');
    svg.append('line').attr('x1', x(0)).attr('y1', y(0)).attr('x2', x(mx)).attr('y2', y(mx)).style('stroke', css('--neutral')).attr('stroke-dasharray', '4 4');
    const tip = tooltip(box);
    svg.selectAll('circle').data(rows).join('circle').attr('cx', (r) => x(r.p_stop)).attr('cy', (r) => y(r.p_target)).attr('r', 6)
      .style('fill', (r) => r.p_target > r.p_stop ? css('--ok') : css('--bad')).style('fill-opacity', 0.75).style('cursor', 'pointer')
      .on('pointermove', (ev, r) => { tip.textContent = `${r.symbol}: target ${pct(r.p_target)} · stop ${pct(r.p_stop)}`; const [a, b] = d3.pointer(ev, box); placeTip(tip, box, a, b - 30); })
      .on('pointerleave', () => { tip.hidden = true; }).on('click', (ev, r) => { location.hash = link(r.symbol); });
    if (W > 420) svg.selectAll('text.sl').data(rows).join('text').attr('x', (r) => x(r.p_stop) + 8).attr('y', (r) => y(r.p_target) + 4).text((r) => r.symbol).style('font-size', '10.5px');
  }

  function dailyChart(box, closes, H) {
    if (!closes || closes.length < 2) { box.replaceChildren(h('p', {class: 'empty', text: 'No daily history.'})); return; }
    const pts = closes.map(([d, c], i) => ({date: new Date(d + 'T00:00:00Z'), close: c, ma: i >= 19 ? d3.mean(closes.slice(i - 19, i + 1), (q) => q[1]) : null}));
    const m = {t: 10, r: 10, b: 24};
    const {svg, W} = svgIn(box, H);
    const y = d3.scaleLinear().domain(d3.extent(pts.flatMap((p) => [p.close, p.ma]).filter((v) => v != null))).nice().range([H - m.b, m.t]);
    const left = leftAxis(svg, y, W, m.r, (v) => px(v), 4);
    const x = d3.scaleUtc().domain(d3.extent(pts, (p) => p.date)).range([left, W - m.r]);
    svg.append('g').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).ticks(W < 500 ? 3 : 6).tickFormat(d3.utcFormat('%b %-d')).tickSizeOuter(0));
    const area = d3.area().x((p) => x(p.date)).y0(H - m.b).y1((p) => y(p.close));
    svg.append('path').datum(pts).attr('d', area).style('fill', css('--fan-1'));
    svg.append('path').datum(pts.filter((p) => p.ma != null)).attr('d', d3.line().x((p) => x(p.date)).y((p) => y(p.ma))).attr('fill', 'none').style('stroke', css('--neutral')).attr('stroke-width', 1.5).attr('stroke-dasharray', '4 3');
    svg.append('path').datum(pts).attr('d', d3.line().x((p) => x(p.date)).y((p) => y(p.close))).attr('fill', 'none').style('stroke', css('--accent')).attr('stroke-width', 2);
    const tip = tooltip(box);
    const dot = svg.append('circle').attr('r', 4).style('fill', css('--accent')).attr('opacity', 0);
    svg.append('rect').attr('x', left).attr('y', m.t).attr('width', W - left - m.r).attr('height', H - m.t - m.b).attr('fill', 'transparent')
      .on('pointermove', (ev) => {
        const [a] = d3.pointer(ev); const p = pts[d3.bisectCenter(pts.map((q) => +q.date), +x.invert(a))];
        dot.attr('cx', x(p.date)).attr('cy', y(p.close)).attr('opacity', 1);
        tip.textContent = `${d3.utcFormat('%a %b %-d')(p.date)} · close ${px(p.close)}${p.ma != null ? ' · 20-day avg ' + px(p.ma) : ''}`;
        placeTip(tip, box, x(p.date), 0);
      }).on('pointerleave', () => { tip.hidden = true; dot.attr('opacity', 0); });
  }

  function priceChart(box, d, coin) {
    const bars = d.bars || [];
    if (!bars.length) { box.replaceChildren(h('p', {class: 'empty', text: d.status === 'forming' ? 'No bars yet for this session.' : 'No intraday bars.'})); return; }
    const openMin = coin ? 0 : 570, n = coin ? 288 : 78;
    const slot = (t) => barSlot(t, coin);
    const label = (s) => { const t = openMin + s * 5; const hh = Math.floor(t / 60) % 24, mm = t % 60; return coin ? `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` : `${hh > 12 ? hh - 12 : hh}:${String(mm).padStart(2, '0')}`; };
    const bands = d.mc ? d.mc.bands.map((b, i) => ({s: slot(d.mc.band_times[i]), p5: b[0], p25: b[1], p50: b[2], p75: b[3], p95: b[4]})) : [];
    const H = 360, m = {t: 12, r: 12, b: 26};
    const {svg, W} = svgIn(box, H);
    const vals = bars.flatMap((b) => [b.high, b.low]).concat(bands.flatMap((b) => [b.p5, b.p95]));
    if (d.stop != null) vals.push(d.stop, d.target);
    const y = d3.scaleLinear().domain(d3.extent(vals)).nice().range([H - m.b, m.t]);
    const left = leftAxis(svg, y, W, m.r, (v) => px(v), 6);
    const x = d3.scaleLinear().domain([0, n]).range([left, W - m.r]);
    const tv = coin ? d3.range(0, 289, W < 520 ? 96 : 48) : (W < 520 ? [0, 39, 78] : [0, 18, 36, 54, 72]);
    svg.append('g').attr('transform', `translate(0,${H - m.b})`).call(d3.axisBottom(x).tickValues(tv).tickFormat(label).tickSizeOuter(0));
    if (d.or_high != null) svg.append('rect').attr('x', x(0)).attr('width', x(3) - x(0)).attr('y', y(d.or_high)).attr('height', Math.max(1, y(d.or_low) - y(d.or_high))).style('fill', css('--neutral')).attr('opacity', 0.35);
    if (bands.length) {
      const ar = (a, b) => d3.area().x((p) => x(p.s + 1)).y0((p) => y(p[a])).y1((p) => y(p[b]));
      svg.append('path').datum(bands).attr('d', ar('p5', 'p95')).style('fill', css('--fan-1'));
      svg.append('path').datum(bands).attr('d', ar('p25', 'p75')).style('fill', css('--fan-2'));
      svg.append('path').datum(bands).attr('d', d3.line().x((p) => x(p.s + 1)).y((p) => y(p.p50))).attr('fill', 'none').style('stroke', css('--accent')).attr('stroke-dasharray', '4 3');
    }
    if (d.stop != null) {
      [[d.target, css('--ok'), 'Target ' + px(d.target)], [d.entry, css('--fg'), 'Entry ' + px(d.entry)], [d.stop, css('--bad'), 'Stop ' + px(d.stop)]].forEach(([v, c, t]) => {
        svg.append('line').attr('x1', x(3)).attr('x2', W - m.r).attr('y1', y(v)).attr('y2', y(v)).style('stroke', c).attr('stroke-width', 1.25).attr('stroke-dasharray', t.startsWith('Entry') ? '2 3' : null);
        svg.append('text').attr('x', W - m.r - 2).attr('y', y(v) - 4).attr('text-anchor', 'end').text(t).style('fill', c).style('font-weight', 600);
      });
    }
    const cw = Math.max(1.5, (x(1) - x(0)) * 0.7);
    const g = svg.append('g');
    for (const b of bars) {
      const s = slot(b.time), cx = x(s + 0.5), up = b.close >= b.open, col = up ? css('--ok') : css('--bad');
      g.append('line').attr('x1', cx).attr('x2', cx).attr('y1', y(b.high)).attr('y2', y(b.low)).style('stroke', col);
      g.append('rect').attr('x', cx - cw / 2).attr('width', cw).attr('y', y(Math.max(b.open, b.close))).attr('height', Math.max(1, Math.abs(y(b.open) - y(b.close)))).style('fill', col);
    }
    if (d.entry_slot != null) svg.append('circle').attr('cx', x(d.entry_slot + 1)).attr('cy', y(d.entry)).attr('r', 4.5).style('fill', css('--fg')).style('stroke', css('--panel')).attr('stroke-width', 2);
    const tip = tooltip(box);
    const cross = svg.append('line').attr('y1', m.t).attr('y2', H - m.b).style('stroke', css('--line')).attr('opacity', 0);
    const bySlot = new Map(bars.map((b) => [slot(b.time), b])), bandBy = new Map(bands.map((b) => [b.s + 1, b]));
    svg.append('rect').attr('x', left).attr('y', m.t).attr('width', W - left - m.r).attr('height', H - m.t - m.b).attr('fill', 'transparent')
      .on('pointermove', (ev) => {
        const [a] = d3.pointer(ev); const s = Math.max(0, Math.min(n - 1, Math.floor(x.invert(a))));
        const b = bySlot.get(s), f = bandBy.get(s + 1);
        if (!b && !f) { tip.hidden = true; cross.attr('opacity', 0); return; }
        tip.replaceChildren(h('b', {text: `${label(s)} ${coin ? 'UTC' : 'ET'}`}));
        if (b) tip.append(h('div', {text: `O ${px(b.open)} · H ${px(b.high)} · L ${px(b.low)} · C ${px(b.close)}`}));
        if (f) tip.append(h('div', {text: `Replays: middle ${px(f.p50)}, 90% in ${px(f.p5)}–${px(f.p95)}`}));
        cross.attr('x1', x(s + 0.5)).attr('x2', x(s + 0.5)).attr('opacity', 1);
        placeTip(tip, box, x(s + 0.5), 4);
      }).on('pointerleave', () => { tip.hidden = true; cross.attr('opacity', 0); });
  }

  function oddsChart(box, mc, hi) {
    const rows = [['Simulation', mc.p_target, mc.p_stop, mc.p_neither, '10,000 replays'],
      ['Real record', hi.target / hi.triggered, hi.stop / hi.triggered, hi.close / hi.triggered, `${hi.triggered} past triggers`]];
    const bh = 30, gap = 30, H = rows.length * (bh + gap);
    const {svg, W} = svgIn(box, H);
    const cols = [css('--ok'), css('--bad'), css('--neutral')], names = ['Target first', 'Stop first', 'Neither'];
    const x = d3.scaleLinear().domain([0, 1]).range([0, W]);
    const tip = tooltip(box);
    rows.forEach((r, i) => {
      const y0 = i * (bh + gap) + 18;
      svg.append('text').attr('x', 0).attr('y', y0 - 6).text(`${r[0]} · ${r[4]}`).style('fill', css('--fg'));
      let acc = 0;
      [r[1], r[2], r[3]].forEach((v, j) => {
        const w = x(acc + v) - x(acc);
        svg.append('rect').attr('x', x(acc)).attr('y', y0).attr('width', Math.max(0, w - 1)).attr('height', bh).style('fill', cols[j])
          .on('pointermove', (ev) => { tip.textContent = `${r[0]}: ${names[j]} ${pct(v)}`; const [a, b] = d3.pointer(ev, box); placeTip(tip, box, a, b + 10); }).on('pointerleave', () => { tip.hidden = true; });
        if (w > 46) svg.append('text').attr('x', x(acc) + 6).attr('y', y0 + bh / 2 + 4).text(pct(v)).style('fill', j === 2 ? css('--fg') : '#fff').style('font-weight', 600).attr('pointer-events', 'none');
        acc += v;
      });
    });
  }

  // ------------------------------------------------------------------ router
  async function route() {
    const hash = location.hash.replace(/^#\/?/, '');
    const [page, arg] = hash.split('/');
    document.querySelectorAll('nav.main a').forEach((a) => a.classList.toggle('on', a.dataset.nav === (page || 'overview') || false));
    redraws.clear();
    loading();
    try {
      if (page === 'a' && arg) await pages.asset(decodeURIComponent(arg).toUpperCase());
      else await (pages[page] || pages.overview)();
      document.title = (page === 'a' ? decodeURIComponent(arg).toUpperCase() + ' · ' : page && pages[page] ? page[0].toUpperCase() + page.slice(1) + ' · ' : '') + 'Market Setups';
      window.scrollTo(0, 0);
    } catch (e) {
      failed('The data could not be loaded. If the site was just created, the first refresh may still be running.');
    }
  }
  window.addEventListener('hashchange', route);
  route();
})();
