// Flow: the whole F&O universe four ways - market strip, flow map, and the two boards.

import { $, html, raw, setHTML, icon, buildupMark, pct, num, debounce } from '../util.js';
import { app, on, go, hooks } from '../state.js';
import { mountStrip, mountFlowMap, miniLevelChart, sparkline } from '../charts.js';
import { change, buildupTag, scoreMeter, advDecBar, zoneBand, stockTable, errorState } from '../components.js';

export const usesSnapshot = true;

const TABS = [
  { id: 'map', label: 'Flow map' },
  { id: 'market', label: 'Market' },
  { id: 'bullish', label: 'Bullish' },
  { id: 'bearish', label: 'Bearish' },
];

const view = {
  filter: null,                       // { type: 'sector' | 'buildup' | 'bias', key, label }
  query: '',
  wide: false,
  autoFit: true,
  table: { sort: { key: 'score', dir: -1 }, limit: 25 },
};

const HUD_BASE_W = 1440;
const HUD_BASE_H = 774;
let hudObserver = null;
let hudListenersBound = false;
let hudRaf = 0;

function scheduleFitFlowHud() {
  if (hudRaf) cancelAnimationFrame(hudRaf);
  hudRaf = requestAnimationFrame(() => {
    hudRaf = 0;
    fitFlowHud();
  });
}

function fitFlowHud() {
  const viewport = $('#flow-hud-viewport');
  const stage = $('#flow-hud-stage');
  const hud = $('#flow-hud');
  const badge = $('#flow-fit-badge');
  if (!viewport || !stage || !hud) return;

  const availW = viewport.clientWidth;
  if (!view.autoFit || availW <= 720) {
    stage.style.width = '';
    stage.style.height = '';
    hud.style.width = '';
    hud.style.transform = '';
    viewport.classList.remove('is-autoscaled');
    if (badge) badge.textContent = availW <= 720 ? 'Stacked' : '1:1';
    return;
  }

  const rect = viewport.getBoundingClientRect();
  const topOffset = rect.top > 24 && rect.top < 360 ? rect.top : 184;
  const availH = Math.max(420, window.innerHeight - topOffset - 18);
  const scaleW = availW / HUD_BASE_W;
  const scaleH = availH / HUD_BASE_H;
  const scale = Math.max(0.42, Math.min(2.6, Math.min(scaleW, scaleH)));
  const designW = Math.min(1760, Math.max(HUD_BASE_W, Math.floor(availW / scale)));

  stage.style.width = `${Math.round(designW * scale)}px`;
  stage.style.height = `${Math.round(HUD_BASE_H * scale)}px`;
  hud.style.width = `${designW}px`;
  hud.style.transform = `scale(${scale.toFixed(4)})`;
  viewport.classList.add('is-autoscaled');
  if (badge) badge.textContent = `${Math.round(scale * 100)}%`;
}

function bindHudResize() {
  const viewport = $('#flow-hud-viewport');
  if (!viewport) return;
  if (typeof ResizeObserver !== 'undefined') {
    if (hudObserver) hudObserver.disconnect();
    hudObserver = new ResizeObserver(scheduleFitFlowHud);
    hudObserver.observe(viewport);
  }
  if (!hudListenersBound) {
    hudListenersBound = true;
    window.addEventListener('resize', scheduleFitFlowHud, { passive: true });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', scheduleFitFlowHud, { passive: true });
  }
  scheduleFitFlowHud();
}

/** Set from elsewhere (Home sector rows, search palette) before navigating here. */
export function setFilter(filter) {
  view.filter = filter;
  view.table.limit = 25;
}

function filteredStocks(snap) {
  const q = view.query.trim().toLowerCase();
  return snap.stocks.filter((s) => {
    if (view.filter) {
      const { type, key } = view.filter;
      if (type === 'sector' && s.sector !== key) return false;
      if (type === 'buildup' && s.buildup !== key) return false;
      if (type === 'bias' && s.bias !== key) return false;
    }
    return !q || s.symbol.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
  });
}

// ---------------------------------------------------------------- pieces

function tableCard(snap) {
  const rows = filteredStocks(snap);
  return html`
    <section class="card" id="stock-table" aria-labelledby="table-title">
      <header class="card-head">
        <h2 id="table-title">${view.filter ? view.filter.label : 'All stocks'}</h2>
        <p class="card-note">${rows.length} of ${snap.stocks.length} stocks${view.query ? html`, matching “${view.query}”` : ''}</p>
        ${view.filter ? html`<button class="chip chip-clear" data-action="clear-filter">${icon('close', { size: 13 })}Clear filter</button>` : ''}
      </header>
      ${stockTable(rows, view.table)}
    </section>`;
}

function legend() {
  return html`
    <ul class="legend" aria-label="How to read the markers">
      <li>${buildupMark('long_buildup')}Up, fresh positions</li>
      <li>${buildupMark('short_covering')}Up, positions closing</li>
      <li>${buildupMark('short_buildup')}Down, fresh positions</li>
      <li>${buildupMark('long_unwinding')}Down, positions closing</li>
      <li><span class="legend-quiet" aria-hidden="true"></span>Faded: choppy</li>
    </ul>`;
}

function setupChip(r) {
  const dir = r.bias === 'bullish' ? 'up' : 'down';
  return html`
    <button class="setup setup-${dir}" data-action="open-stock" data-symbol="${r.symbol}">
      <span class="setup-rank">${r.rank}</span>
      <span class="setup-id"><span class="sym">${r.symbol}</span><span class="sub">${r.buildup_label}</span></span>
      <span class="setup-num">${change(r.change_pct)}<span class="sub">Score ${r.score}</span></span>
    </button>`;
}

function marketTab(snap) {
  return html`
    <section class="card" aria-labelledby="strip-title">
      <header class="card-head">
        <h2 id="strip-title">Where every stock stands</h2>
        <p class="card-note">One dot per stock, placed by its change from the previous close. Click a dot for detail.</p>
      </header>
      <div id="flow-strip"></div>
      ${legend()}
    </section>

    <section class="card" aria-labelledby="setups-title">
      <header class="card-head">
        <h2 id="setups-title">Top setups</h2>
        <p class="card-note">${snap.meta.settling ? 'Rankings settle a few bars after the open.' : 'The three strongest on each side'}</p>
      </header>
      <div class="setups">
        ${snap.boards.bullish.slice(0, 3).map(setupChip)}
        ${snap.boards.bearish.slice(0, 3).map(setupChip)}
      </div>
    </section>

    <section class="card" aria-labelledby="sectors-grid-title">
      <header class="card-head">
        <h2 id="sectors-grid-title">Sectors</h2>
        <p class="card-note">Each block is one stock. Pick a sector to filter the table below.</p>
      </header>
      <div class="sector-grid">
        ${snap.sectors.map((s) => html`
          <button class="sector-tile${view.filter && view.filter.type === 'sector' && view.filter.key === s.name ? ' is-picked' : ''}" data-action="pick-sector" data-sector="${s.name}" aria-pressed="${Boolean(view.filter && view.filter.key === s.name)}">
            <span class="sector-tile-head"><b>${s.name}</b>${change(s.change_pct)}</span>
            ${advDecBar(s)}
            <span class="sub">Leader ${s.leader}, laggard ${s.laggard}</span>
          </button>`)}
      </div>
    </section>
    ${tableCard(snap)}`;
}

function pickMatrixStocks(snap, side, needed = 15) {
  const pool = filteredStocks(snap);
  const board = (snap.boards[side] || []).filter((b) => pool.some((p) => p.symbol === b.symbol));
  const seen = new Set(board.map((b) => b.symbol));
  const wantUp = side === 'bullish';
  const extras = pool
    .filter((s) => !seen.has(s.symbol) && (wantUp ? s.change_pct >= 0 : s.change_pct < 0))
    .sort((a, b) => (b.score - a.score) || (wantUp ? b.change_pct - a.change_pct : a.change_pct - b.change_pct));
  return [...board, ...extras].slice(0, needed);
}

function starDots(score) {
  const stars = Math.max(1, Math.min(5, Math.round((score || 20) / 20)));
  const dots = Array.from({ length: 5 }, (_, k) => `<i class="${k < stars ? 'is-on' : ''}"></i>`).join('');
  return raw(`<span class="mx-dots" aria-label="${stars} of 5">${dots}</span>`);
}

function orderProfileBars(s, rows = 6) {
  const up = s.bias === 'bullish' || s.change_pct >= 0;
  const spark = s.spark && s.spark.length ? s.spark : [0, s.change_pct || 0];
  const min = Math.min(...spark);
  const span = Math.max(0.2, Math.max(...spark) - min);
  let bars = '';
  for (let i = 0; i < rows; i++) {
    const idx = Math.min(spark.length - 1, Math.floor((i / rows) * spark.length));
    const norm = 0.28 + ((spark[idx] - min) / span) * 0.7;
    const y = (i + 0.18) * (100 / rows);
    const h = Math.max(4, (100 / rows) * 0.62);
    bars += `<rect class="${up ? 'f-up' : 'f-down'}" x="0" y="${y.toFixed(1)}%" width="${(norm * 100).toFixed(1)}%" height="${h.toFixed(1)}%" rx="1" opacity="${(0.32 + norm * 0.48).toFixed(2)}"/>`;
  }
  return raw(`<svg class="mx-bars-bg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${bars}</svg>`);
}

function matrixTile(s, side, mode = 'dense') {
  const up = side === 'bullish';
  const featured = mode === 'feat';
  const med = mode === 'med';
  const buShort = s.buildup_label.toUpperCase();
  const compactBu = buShort.replace('BUILD-UP', 'BU').replace('SHORT COVERING', 'SC').replace('LONG UNWINDING', 'LU');
  return html`
    <button class="mx-tile is-${up ? 'up' : 'down'}${featured ? ' is-featured' : med ? ' is-med' : ''}" data-action="open-stock" data-symbol="${s.symbol}" title="${s.symbol} (${s.name}) · ${s.buildup_label}">
      <div class="mx-head">
        <span class="mx-sym"><i class="mx-dot is-${up ? 'up' : 'down'}" aria-hidden="true"></i>${s.symbol}</span>
        <span class="mx-chg ${up ? 't-up' : 't-down'}">${pct(s.change_pct)}</span>
      </div>
      ${featured
        ? html`<div class="mx-sub"><span class="mx-name">${s.name}</span><span class="mx-ltp">₹${num(s.ltp, 0)}</span></div>
                <div class="mx-feat-row"><span class="mx-badge is-${up ? 'up' : 'down'}">${buShort}</span>${starDots(s.score)}</div>`
        : med
          ? html`<div class="mx-sub"><span class="mx-name">${s.name}</span><span class="mx-ltp">₹${num(s.ltp, 0)}</span></div>
                  <span class="mx-badge is-${up ? 'up' : 'down'}">${buShort}</span>`
          : html`<div class="mx-sub"><span class="mx-ltp">₹${num(s.ltp, 0)}</span>${starDots(s.score)}</div>`}
      <div class="mx-profile-wrap">
        ${orderProfileBars(s, featured ? 16 : med ? 8 : 6)}
        <div class="mx-spark">${sparkline(s.spark, { width: 100, height: featured ? 36 : 14 })}</div>
      </div>
      <div class="mx-foot">
        ${featured ? html`<span class="mx-oi">OI ${pct(s.oi_change_pct, 1)}</span>` : med ? starDots(s.score) : html`<span class="mx-name">${s.name}</span>`}
        <span class="${featured || med ? 'mx-feat-ltp' : 'mx-oi'}">${featured ? `${s.volume_ratio.toFixed(1)}×` : med ? `OI ${pct(s.oi_change_pct, 0)}` : compactBu}</span>
      </div>
    </button>`;
}

function priceTrackPos(r) {
  const lv = r.levels || {};
  const lo = lv.s2 || lv.s1 || r.ltp * 0.98;
  const hi = lv.r2 || lv.r1 || r.ltp * 1.02;
  const span = Math.max(hi - lo, r.ltp * 0.005);
  return Math.max(8, Math.min(92, Math.round(((r.ltp - lo) / span) * 100)));
}

function heroFlowCard(r, side, index = 0) {
  const up = side === 'bullish';
  const lv = r.levels || {};
  const zone = lv.zone;
  const plan = lv.plan;
  const buShort = r.buildup_label.toUpperCase();
  const badgeText = up ? 'BULLISH' : 'BEARISH';
  const trackPct = priceTrackPos(r);
  const zoneTxt = zone ? `${num(zone.low, 0)}–${num(zone.high, 0)}` : 'Forming';
  const rrTxt = plan ? `1:${plan.reward_to_risk.toFixed(1)}` : '—';
  return html`
    <article class="flow-hero-card is-${up ? 'up' : 'down'}" data-action="open-stock" data-symbol="${r.symbol}" tabindex="0">
      <div class="fh-card-top">
        <div class="fh-card-id">
          <div class="fh-id-top">
            <span class="fh-sym">${r.symbol}</span>
            <p class="fh-company">${r.name} · ${r.sector}</p>
          </div>
          <div class="fh-badge-row">
            <span class="fh-pill is-${up ? 'up' : 'down'}">${badgeText}</span>
            <span class="fh-score-ring is-${up ? 'up' : 'down'}" title="Strength score ${r.score}/100">${r.score}</span>
          </div>
          <p class="fh-price-line">
            <span class="fh-ltp">₹${num(r.ltp)}</span>
            <span class="${up ? 't-up' : 't-down'}">${pct(r.change_pct)}</span>
          </p>
        </div>
        <div class="fh-card-chart">
          <div class="fh-chart-overlay is-${up ? 'up' : 'down'}">
            <span class="fh-bu-tag">${buShort}</span>
            <span class="fh-oi-tag">OI ${pct(r.oi_change_pct, 1)} · ${r.volume_ratio.toFixed(1)}×</span>
          </div>
          ${miniLevelChart(r)}
        </div>
      </div>
      ${index === 0
        ? html`
          <dl class="fh-card-levels">
            <div><dt>${up ? 'S1' : 'R1'}</dt><dd>${num(up ? lv.s1 : lv.r1)}</dd></div>
            <div><dt>ZONE</dt><dd>${zoneTxt}</dd></div>
            <div><dt>${up ? 'R1' : 'S1'}</dt><dd>${num(up ? lv.r1 : lv.s1)}</dd></div>
            <div><dt>${up ? 'R2' : 'S2'}</dt><dd>${num(up ? lv.r2 : lv.s2)}</dd></div>
            <div><dt>RISK</dt><dd class="${up ? 't-up' : 't-down'}">${rrTxt}</dd></div>
          </dl>
          <div class="fh-bar-track"><div class="fh-bar-fill"></div><i class="fh-bar-tick" style="left:${trackPct}%"></i></div>`
        : html`
          <div class="fh-card-levels-2row">
            <div class="fh-lv-row"><span><b>ZONE</b> ${zoneTxt}</span><span><b>${up ? 'S1' : 'R1'}</b> ${num(up ? lv.s1 : lv.r1)}</span></div>
            <div class="fh-lv-row"><span><b>${up ? 'R1' : 'S1'}</b> ${num(up ? lv.r1 : lv.s1)}</span><span><b>${up ? 'R2' : 'S2'}</b> ${num(up ? lv.r2 : lv.s2)}</span><span class="${up ? 't-up' : 't-down'}"><b>R:R</b> ${rrTxt}</span></div>
          </div>`}
    </article>`;
}

function mapTab(snap) {
  const bullAll = pickMatrixStocks(snap, 'bullish', 19);
  const bearAll = pickMatrixStocks(snap, 'bearish', 19);
  const splitHalf = (arr) => ({
    col1: arr.slice(0, 6),
    col2: arr.slice(6, 12),
    col3: arr.slice(12, 16).length ? arr.slice(12, 16) : arr.slice(0, 4),
    col4: arr.slice(16, 19).length ? arr.slice(16, 19) : arr.slice(0, 3),
  });
  const bull = splitHalf(bullAll);
  const bear = splitHalf(bearAll);

  const bullHeroes = (snap.boards.bullish || []).filter((r) => !view.query || r.symbol.toLowerCase().includes(view.query.trim().toLowerCase()) || r.name.toLowerCase().includes(view.query.trim().toLowerCase())).slice(0, 3);
  const bearHeroes = (snap.boards.bearish || []).filter((r) => !view.query || r.symbol.toLowerCase().includes(view.query.trim().toLowerCase()) || r.name.toLowerCase().includes(view.query.trim().toLowerCase())).slice(0, 3);

  return html`
    <section class="flow-hud-card" aria-labelledby="map-title">
      <header class="flow-hud-head">
        <div class="flow-hud-title">
          <h2 id="map-title">OrderBlock Flow Matrix</h2>
          <span class="hud-stat t-up">▲ BULLISH ${snap.breadth.advancing}</span>
          <span class="hud-stat t-down">▼ BEARISH ${snap.breadth.declining}</span>
          <span class="hud-stat muted">CHOPPY ${snap.breadth.choppy}</span>
          ${view.filter ? html`<button class="chip chip-clear" data-action="clear-filter">${icon('close', { size: 13 })}${view.filter.label}</button>` : ''}
        </div>
        <div class="flow-hud-actions">
          <span class="card-note">Hover trajectories or cards to spotlight · Click to inspect</span>
          <button class="flow-expand-btn flow-fit-btn${view.autoFit ? ' is-on' : ''}" data-action="toggle-flow-fit" aria-pressed="${view.autoFit}">Auto-fit <span id="flow-fit-badge" class="flow-fit-badge">${view.autoFit ? 'Auto' : '1:1'}</span></button>
          <button class="btn btn-quiet flow-expand-btn" data-action="toggle-flow-wide">${icon(view.wide ? 'collapse' : 'expand', { size: 14 })}${view.wide ? 'Normal view' : 'Expand full width'}</button>
        </div>
      </header>

      <div class="flow-hud-scroll" id="flow-hud-viewport">
        <div class="flow-hud-stage" id="flow-hud-stage">
          <div class="flow-hud" id="flow-hud">
          <div class="flow-fan-pane" id="flow-map"></div>

          <div class="flow-matrix-pane" aria-label="Bullish and bearish flow matrix">
            <div class="flow-matrix-half is-up">
              <div class="mx-col-6">${bull.col1.map((s) => matrixTile(s, 'bullish', 'dense'))}</div>
              <div class="mx-col-6">${bull.col2.map((s) => matrixTile(s, 'bullish', 'dense'))}</div>
              <div class="mx-col-4">${bull.col3.map((s) => matrixTile(s, 'bullish', 'med'))}</div>
              <div class="mx-col-feat">${bull.col4.map((s) => matrixTile(s, 'bullish', 'feat'))}</div>
            </div>

            <div class="flow-matrix-divider" aria-hidden="true"><span></span></div>

            <div class="flow-matrix-half is-down">
              <div class="mx-col-6">${bear.col1.map((s) => matrixTile(s, 'bearish', 'dense'))}</div>
              <div class="mx-col-6">${bear.col2.map((s) => matrixTile(s, 'bearish', 'dense'))}</div>
              <div class="mx-col-4">${bear.col3.map((s) => matrixTile(s, 'bearish', 'med'))}</div>
              <div class="mx-col-feat">${bear.col4.map((s) => matrixTile(s, 'bearish', 'feat'))}</div>
            </div>
          </div>

          <div class="flow-hero-pane" aria-label="Featured order-block setups">
            <div class="flow-hero-stack">
              ${bullHeroes.length ? bullHeroes.map((r, i) => heroFlowCard(r, 'bullish', i)) : html`<p class="hud-empty">No bullish setups cleared the choppy filter yet.</p>`}
            </div>
            <div class="flow-hero-divider" aria-hidden="true"></div>
            <div class="flow-hero-stack">
              ${bearHeroes.length ? bearHeroes.map((r, i) => heroFlowCard(r, 'bearish', i)) : html`<p class="hud-empty">No bearish setups cleared the choppy filter yet.</p>`}
            </div>
          </div>
        </div>
        </div>
      </div>
    </section>
    ${tableCard(snap)}`;
}

function levelCell(label, value) {
  return html`<div class="lv"><dt>${label}</dt><dd>${value}</dd></div>`;
}

function boardCard(r) {
  const lv = r.levels;
  const zone = lv.zone;
  const plan = lv.plan;
  const bull = r.bias === 'bullish';
  return html`
    <li class="setup-card" data-action="open-stock" data-symbol="${r.symbol}" tabindex="0">
      <div class="setup-card-id">
        <span class="board-rank">${r.rank}</span>
        <div>
          <p class="sym sym-lg">${r.symbol}</p>
          <p class="sub">${r.name}, ${r.sector}</p>
        </div>
      </div>
      <div class="setup-card-price">
        <span class="price">${num(r.ltp)}</span>
        ${change(r.change_pct)}
      </div>
      <div class="setup-card-read">
        ${buildupTag(r)}
        <span class="sub">OI ${pct(r.oi_change_pct)}, volume ${r.volume_ratio.toFixed(1)}×, trend quality ${r.trend_quality.toFixed(2)}</span>
        ${scoreMeter(r)}
      </div>
      <div class="setup-card-spark">${sparkline(r.spark, { width: 180, height: 56, band: zoneBand(r) })}</div>
      <dl class="levels">
        ${levelCell(bull ? 'S1' : 'R1', num(bull ? lv.s1 : lv.r1))}
        ${levelCell(zone ? `${zone.side === 'demand' ? 'Demand' : 'Supply'} zone` : 'Zone', zone ? `${num(zone.low)} to ${num(zone.high)}` : 'None yet')}
        ${levelCell(bull ? 'R1' : 'S1', num(bull ? lv.r1 : lv.s1))}
        ${levelCell(bull ? 'R2' : 'S2', num(bull ? lv.r2 : lv.s2))}
        ${plan
          ? levelCell('Plan from the zone', html`Entry ${num(plan.entry)}, stop ${num(plan.stop)}, target ${num(plan.targets[0])} <b class="rr">R:R ${plan.reward_to_risk.toFixed(1)}</b>`)
          : levelCell('Plan', zone && zone.state === 'broken' ? 'Zone broken, no plan' : 'No zone yet')}
      </dl>
    </li>`;
}

function boardTab(snap, side) {
  const q = view.query.trim().toLowerCase();
  const rows = snap.boards[side].filter((r) => !q || r.symbol.toLowerCase().includes(q) || r.name.toLowerCase().includes(q));
  return html`
    <section aria-labelledby="board-title">
      <header class="card-head card-head-bare">
        <h2 id="board-title">${side === 'bullish' ? 'Bullish board' : 'Bearish board'}</h2>
        <p class="card-note">Top ${snap.boards[side].length} by strength score. Levels are from the previous session's pivots and today's order-block zone. Plans are worked examples, not calls.</p>
      </header>
      ${snap.meta.settling ? html`<p class="notice">The session has just opened. Scores and zones settle after about fifteen minutes.</p>` : ''}
      <ol class="setup-cards">${rows.map(boardCard)}</ol>
      ${rows.length ? '' : html`<p class="muted">Nothing on this board matches “${view.query}”.</p>`}
    </section>`;
}

// ---------------------------------------------------------------- render

export function render(root, route) {
  const snap = app.snapshot;
  if (!snap) {
    setHTML(root, app.error ? errorState(app.error) : html`<p class="boot">Loading the session…</p>`);
    return;
  }
  const tab = TABS.some((t) => t.id === route.arg) ? route.arg : 'map';
  const keepFocus = document.activeElement && document.activeElement.id === 'flow-query';
  const caret = keepFocus ? document.activeElement.selectionStart : null;

  setHTML(root, html`
    <header class="page-head page-head-row">
      <div>
        <h1>Flow</h1>
        <p class="lede">${snap.meta.universe} F&amp;O stocks as of ${snap.meta.as_of}${snap.meta.is_replay ? ' (replay)' : ''}. ${snap.breadth.choppy} are choppy and sit out of the boards.</p>
      </div>
      <div class="page-tools">
        <div class="tabs" role="tablist" aria-label="Flow views">
          ${TABS.map((t) => html`<a class="tab${t.id === tab ? ' is-active' : ''}" role="tab" aria-selected="${t.id === tab}" href="#/flow/${t.id}">${t.label}</a>`)}
        </div>
        <label class="field field-search">${icon('filter', { size: 16 })}
          <input id="flow-query" type="search" placeholder="Filter by symbol or name" value="${view.query}" aria-label="Filter stocks by symbol or name" autocomplete="off">
        </label>
      </div>
    </header>
    <div class="stack">
      ${tab === 'market' ? marketTab(snap) : tab === 'map' ? mapTab(snap) : boardTab(snap, tab)}
    </div>`);

  if (tab === 'market') mountStrip($('#flow-strip'), snap.stocks, snap.sectors, (symbol) => hooks.openStock(symbol));
  if (tab === 'map') {
    const mapHost = $('#flow-map');
    mountFlowMap(mapHost, snap, view.filter, (filter) => { setFilter(filter); render(root, route); }, (symbol) => hooks.openStock(symbol));
    const hud = $('#flow-hud');
    if (hud && mapHost && mapHost._highlightSymbol) {
      hud.addEventListener('pointerover', (e) => {
        const card = e.target.closest('.mx-tile[data-symbol], .flow-hero-card[data-symbol]');
        mapHost._highlightSymbol(card ? card.dataset.symbol : null);
      });
      hud.addEventListener('pointerleave', () => mapHost._highlightSymbol(null));
    }
  }

  const input = $('#flow-query');
  input.addEventListener('input', debounce(() => {
    view.query = input.value;
    view.table.limit = 25;
    render(root, route);
  }, 160));
  if (keepFocus) {
    input.focus();
    input.setSelectionRange(caret, caret);
  }
  $('#app').classList.toggle('is-flow-map', tab === 'map');
  $('#app').classList.toggle('is-flow-wide', tab === 'map' && view.wide);
  if (tab === 'map') bindHudResize();
}

on('toggle-flow-fit', () => {
  view.autoFit = !view.autoFit;
  render($('#view'), app.route);
});

on('toggle-flow-wide', () => {
  view.wide = !view.wide;
  render($('#view'), app.route);
});

on('pick-sector', (el) => {
  const name = el.dataset.sector;
  const same = view.filter && view.filter.type === 'sector' && view.filter.key === name;
  setFilter(same ? null : { type: 'sector', key: name, label: name });
  if (app.route.name === 'flow' && (!app.route.arg || app.route.arg === 'market' || app.route.arg === 'map')) {
    render($('#view'), app.route);
    if (!same) $('#stock-table').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else {
    go('flow/map');
  }
});

on('clear-filter', () => {
  setFilter(null);
  render($('#view'), app.route);
});

on('sort-table', (el) => {
  const key = el.dataset.key;
  const sort = view.table.sort;
  view.table.sort = sort.key === key ? { key, dir: -sort.dir } : { key, dir: ['symbol', 'sector', 'buildup'].includes(key) ? 1 : -1 };
  render($('#view'), app.route);
});

on('table-show-all', () => {
  view.table.limit = 0;
  render($('#view'), app.route);
});
