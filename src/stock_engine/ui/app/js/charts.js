// Charts for the terminal, drawn as SVG by hand. Colours come from CSS
// classes so both themes work; direction is always doubled with a sign,
// an arrow or a solid/hollow marker so it never rests on colour alone.

import { raw, html, esc, clamp, pct, num, inr, showTip, hideTip } from './util.js';

const f1 = (n) => Number(n).toFixed(1);

const BUILDUP_UP = new Set(['long_buildup', 'short_covering']);
const BUILDUP_FRESH = new Set(['long_buildup', 'short_buildup']);

export function labelToMinute(label, openMinute = 570) {
  const [h, m] = label.split(':').map(Number);
  return h * 60 + m - openMinute; // default 09:30 is minute 0
}

export function minuteToLabel(minute, openMinute = 570) {
  const total = openMinute + Math.round(minute);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function niceStep(span, target = 4) {
  const rough = span / target;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const unit = rough / pow;
  return (unit >= 5 ? 5 : unit >= 2 ? 2 : 1) * pow;
}

/** Push labels apart vertically so none overlap. Mutates and returns the list (each item has .y). */
function spreadLabels(items, minGap, top, bottom) {
  items.sort((a, b) => a.y - b.y);
  for (let i = 1; i < items.length; i++) {
    if (items[i].y - items[i - 1].y < minGap) items[i].y = items[i - 1].y + minGap;
  }
  const overflow = items.length ? items[items.length - 1].y - bottom : 0;
  if (overflow > 0) {
    for (let i = items.length - 1; i >= 0; i--) {
      items[i].y -= overflow;
      if (i > 0 && items[i].y - items[i - 1].y >= minGap) break;
    }
    for (let i = items.length - 2; i >= 0; i--) {
      if (items[i + 1].y - items[i].y < minGap) items[i].y = items[i + 1].y - minGap;
    }
  }
  for (const item of items) item.y = Math.max(top, item.y);
  return items;
}

// ---------------------------------------------------------------- sparkline

/**
 * Small line of a stock's % move since the previous close.
 * `band` is an optional [low, high] zone in the same % units.
 */
export function sparkline(values, { width = 96, height = 28, band = null } = {}) {
  if (!values || values.length < 2) {
    return raw(`<svg class="spark" width="${width}" height="${height}" aria-hidden="true"></svg>`);
  }
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (band) { lo = Math.min(lo, band[0]); hi = Math.max(hi, band[1]); }
  if (hi - lo < 0.2) { hi += 0.1; lo -= 0.1; }
  const pad = 3;
  const x = (i) => pad + (i / (values.length - 1)) * (width - 2 * pad);
  const y = (v) => pad + (1 - (v - lo) / (hi - lo)) * (height - 2 * pad);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${f1(x(i))},${f1(y(v))}`).join('');
  const last = values[values.length - 1];
  const dir = last > 0.05 ? 'up' : last < -0.05 ? 'down' : 'flat';
  const bandRect = band
    ? `<rect class="spark-band band-${dir}" x="${pad}" y="${f1(y(band[1]))}" width="${width - 2 * pad}" height="${f1(Math.max(1.5, y(band[0]) - y(band[1])))}"/>`
    : '';
  return raw(
    `<svg class="spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">` +
    bandRect +
    `<line class="spark-zero" x1="${pad}" x2="${width - pad}" y1="${f1(y(0))}" y2="${f1(y(0))}"/>` +
    `<path class="spark-line s-${dir}" d="${d}"/>` +
    `<circle class="spark-dot f-${dir}" cx="${f1(x(values.length - 1))}" cy="${f1(y(last))}" r="2.300"/></svg>`
  );
}

// ---------------------------------------------------------------- breadth histogram

export function mountHistogram(el, bins) {
  const W = Math.max(280, el.clientWidth);
  const H = 156;
  const top = 20, bottom = 26;
  const gap = 3;
  const n = bins.length;
  const bw = (W - gap * (n - 1)) / n;
  const base = H - bottom;
  const max = Math.max(1, ...bins.map((b) => b.count));
  const edges = ['−3', '−2', '−1', '−0.5', '0', '+0.5', '+1', '+2', '+3'];

  let out = '';
  bins.forEach((bin, i) => {
    const x = i * (bw + gap);
    const h = bin.count ? Math.max(3, (bin.count / max) * (base - top)) : 0;
    const y = base - h;
    const r = Math.min(4, h, bw / 2);
    if (h > 0) {
      out += `<path class="hist-bar f-${bin.side}" d="M${f1(x)},${base}V${f1(y + r)}Q${f1(x)},${f1(y)} ${f1(x + r)},${f1(y)}H${f1(x + bw - r)}Q${f1(x + bw)},${f1(y)} ${f1(x + bw)},${f1(y + r)}V${base}Z"/>`;
    }
    out += `<text class="hist-count" x="${f1(x + bw / 2)}" y="${f1(y - 5)}" text-anchor="middle">${bin.count}</text>`;
    out += `<rect class="hit" data-i="${i}" x="${f1(x)}" y="0" width="${f1(bw + gap)}" height="${H}"/>`;
  });
  edges.forEach((label, i) => {
    const x = (i + 1) * (bw + gap) - gap / 2;
    out += `<text class="axis-label" x="${f1(x)}" y="${H - 8}" text-anchor="middle">${label}</text>`;
  });
  const zeroX = 5 * (bw + gap) - gap / 2;
  out += `<line class="axis-zero" x1="${f1(zeroX)}" x2="${f1(zeroX)}" y1="${top - 12}" y2="${base}"/>`;
  out += `<line class="axis-line" x1="0" x2="${W}" y1="${base}" y2="${base}"/>`;

  el.innerHTML = `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Stocks grouped by percent change from the previous close">${out}</svg>`;
  el.onpointermove = (event) => {
    const hit = event.target.closest('.hit');
    if (!hit) return hideTip();
    const bin = bins[Number(hit.dataset.i)];
    showTip(html`<strong>${bin.count} stocks</strong><span>${bin.label}</span>`, event.clientX, event.clientY);
  };
  el.onpointerleave = hideTip;
}

// ---------------------------------------------------------------- session ribbon

/**
 * The trading day as one strip: advancing stocks above the midline,
 * declining below, a needle at the time being shown. Drag (or arrow keys)
 * to replay the session.
 */
export function mountRibbon(el, { timeline, meta }, onScrub) {
  const W = Math.max(240, el.clientWidth);
  const H = 56;
  const padX = 8;
  const total = meta.session_minutes;
  const openMin = meta.open_minute ?? 570;
  const mid = 24;
  const amp = 19;
  const scale = meta.universe * 0.8;
  const x = (minute) => padX + (minute / total) * (W - 2 * padX);
  const minutes = timeline.times.map((t) => labelToMinute(t, openMin));
  const live = meta.live_minute;

  let up = `M${f1(x(0))},${mid}`;
  let down = `M${f1(x(0))},${mid}`;
  minutes.forEach((m, i) => {
    if (i === 0) {
      up += `L${f1(x(0))},${f1(mid - (timeline.advancing[0] / scale) * amp)}`;
      down += `L${f1(x(0))},${f1(mid + (timeline.declining[0] / scale) * amp)}`;
    }
    up += `L${f1(x(m))},${f1(mid - (timeline.advancing[i] / scale) * amp)}`;
    down += `L${f1(x(m))},${f1(mid + (timeline.declining[i] / scale) * amp)}`;
  });
  up += `L${f1(x(live))},${mid}Z`;
  down += `L${f1(x(live))},${mid}Z`;

  let ticks = '';
  // Hour labels thin out on narrow ribbons so they never run into each other or the end labels.
  const labelled = W >= 520 ? [10, 11, 12, 13, 14, 15] : W >= 300 ? [11, 13] : [12];
  for (let hour = 10; hour <= 15; hour++) {
    const m = hour * 60 - openMin;
    ticks += `<line class="rib-tick" x1="${f1(x(m))}" x2="${f1(x(m))}" y1="${mid - amp}" y2="${mid + amp}"/>`;
    if (labelled.includes(hour)) ticks += `<text class="rib-label" x="${f1(x(m))}" y="${H - 2}" text-anchor="middle">${hour}:00</text>`;
  }
  ticks += `<text class="rib-label" x="${padX}" y="${H - 2}">${minuteToLabel(0, openMin)}</text>` +
    `<text class="rib-label" x="${W - padX}" y="${H - 2}" text-anchor="end">15:30</text>`;

  const needleX = x(meta.minute);
  el.innerHTML =
    `<svg class="ribbon" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" tabindex="0" role="slider" ` +
    `aria-label="Session time. Drag or use arrow keys to replay." aria-valuemin="5" aria-valuemax="${live}" ` +
    `aria-valuenow="${meta.minute}" aria-valuetext="${esc(meta.as_of)}">` +
    `<defs>` +
    `<pattern id="rib-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line class="rib-hatch" x1="0" y1="0" x2="0" y2="6"/></pattern>` +
    `<clipPath id="rib-past"><rect x="0" y="0" width="${f1(needleX)}" height="${H}"/></clipPath>` +
    `<clipPath id="rib-ahead"><rect x="${f1(needleX)}" y="0" width="${f1(W - needleX)}" height="${H}"/></clipPath>` +
    `</defs>` +
    `<rect class="rib-track" x="${padX}" y="${mid - amp}" width="${W - 2 * padX}" height="${amp * 2}" rx="4"/>` +
    (live < total ? `<rect class="rib-future" x="${f1(x(live))}" y="${mid - amp}" width="${f1(x(total) - x(live))}" height="${amp * 2}" fill="url(#rib-hatch)"/>` : '') +
    ticks +
    `<g clip-path="url(#rib-past)"><path class="rib-area f-up" d="${up}"/><path class="rib-area f-down" d="${down}"/></g>` +
    `<g clip-path="url(#rib-ahead)" class="rib-dim"><path class="rib-area f-up" d="${up}"/><path class="rib-area f-down" d="${down}"/></g>` +
    `<line class="rib-mid" x1="${padX}" x2="${W - padX}" y1="${mid}" y2="${mid}"/>` +
    `<g class="rib-needle" transform="translate(${f1(needleX)},0)"><line x1="0" x2="0" y1="${mid - amp - 3}" y2="${mid + amp + 3}"/><circle cx="0" cy="${mid - amp - 3}" r="4"/></g>` +
    `</svg>`;

  const svg = el.firstChild;
  const needle = svg.querySelector('.rib-needle');
  const state = { dragging: false };

  const minuteAt = (clientX) => {
    const rect = svg.getBoundingClientRect();
    const position = ((clientX - rect.left - padX) / (rect.width - 2 * padX)) * total;
    return clamp(Math.round(position / 5) * 5, 5, live);
  };
  const moveNeedle = (minute) => needle.setAttribute('transform', `translate(${f1(x(minute))},0)`);
  const commit = (minute, final) => onScrub(minute >= live - 2 ? null : minute, final);

  svg.addEventListener('pointerdown', (event) => {
    state.dragging = true;
    svg.setPointerCapture(event.pointerId);
    const minute = minuteAt(event.clientX);
    moveNeedle(minute);
    commit(minute, false);
  });
  svg.addEventListener('pointermove', (event) => {
    const minute = minuteAt(event.clientX);
    if (state.dragging) {
      moveNeedle(minute);
      commit(minute, false);
    }
    const i = Math.max(0, minutes.findIndex((m) => m >= minute));
    showTip(
      html`<strong>${minuteToLabel(minute, openMin)}</strong><span>${timeline.advancing[i]} up, ${timeline.declining[i]} down</span><span class="tip-hint">${state.dragging ? 'Release to stay here' : 'Drag to replay'}</span>`,
      event.clientX, event.clientY
    );
  });
  const end = (event) => {
    if (!state.dragging) return;
    state.dragging = false;
    commit(minuteAt(event.clientX), true);
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('pointerleave', hideTip);
  let cursor = meta.minute;   // repeated key presses add up even before the next refresh lands
  svg.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -5, ArrowRight: 5, PageDown: -30, PageUp: 30 }[event.key];
    if (step) cursor = clamp(Math.round((cursor + step) / 5) * 5, 5, live);
    else if (event.key === 'Home') cursor = 5;
    else if (event.key === 'End') cursor = live;
    else return;
    event.preventDefault();
    moveNeedle(cursor);
    state.dragging = true;      // hold the ribbon in place while keys are still coming
    commit(cursor, false);
    clearTimeout(state.keyTimer);
    state.keyTimer = setTimeout(() => commit(cursor, true), 350);
  });
  return state;
}

// ---------------------------------------------------------------- sector lines

/** All sectors as context lines; the three strongest and three weakest are emphasised and labelled. */
export function mountSectorLines(el, sectors, meta) {
  const W = Math.max(300, el.clientWidth);
  const H = 236;
  const m = { top: 12, right: 132, bottom: 24, left: 40 };
  const plotW = W - m.left - m.right;
  const plotH = H - m.top - m.bottom;
  const lastIdx = sectors[0].path.length - 1;

  const all = sectors.flatMap((s) => s.path);
  let lo = Math.min(0, ...all), hi = Math.max(0, ...all);
  const padY = Math.max(0.1, (hi - lo) * 0.1);
  lo -= padY; hi += padY;
  // index 0 is the open (minute 0); index k is the close of bar k, and the last bar may be partial
  const xi = (i) => m.left + (Math.min(i * meta.bar_minutes, meta.minute) / meta.session_minutes) * plotW;
  const y = (v) => m.top + (1 - (v - lo) / (hi - lo)) * plotH;

  const focus = new Set([...sectors.slice(0, 3), ...sectors.slice(-3)].map((s) => s.name));
  const step = niceStep(hi - lo, 4);
  let grid = '';
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    const value = Math.abs(v) < 1e-9 ? 0 : v;
    grid += `<line class="${value === 0 ? 'axis-zero' : 'grid-line'}" x1="${m.left}" x2="${m.left + plotW}" y1="${f1(y(value))}" y2="${f1(y(value))}"/>` +
      `<text class="axis-label" x="${m.left - 6}" y="${f1(y(value) + 4)}" text-anchor="end">${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(step < 1 ? 1 : 0)}%</text>`;
  }
  const openMin = meta.open_minute ?? 570;
  const openLabel = minuteToLabel(0, openMin);
  for (const label of [openLabel, '11:00', '13:00', '15:30']) {
    const minute = labelToMinute(label, openMin);
    const anchor = minute === 0 ? 'start' : minute === meta.session_minutes ? 'end' : 'middle';
    grid += `<text class="axis-label" x="${f1(m.left + (minute / meta.session_minutes) * plotW)}" y="${H - 6}" text-anchor="${anchor}">${label}</text>`;
  }

  const pathOf = (s) => s.path.map((v, i) => `${i ? 'L' : 'M'}${f1(xi(i))},${f1(y(v))}`).join('');
  let lines = '';
  for (const s of sectors) {
    if (!focus.has(s.name)) lines += `<path class="sl sl-ctx" data-name="${esc(s.name)}" d="${pathOf(s)}"/>`;
  }
  const labels = [];
  for (const s of sectors) {
    if (!focus.has(s.name)) continue;
    const dir = s.change_pct > 0.05 ? 'up' : s.change_pct < -0.05 ? 'down' : 'flat';
    lines += `<path class="sl sl-halo" d="${pathOf(s)}"/><path class="sl sl-focus s-${dir}" data-name="${esc(s.name)}" d="${pathOf(s)}"/>`;
    labels.push({ s, dir, y: y(s.path[lastIdx]), anchorY: y(s.path[lastIdx]) });
  }
  spreadLabels(labels, 15, m.top + 6, H - m.bottom - 2);
  const endX = xi(lastIdx);
  const labelX = m.left + plotW + 14;
  let labelOut = '';
  for (const { s, dir, y: ly, anchorY } of labels) {
    labelOut +=
      `<path class="sl-leader" d="M${f1(endX + 3)},${f1(anchorY)}L${f1(labelX - 6)},${f1(ly)}"/>` +
      `<circle class="f-${dir}" cx="${f1(endX)}" cy="${f1(anchorY)}" r="3.200"/>` +
      `<text class="sl-label" x="${labelX}" y="${f1(ly + 4)}">${esc(s.name)} <tspan class="sl-value">${pct(s.change_pct)}</tspan></text>`;
  }

  el.innerHTML =
    `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Sector moves through the session">` +
    grid + lines + labelOut +
    `<line class="crosshair" x1="0" x2="0" y1="${m.top}" y2="${m.top + plotH}" visibility="hidden"/>` +
    `<rect class="hit" x="${m.left}" y="${m.top}" width="${plotW}" height="${plotH}"/></svg>`;

  const svg = el.firstChild;
  const cross = svg.querySelector('.crosshair');
  const focusList = sectors.filter((s) => focus.has(s.name));
  svg.querySelector('.hit').addEventListener('pointermove', (event) => {
    const rect = svg.getBoundingClientRect();
    const px = (event.clientX - rect.left) * (W / rect.width);
    const minute = ((px - m.left) / plotW) * meta.session_minutes;
    const i = clamp(Math.round(minute / meta.bar_minutes), 0, lastIdx);
    cross.setAttribute('x1', f1(xi(i)));
    cross.setAttribute('x2', f1(xi(i)));
    cross.setAttribute('visibility', 'visible');
    const rows = [...focusList].sort((a, b) => b.path[i] - a.path[i]);
    showTip(
      html`<strong>${i === lastIdx ? meta.as_of : minuteToLabel(i * meta.bar_minutes, openMin)}</strong>${rows.map(
        (s) => html`<span class="tip-row"><i class="key f-${s.path[i] > 0.05 ? 'up' : s.path[i] < -0.05 ? 'down' : 'flat'}"></i>${s.name}<b>${pct(s.path[i])}</b></span>`
      )}`,
      event.clientX, event.clientY
    );
  });
  svg.querySelector('.hit').addEventListener('pointerleave', () => {
    cross.setAttribute('visibility', 'hidden');
    hideTip();
  });

  return {
    /** Emphasise one sector by name (from the lists beside the chart); null clears it. */
    highlight(name) {
      svg.classList.toggle('has-pick', Boolean(name));
      for (const path of svg.querySelectorAll('.sl[data-name]')) path.classList.toggle('pick', path.dataset.name === name);
    },
  };
}

// ---------------------------------------------------------------- market strip

/** Every stock as one dot, placed by its % change and stacked where they crowd. */
export function mountStrip(el, stocks, sectors, onOpen) {
  const W = Math.max(320, el.clientWidth);
  const H = 204;
  const m = { top: 48, bottom: 26, left: 10, right: 10 };
  const plotW = W - m.left - m.right;
  const base = H - m.bottom;
  const limit = 4.5;
  const x = (v) => m.left + ((clamp(v, -limit, limit) + limit) / (2 * limit)) * plotW;
  const pitch = 9;
  const sorted = [...stocks].sort((a, b) => a.change_pct - b.change_pct);
  const stacks = new Map();
  const placed = sorted.map((s) => {
    const bin = Math.round((x(s.change_pct) - m.left) / pitch);
    const level = stacks.get(bin) || 0;
    stacks.set(bin, level + 1);
    return { s, bin, level };
  });
  const tallest = Math.max(1, ...stacks.values());
  const pitchY = Math.min(pitch, (base - m.top - 6) / tallest);

  let dots = '';
  placed.forEach(({ s, bin, level }, i) => {
    const dir = s.change_pct > 0.05 ? 'up' : s.change_pct < -0.05 ? 'down' : 'flat';
    const fresh = BUILDUP_FRESH.has(s.buildup);
    dots += `<circle class="dot ${fresh ? 'f-' + dir : 'o-' + dir}${s.bias === 'choppy' ? ' dot-quiet' : ''}" data-i="${i}" ` +
      `cx="${f1(m.left + bin * pitch)}" cy="${f1(base - 6 - level * pitchY)}" r="3.500"/>`;
  });

  let axis = `<line class="axis-line" x1="${m.left}" x2="${W - m.right}" y1="${base}" y2="${base}"/>`;
  for (let v = -4; v <= 4; v++) {
    axis += `<line class="${v === 0 ? 'axis-zero' : 'axis-tick'}" x1="${f1(x(v))}" x2="${f1(x(v))}" y1="${v === 0 ? m.top - 4 : base}" y2="${base + 4}"/>` +
      `<text class="axis-label" x="${f1(x(v))}" y="${H - 6}" text-anchor="middle">${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}%</text>`;
  }

  // The two flags sit on separate rows so their labels can never overlap, however close the sectors are.
  const flag = (sector, word, row) => {
    const fx = x(sector.change_pct);
    const anchor = fx > W - 190 ? 'end' : fx < 190 ? 'start' : 'middle';
    const dir = sector.change_pct > 0.05 ? 'up' : sector.change_pct < -0.05 ? 'down' : 'flat';
    const ty = 12 + row * 16;
    return `<line class="flag-stem s-${dir}" x1="${f1(fx)}" x2="${f1(fx)}" y1="${ty + 5}" y2="${base}"/>` +
      `<text class="flag-label" x="${f1(fx)}" y="${ty}" text-anchor="${anchor}">${word} sector: ${esc(sector.name)} ${pct(sector.change_pct)}</text>`;
  };
  const flags = sectors.length > 1 ? flag(sectors[0], 'Leading', 0) + flag(sectors[sectors.length - 1], 'Lagging', 1) : '';

  el.innerHTML =
    `<svg class="chart strip" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Every stock placed by its percent change">` +
    flags + axis + dots + `</svg>`;
  const svg = el.firstChild;
  svg.addEventListener('pointermove', (event) => {
    const dot = event.target.closest('.dot');
    if (!dot) return hideTip();
    const s = placed[Number(dot.dataset.i)].s;
    showTip(
      html`<strong>${s.symbol}</strong><span>${pct(s.change_pct)} at ${inr(s.ltp)}</span><span>${s.buildup_label}${s.bias === 'choppy' ? ', choppy' : ''}</span>`,
      event.clientX, event.clientY
    );
  });
  svg.addEventListener('pointerleave', hideTip);
  svg.addEventListener('click', (event) => {
    const dot = event.target.closest('.dot');
    if (dot) onOpen(placed[Number(dot.dataset.i)].s.symbol);
  });
}

// ---------------------------------------------------------------- flow map (Image 2 Neural Trajectory Fan + Spine)

function smoothSeries(pts, steps = 16) {
  if (!pts || pts.length <= 2) return pts || [0, 0];
  const out = [0]; // always originate cleanly from 0% at open
  const n = pts.length;
  for (let i = 1; i < steps - 1; i++) {
    const pos = (i / (steps - 1)) * (n - 1);
    const lo = Math.max(0, Math.floor(pos) - 2);
    const hi = Math.min(n - 1, Math.ceil(pos) + 2);
    let sum = 0;
    let cnt = 0;
    for (let k = lo; k <= hi; k++) { sum += pts[k]; cnt++; }
    out.push(sum / cnt);
  }
  out.push(pts[n - 1]);
  return out;
}

function catmullRomPath(coords) {
  if (coords.length < 2) return '';
  let d = `M${f1(coords[0][0])},${f1(coords[0][1])}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[Math.max(0, i - 1)];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[Math.min(coords.length - 1, i + 2)];
    const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
    const cp1y = p1[1] + (p2[1] - p0[1]) / 6;
    const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
    const cp2y = p2[1] - (p3[1] - p1[1]) / 6;
    d += `C${f1(cp1x)},${f1(cp1y)} ${f1(cp2x)},${f1(cp2y)} ${f1(p2[0])},${f1(p2[1])}`;
  }
  return d;
}

/**
 * Left zone of the institutional Flow HUD (orderblock.com graph clone):
 * 1) Top dual-sided breadth strip + Bullish/Bearish totals
 * 2) Left sector rail with % change pills (click to filter)
 * 3) Wide smooth multi-stock intraday trajectories fanning from 0% origin
 * 4) Signature curved crescent density spine + cluster brackets + Bezier filaments
 * 5) OrderBlock-style hover spotlight + floating stock preview card
 */
export function mountFlowMap(el, snapshot, selected, onSelect, onOpenStock) {
  const W = Math.max(600, el.clientWidth || 620);
  const H = 768;
  const stocks = snapshot.stocks;
  const sectors = snapshot.sectors;
  const meta = snapshot.meta;
  const breadth = snapshot.breadth;
  const openMin = meta.open_minute ?? 570;

  const railW = 104;
  const spineX = W - 106;
  const plotLeft = 36;
  const plotRight = spineX - 6;
  const plotW = Math.max(280, plotRight - plotLeft);
  const yTop = 58;
  const yBottom = H - 24;
  const yMid = (yTop + yBottom) / 2;

  const maxAbs = Math.max(
    2.8,
    ...stocks.map((s) => Math.max(0, ...s.spark.map((v) => Math.abs(v))))
  ) * 1.12;
  const yForPct = (val) => yMid - clamp(val / maxAbs, -0.96, 0.96) * ((yBottom - yTop) / 2 - 12);

  // Top dual-sided breadth histogram strip (3 origin rings + oscillating red/green strip)
  let topStrip = '';
  const bins = breadth.histogram || [];
  const stripX = 42;
  const stripW = Math.max(240, spineX - 134);
  const stripBaseY = 26;
  const maxBin = Math.max(1, ...bins.map((b) => b.count));
  topStrip += `<line x1="14" x2="36" y1="${stripBaseY}" y2="${stripBaseY}" stroke="rgba(255,77,103,0.65)" stroke-width="1"/>` +
    `<circle cx="15" cy="${stripBaseY}" r="4.5" fill="none" stroke="rgba(226,232,240,0.5)" stroke-width="1"/><circle cx="15" cy="${stripBaseY}" r="1.8" fill="#ff4d67"/>` +
    `<circle cx="24" cy="${stripBaseY}" r="3.8" fill="none" stroke="rgba(226,232,240,0.4)" stroke-width="1"/><circle cx="24" cy="${stripBaseY}" r="1.5" fill="#ff4d67"/>` +
    `<circle cx="32" cy="${stripBaseY}" r="3.2" fill="none" stroke="rgba(226,232,240,0.35)" stroke-width="1"/><circle cx="32" cy="${stripBaseY}" r="1.3" fill="#ff4d67"/>`;
  if (bins.length) {
    const bw = stripW / bins.length;
    topStrip += `<line class="fh-strip-base" x1="${stripX}" x2="${stripX + stripW}" y1="${stripBaseY}" y2="${stripBaseY}"/>`;
    bins.forEach((b, k) => {
      const bh = Math.max(2, (b.count / maxBin) * 18);
      const cls = b.side === 'up' ? 'f-up' : 'f-down';
      const bx = stripX + k * bw + 1.5;
      topStrip += b.side === 'up'
        ? `<rect class="${cls}" opacity="0.9" x="${f1(bx)}" y="${f1(stripBaseY - bh)}" width="${f1(Math.max(2, bw - 3))}" height="${f1(bh)}" rx="1"/>`
        : `<rect class="${cls}" opacity="0.9" x="${f1(bx)}" y="${f1(stripBaseY)}" width="${f1(Math.max(2, bw - 3))}" height="${f1(Math.min(18, bh))}" rx="1"/>`;
      if (k % 5 === 0) {
        topStrip += `<circle class="f-${b.side === 'up' ? 'up' : 'down'}" cx="${f1(bx)}" cy="${stripBaseY}" r="1.6" opacity="0.9"/>`;
      }
    });
  }
  topStrip += `<text class="fh-top-stat t-up" x="${spineX - 78}" y="20">▲ BULLISH ${breadth.advancing}</text>` +
    `<text class="fh-top-stat t-down" x="${spineX - 78}" y="35">▼ BEARISH ${breadth.declining}</text>`;

  // Horizontal micro-grid + OrderBlock cyan data-bands + glowing white apex comet at 0%
  let grid = `<line class="fh-band-blue" x1="${plotLeft}" x2="${spineX}" y1="${f1(yForPct(maxAbs * 0.56))}" y2="${f1(yForPct(maxAbs * 0.56))}"/>` +
    `<line class="fh-band-blue" x1="${plotLeft}" x2="${spineX}" y1="${f1(yForPct(maxAbs * 0.28))}" y2="${f1(yForPct(maxAbs * 0.28))}"/>` +
    `<line class="fh-zero" x1="${plotLeft}" x2="${spineX}" y1="${f1(yMid)}" y2="${f1(yMid)}"/>` +
    `<polygon class="fh-comet-apex" points="${plotLeft},${f1(yMid)} ${plotLeft + 44},${f1(yMid - 1.6)} ${plotLeft + 74},${f1(yMid)} ${plotLeft + 44},${f1(yMid + 1.6)}"/>` +
    `<circle class="fh-origin" cx="${f1(plotLeft)}" cy="${f1(yMid)}" r="3.8"/>`;
  for (const lvl of [-2, -1, 1, 2]) {
    if (Math.abs(lvl) <= maxAbs) {
      const yy = f1(yForPct(lvl));
      grid += `<line class="fh-grid" x1="${plotLeft}" x2="${plotRight}" y1="${yy}" y2="${yy}"/>` +
        `<text class="fh-axis" x="${plotLeft + 6}" y="${Number(yy) - 3}">${lvl > 0 ? '+' : '−'}${Math.abs(lvl)}%</text>`;
    }
  }
  const openLbl = minuteToLabel(0, openMin);
  for (const label of [openLbl, '11:00', '13:00', '15:30']) {
    const m = labelToMinute(label, openMin);
    const xx = plotLeft + (m / Math.max(1, meta.session_minutes)) * plotW;
    const anchor = m === 0 ? 'start' : m >= meta.session_minutes ? 'end' : 'middle';
    grid += `<text class="fh-axis" x="${f1(xx)}" y="${H - 7}" text-anchor="${anchor}">${label}</text>`;
  }

  // Far-left vertical bull/bear rail + subtle clickable sector pills tucked over left canvas edge
  let rail = `<line class="fh-rail-up" x1="16" x2="16" y1="${yTop}" y2="${f1(yMid - 6)}"/>` +
    `<circle cx="16" cy="${f1(yMid)}" r="2.2" fill="#edf2f9"/>` +
    `<line class="fh-rail-down" x1="16" x2="16" y1="${f1(yMid + 6)}" y2="${yBottom}"/>`;
  const secStep = (yBottom - yTop) / Math.max(1, sectors.length);
  sectors.forEach((sec, idx) => {
    const cy = yTop + (idx + 0.5) * secStep;
    const dir = sec.change_pct > 0.05 ? 'up' : sec.change_pct < -0.05 ? 'down' : 'flat';
    const isPicked = selected && selected.type === 'sector' && selected.key === sec.name;
    const shortName = sec.name.length > 12 ? sec.name.slice(0, 11) + '…' : sec.name;
    rail += `<g class="fh-sec${isPicked ? ' is-picked' : ''}" data-sector="${esc(sec.name)}" tabindex="0" role="button">` +
      `<rect class="fh-sec-hit" x="22" y="${f1(cy - secStep / 2)}" width="${railW - 4}" height="${f1(secStep)}" rx="4"/>` +
      `<text class="fh-sec-name" x="80" y="${f1(cy + 3.5)}" text-anchor="end">${esc(shortName)}</text>` +
      `<rect class="fh-sec-pill f-pill-${dir}" x="83" y="${f1(cy - 6.5)}" width="35" height="13" rx="3"/>` +
      `<text class="fh-sec-pct t-${dir}" x="100.5" y="${f1(cy + 3)}" text-anchor="middle">${sec.change_pct >= 0 ? '+' : '−'}${Math.abs(sec.change_pct).toFixed(1)}%</text>` +
      `</g>`;
  });

  // Smooth wide sweeping trajectories across session
  const xEnd = plotLeft + (meta.minute / Math.max(1, meta.session_minutes)) * plotW;
  const spanX = Math.max(40, xEnd - plotLeft);
  let paths = '';
  const endpoints = [];

  stocks.forEach((s, idx) => {
    const rawSpark = s.spark && s.spark.length ? s.spark : [0, s.change_pct];
    const smooth = smoothSeries(rawSpark, 16);
    const denom = Math.max(1, smooth.length - 1);
    const coords = smooth.map((v, k) => {
      const t = k / denom;
      // Progressive trumpet opening envelope from 0% origin without flat clamping
      const shaped = k === 0 ? 0 : v * Math.pow(t, 0.35);
      return [plotLeft + t * spanX, yForPct(shaped)];
    });
    const dir = s.bias === 'choppy' ? 'flat' : s.change_pct >= 0 ? 'up' : 'down';
    const d = catmullRomPath(coords);
    const finalY = coords[coords.length - 1][1];
    const matchSel = !selected
      || (selected.type === 'sector' && s.sector === selected.key)
      || (selected.type === 'buildup' && s.buildup === selected.key)
      || (selected.type === 'bias' && s.bias === selected.key);
    const dim = selected && !matchSel ? ' is-dim' : '';
    const strong = s.score >= 55 ? ' is-strong' : '';
    paths += `<path class="fh-traj fh-traj-${dir}${strong}${dim}" data-i="${idx}" data-sym="${esc(s.symbol)}" d="${d}"/>`;
    endpoints.push({ s, dir, y: finalY });
  });

  // Vertical glowing spine + dotted interior scanlines + right crescent lens curtain
  const bullPts = endpoints.filter((e) => e.dir === 'up');
  const bearPts = endpoints.filter((e) => e.dir === 'down');
  const bullTop = bullPts.length ? Math.min(...bullPts.map((e) => e.y)) - 8 : yTop + 18;
  const bullBot = bullPts.length ? Math.max(...bullPts.map((e) => e.y)) + 8 : yMid - 46;
  const bearTop = bearPts.length ? Math.min(...bearPts.map((e) => e.y)) - 8 : yMid + 46;
  const bearBot = bearPts.length ? Math.max(...bearPts.map((e) => e.y)) + 8 : yBottom - 18;

  let spine = `<line class="fh-spine" x1="${spineX}" x2="${spineX}" y1="${yTop}" y2="${yBottom}"/>`;
  const rungCount = 112;
  const rungStep = (yBottom - yTop) / rungCount;
  const halfH = (yBottom - yTop) / 2;
  const crescentPts = [];
  for (let r = 0; r < rungCount; r++) {
    const ry = yTop + (r + 0.5) * rungStep;
    const normDist = Math.abs(ry - yMid) / Math.max(1, halfH); // 0 at center, 1 at top/bottom
    const inBand = endpoints.filter((e) => Math.abs(e.y - ry) <= rungStep * 1.5).length;
    const crescent = 6 + 34 * Math.pow(normDist, 1.45);
    const barLen = clamp(crescent + inBand * 1.0, 6, 44);
    const leftLen = clamp(24 + (1 - normDist) * 140 + inBand * 22, 28, plotW * 0.72);
    const cls = ry <= yMid ? 'fh-rung-up' : 'fh-rung-down';
    spine += `<line class="fh-scan ${cls}" x1="${f1(spineX - leftLen)}" x2="${spineX}" y1="${f1(ry)}" y2="${f1(ry)}"/>` +
      `<line class="fh-rung ${cls}" x1="${spineX}" x2="${f1(spineX + barLen)}" y1="${f1(ry)}" y2="${f1(ry)}"/>`;
    crescentPts.push([spineX + barLen, ry]);
  }
  if (crescentPts.length > 2) {
    spine += `<path class="fh-crescent-edge" d="${catmullRomPath(crescentPts)}"/>`;
  }

  // Open OrderBlock [ ] corner brackets for Bullish and Bearish clusters
  const bBoxH = Math.max(54, Math.min(yMid - yTop - 18, bullBot - bullTop));
  const bBoxY = clamp(bullTop, yTop + 4, yMid - bBoxH - 12);
  const bxL = spineX - 8;
  const bxR = spineX + 32;
  spine += `<g class="fh-cluster" data-bias="bullish" tabindex="0" role="button">` +
    `<rect class="fh-box fh-box-up" x="${bxL}" y="${f1(bBoxY)}" width="${bxR - bxL}" height="${f1(bBoxH)}" rx="2"/>` +
    `<path class="fh-bracket-up" d="M${bxL + 8},${f1(bBoxY)}H${bxL}V${f1(bBoxY + bBoxH)}H${bxL + 8} M${bxR - 8},${f1(bBoxY)}H${bxR}V${f1(bBoxY + bBoxH)}H${bxR - 8}"/>` +
    `<text class="fh-box-lbl t-up" x="${(bxL + bxR) / 2}" y="${f1(bBoxY - 6)}" text-anchor="middle">${bullPts.length}</text>` +
    `</g>`;

  const rBoxH = Math.max(54, Math.min(yBottom - yMid - 18, bearBot - bearTop));
  const rBoxY = clamp(bearTop, yMid + 12, yBottom - rBoxH - 4);
  spine += `<g class="fh-cluster" data-bias="bearish" tabindex="0" role="button">` +
    `<rect class="fh-box fh-box-down" x="${bxL}" y="${f1(rBoxY)}" width="${bxR - bxL}" height="${f1(rBoxH)}" rx="2"/>` +
    `<path class="fh-bracket-down" d="M${bxL + 8},${f1(rBoxY)}H${bxL}V${f1(rBoxY + rBoxH)}H${bxL + 8} M${bxR - 8},${f1(rBoxY)}H${bxR}V${f1(rBoxY + rBoxH)}H${bxR - 8}"/>` +
    `<text class="fh-box-lbl t-down" x="${(bxL + bxR) / 2}" y="${f1(rBoxY + rBoxH + 12)}" text-anchor="middle">${bearPts.length}</text>` +
    `</g>`;

  // Bezier filaments connecting crescent curtain -> 6 matrix rows per half + white S-curve comet
  let fibers = '';
  const rightX = W - 2;
  const startFx = spineX + 32;
  const mx = (startFx + rightX) / 2;
  const bullTargets = [yTop + 26, yTop + 88, yTop + 150, yTop + 212, yTop + 274, yTop + 334];
  bullTargets.forEach((ty, k) => {
    const sy = bBoxY + ((k + 0.5) / bullTargets.length) * bBoxH;
    fibers += `<path class="fh-fiber fh-fiber-up" d="M${startFx},${f1(sy)}C${f1(mx)},${f1(sy)} ${f1(mx)},${f1(ty)} ${rightX},${f1(ty)}"/>` +
      `<circle class="fh-node f-up" cx="${rightX - 18}" cy="${f1((sy + ty) / 2)}" r="1.5"/>` +
      `<circle class="fh-node f-up" cx="${rightX}" cy="${f1(ty)}" r="2.5"/>`;
  });
  const bearTargets = [yMid + 26, yMid + 88, yMid + 150, yMid + 212, yMid + 274, yMid + 334];
  bearTargets.forEach((ty, k) => {
    const sy = rBoxY + ((k + 0.5) / bearTargets.length) * rBoxH;
    fibers += `<path class="fh-fiber fh-fiber-down" d="M${startFx},${f1(sy)}C${f1(mx)},${f1(sy)} ${f1(mx)},${f1(ty)} ${rightX},${f1(ty)}"/>` +
      `<circle class="fh-node f-down" cx="${rightX - 20}" cy="${f1((sy + ty) / 2)}" r="1.5"/>` +
      `<circle class="fh-node f-down" cx="${rightX}" cy="${f1(ty)}" r="2.6"/>`;
  });
  const midCx = (spineX + rightX) / 2;
  fibers += `<path class="fh-fiber-mid" d="M${spineX - 26},${f1(yMid)}H${spineX + 28}C${f1(midCx)},${f1(yMid)} ${f1(midCx)},${f1(yMid - 12)} ${rightX},${f1(yMid - 12)}"/>` +
    `<ellipse class="fh-comet" cx="${spineX - 18}" cy="${f1(yMid)}" rx="8" ry="1.8"/>` +
    `<circle class="fh-node-mid" cx="${spineX}" cy="${f1(yMid)}" r="2.8"/>` +
    `<circle class="fh-node-mid" cx="${spineX + 28}" cy="${f1(yMid)}" r="3.2"/>`;

  // Terminal dots along spine + target spotlight ring (hidden until hover)
  let dots = '';
  endpoints.forEach((e, idx) => {
    dots += `<circle class="fh-dot f-${e.dir}" data-i="${idx}" cx="${f1(xEnd)}" cy="${f1(e.y)}" r="${e.s.score >= 60 ? 2.4 : 1.5}"/>`;
  });
  const targetMarker = `<g id="fh-target" visibility="hidden">` +
    `<line class="fh-target-line" x1="${f1(xEnd)}" x2="${f1(spineX + 40)}" y1="0" y2="0"/>` +
    `<circle class="fh-target-ring" cx="${f1(spineX + 40)}" cy="0" r="6"/>` +
    `<circle class="fh-target-core" cx="${f1(spineX + 40)}" cy="0" r="2.4"/></g>`;

  el.innerHTML = `<svg class="chart flow-fan" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Intraday trajectories and flow distribution for ${stocks.length} NSE stocks">` +
    topStrip + grid + paths + rail + spine + fibers + dots + targetMarker + `</svg>`;

  const svg = el.firstChild;
  const targetEl = svg.querySelector('#fh-target');
  const clearHot = (keepTip = false) => {
    svg.classList.remove('has-hot');
    for (const p of svg.querySelectorAll('.fh-traj.is-hot')) p.classList.remove('is-hot');
    targetEl.setAttribute('visibility', 'hidden');
    if (!keepTip) hideTip();
  };
  const highlightIndex = (idx) => {
    if (idx < 0 || idx >= stocks.length) { clearHot(true); return; }
    svg.classList.add('has-hot');
    for (const p of svg.querySelectorAll('.fh-traj.is-hot')) p.classList.remove('is-hot');
    const match = svg.querySelector(`.fh-traj[data-i="${idx}"]`);
    if (match) match.classList.add('is-hot');
    const ep = endpoints[idx];
    if (ep) {
      const line = targetEl.querySelector('.fh-target-line');
      line.setAttribute('y1', f1(ep.y));
      line.setAttribute('y2', f1(ep.y));
      targetEl.querySelector('.fh-target-ring').setAttribute('cy', f1(ep.y));
      targetEl.querySelector('.fh-target-core').setAttribute('cy', f1(ep.y));
      targetEl.setAttribute('visibility', 'visible');
    }
  };
  el._highlightSymbol = (symbol) => {
    if (!symbol) { clearHot(true); return; }
    highlightIndex(stocks.findIndex((st) => st.symbol === symbol));
  };

  svg.addEventListener('pointermove', (event) => {
    const traj = event.target.closest('.fh-traj, .fh-dot');
    const secEl = event.target.closest('.fh-sec');
    const clus = event.target.closest('.fh-cluster');
    if (traj) {
      const idx = Number(traj.dataset.i);
      const s = stocks[idx];
      highlightIndex(idx);
      const up = s.change_pct >= 0;
      showTip(
        html`<div class="ob-tip">
          <div class="ob-tip-head">
            <div><strong>${s.symbol}</strong><span class="sub">${s.name}</span></div>
            ${sparkline(s.spark, { width: 72, height: 22 })}
          </div>
          <div class="ob-tip-price"><b>${inr(s.ltp)}</b><span class="${up ? 't-up' : 't-down'}">${pct(s.change_pct)}</span></div>
          <dl class="ob-tip-grid">
            <div><dt>SECTOR</dt><dd>${s.sector}</dd></div>
            <div><dt>OI</dt><dd>${pct(s.oi_change_pct, 1)}</dd></div>
            <div><dt>VOL</dt><dd>${s.volume_ratio.toFixed(1)}×</dd></div>
            <div><dt>RANK</dt><dd>#${s.rank || idx + 1} · ${s.score}/100</dd></div>
          </dl>
          <div class="ob-tip-foot"><span>${s.buildup_label}</span><span class="t-up">Inspect stock →</span></div>
        </div>`,
        event.clientX, event.clientY
      );
    } else if (secEl) {
      clearHot();
      const sec = sectors.find((x) => x.name === secEl.dataset.sector);
      if (sec) showTip(html`<strong>${sec.name}</strong><span>${pct(sec.change_pct)} · ${sec.advancing}/${sec.count} up</span><span class="tip-hint">Click to filter stocks</span>`, event.clientX, event.clientY);
    } else if (clus) {
      clearHot();
      const b = clus.dataset.bias;
      showTip(html`<strong>${b === 'bullish' ? 'Bullish cluster' : 'Bearish cluster'}</strong><span class="tip-hint">Click to filter ${b} stocks</span>`, event.clientX, event.clientY);
    } else {
      clearHot();
    }
  });
  svg.addEventListener('pointerleave', clearHot);
  svg.addEventListener('click', (event) => {
    const traj = event.target.closest('.fh-traj, .fh-dot');
    if (traj && onOpenStock) {
      onOpenStock(stocks[Number(traj.dataset.i)].symbol);
      return;
    }
    const secEl = event.target.closest('.fh-sec');
    if (secEl) {
      const name = secEl.dataset.sector;
      const same = selected && selected.type === 'sector' && selected.key === name;
      onSelect(same ? null : { type: 'sector', key: name, label: name });
      return;
    }
    const clus = event.target.closest('.fh-cluster');
    if (clus) {
      const b = clus.dataset.bias;
      const same = selected && selected.type === 'bias' && selected.key === b;
      onSelect(same ? null : { type: 'bias', key: b, label: b === 'bullish' ? 'Trending up' : 'Trending down' });
    }
  });
}

/**
 * Compact dark-inset intraday level chart for the 6 featured BULL / BEAR cards.
 * Draws the sparkline, shaded order-block zone, and dashed R2/R1/S1/S2 pivot guides.
 */
export function miniLevelChart(row) {
  const W = 210;
  const H = 84;
  const pad = { top: 8, right: 34, bottom: 8, left: 4 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const spark = row.spark && row.spark.length >= 2 ? row.spark : [0, row.change_pct || 0];
  const prices = spark.map((p) => row.prev_close * (1 + p / 100));
  const lv = row.levels || {};
  const zone = lv.zone;

  let lo = Math.min(...prices);
  let hi = Math.max(...prices);
  if (zone) { lo = Math.min(lo, zone.low); hi = Math.max(hi, zone.high); }
  const span = Math.max(hi - lo, row.ltp * 0.004);
  lo -= span * 0.14;
  hi += span * 0.14;

  const x = (i) => pad.left + (i / (prices.length - 1)) * plotW;
  const y = (p) => pad.top + (1 - (p - lo) / (hi - lo)) * plotH;
  const bull = row.bias === 'bullish';
  const dir = bull ? 'up' : 'down';

  let out = '';
  // Order-block zone shading
  if (zone && zone.state !== 'broken') {
    const zy0 = y(zone.high);
    const zy1 = y(zone.low);
    out += `<rect class="mc-zone mc-zone-${dir}" x="${pad.left}" y="${f1(zy0)}" width="${plotW}" height="${f1(Math.max(2, zy1 - zy0))}" rx="2"/>`;
  }

  // Pivot lines inside visible range (amber/gold guides matching OrderBlock Hero chart)
  const levelDefs = bull ? [['r2', 'R2'], ['r1', 'R1'], ['s1', 'S1']] : [['r1', 'R1'], ['s1', 'S1'], ['s2', 'S2']];
  for (const [k, lbl] of levelDefs) {
    const val = lv[k];
    if (val && val >= lo && val <= hi) {
      const yy = f1(y(val));
      const isTrigger = k === 's1' || k === 'r1';
      out += `<line class="${isTrigger ? 'mc-lvl-amber' : 'mc-lvl'}" x1="${pad.left}" x2="${pad.left + plotW}" y1="${yy}" y2="${yy}"/>` +
        `<text class="${isTrigger ? 'mc-lbl-amber' : 'mc-lbl'}" x="${pad.left + plotW + 4}" y="${Number(yy) + 3}">${lbl}</text>`;
    }
  }
  if (zone && zone.state !== 'broken') {
    const zMid = f1(y((zone.low + zone.high) / 2));
    out += `<text class="mc-lbl" x="${pad.left + plotW + 4}" y="${Number(zMid) + 2}">Z</text>`;
  }

  // Area + price path + glowing white target ring
  const line = prices.map((p, i) => `${i ? 'L' : 'M'}${f1(x(i))},${f1(y(p))}`).join('');
  const area = `${line}L${f1(x(prices.length - 1))},${f1(pad.top + plotH)}L${f1(x(0))},${f1(pad.top + plotH)}Z`;
  const lastX = x(prices.length - 1);
  const lastY = y(prices[prices.length - 1]);
  out += `<path class="mc-area mc-area-${dir}" d="${area}"/>` +
    `<path class="mc-line s-${dir}" d="${line}"/>` +
    `<line class="mc-live-guide" x1="${f1(lastX)}" x2="${W - 4}" y1="${f1(lastY)}" y2="${f1(lastY)}"/>` +
    `<circle class="mc-live-ring" cx="${f1(lastX)}" cy="${f1(lastY)}" r="4.8"/>` +
    `<circle class="mc-live-core" cx="${f1(lastX)}" cy="${f1(lastY)}" r="2"/>`;

  return raw(`<svg class="mini-lvl-chart" viewBox="0 0 ${W} ${H}" aria-hidden="true">${out}</svg>`);
}

// ---------------------------------------------------------------- candles

/**
 * Candlestick chart with the order-block zone, pivot levels and previous close.
 * mode: "intraday" (5-minute bars on a full-session axis) or "daily".
 */
export function mountCandles(el, detail, mode) {
  const candles = detail.candles[mode];
  const W = Math.max(320, el.clientWidth);
  const H = 330;
  const m = { top: 12, right: 78, bottom: 22, left: 6 };
  const volH = 44;
  const plotW = W - m.left - m.right;
  const priceBottom = H - m.bottom - volH - 8;
  const openMin = detail.meta?.open_minute ?? 570;
  const barMin = detail.meta?.bar_minutes || 5;
  const slots = mode === 'intraday' ? Math.ceil((detail.meta?.session_minutes || 360) / barMin) : candles.length;
  const cw = plotW / slots;
  const bodyW = clamp(cw * 0.62, 1.500, 12);
  const x = (i) => m.left + (i + 0.5) * cw;

  const zone = mode === 'intraday' ? detail.levels.zone : null;
  let lo = Math.min(...candles.map((c) => c.low));
  let hi = Math.max(...candles.map((c) => c.high));
  if (zone) { lo = Math.min(lo, zone.low); hi = Math.max(hi, zone.high); }
  const span = Math.max(hi - lo, hi * 0.002);
  lo -= span * 0.07; hi += span * 0.07;
  const y = (p) => m.top + (1 - (p - lo) / (hi - lo)) * (priceBottom - m.top);
  const maxVol = Math.max(1, ...candles.map((c) => c.volume));

  const step = niceStep(hi - lo, 4);
  let grid = '';
  for (let p = Math.ceil(lo / step) * step; p <= hi; p += step) {
    grid += `<line class="grid-line" x1="${m.left}" x2="${m.left + plotW}" y1="${f1(y(p))}" y2="${f1(y(p))}"/>` +
      `<text class="axis-label" x="${m.left + 4}" y="${f1(y(p) - 4)}">${num(p, step < 1 ? 2 : 0)}</text>`;
  }
  if (mode === 'intraday') {
    for (let hour = 10; hour <= 15; hour++) {
      const slot = (hour * 60 - openMin) / barMin;
      grid += `<text class="axis-label" x="${f1(m.left + slot * cw)}" y="${H - 6}" text-anchor="middle">${hour}:00</text>`;
    }
  } else {
    const every = Math.ceil(candles.length / 6);
    candles.forEach((c, i) => {
      if (i % every === Math.floor(every / 2)) {
        const d = new Date(c.time + 'T00:00:00');
        grid += `<text class="axis-label" x="${f1(x(i))}" y="${H - 6}" text-anchor="middle">${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</text>`;
      }
    });
  }

  let zoneOut = '';
  if (zone) {
    const from = Math.max(0, candles.findIndex((c) => c.time === zone.formed_at));
    const zx = m.left + from * cw;
    zoneOut = `<rect class="zone zone-${zone.side} zone-${zone.state}" x="${f1(zx)}" y="${f1(y(zone.high))}" width="${f1(m.left + plotW - zx)}" height="${f1(Math.max(2, y(zone.low) - y(zone.high)))}"/>`;
  }

  let body = '';
  candles.forEach((c, i) => {
    const up = c.close >= c.open;
    const cls = up ? 'up' : 'down';
    const top = y(Math.max(c.open, c.close));
    const bottom = y(Math.min(c.open, c.close));
    body += `<line class="wick s-${cls}" x1="${f1(x(i))}" x2="${f1(x(i))}" y1="${f1(y(c.high))}" y2="${f1(y(c.low))}"/>` +
      `<rect class="candle f-${cls}" x="${f1(x(i) - bodyW / 2)}" y="${f1(top)}" width="${f1(bodyW)}" height="${f1(Math.max(1, bottom - top))}"/>` +
      `<rect class="vol f-${cls}" x="${f1(x(i) - bodyW / 2)}" y="${f1(H - m.bottom - (c.volume / maxVol) * volH)}" width="${f1(bodyW)}" height="${f1((c.volume / maxVol) * volH)}"/>`;
  });

  // Right-hand tags: levels that fall inside the price range, the previous close and the last price
  const tags = [];
  const lv = detail.levels;
  if (mode === 'intraday') {
    for (const [key, name] of [['r2', 'R2'], ['r1', 'R1'], ['pivot', 'Pivot'], ['s1', 'S1'], ['s2', 'S2']]) {
      if (lv[key] > lo && lv[key] < hi) tags.push({ name, price: lv[key], cls: 'tag-level', line: 'level-line' });
    }
    if (detail.prev_close > lo && detail.prev_close < hi) tags.push({ name: 'Prev', price: detail.prev_close, cls: 'tag-prev', line: 'prev-line' });
  }
  tags.push({ name: 'Last', price: detail.ltp, cls: 'tag-last', line: 'last-line' });
  let lineOut = '';
  for (const tag of tags) {
    tag.y = y(tag.price);
    lineOut += `<line class="${tag.line}" x1="${m.left}" x2="${m.left + plotW}" y1="${f1(tag.y)}" y2="${f1(tag.y)}"/>`;
  }
  spreadLabels(tags, 15, m.top + 6, priceBottom);
  const tagOut = tags.map((tag) =>
    `<text class="tag ${tag.cls}" x="${m.left + plotW + 6}" y="${f1(tag.y + 4)}">${tag.name} <tspan class="tag-price">${num(tag.price)}</tspan></text>`
  ).join('');

  el.innerHTML =
    `<svg class="chart candles" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(detail.symbol)} ${mode === 'intraday' ? 'five-minute' : 'daily'} candles">` +
    grid + zoneOut + lineOut + body + tagOut +
    `<line class="crosshair" x1="0" x2="0" y1="${m.top}" y2="${H - m.bottom}" visibility="hidden"/>` +
    `<rect class="hit" x="${m.left}" y="${m.top}" width="${plotW}" height="${H - m.top - m.bottom}"/></svg>`;

  const svg = el.firstChild;
  const cross = svg.querySelector('.crosshair');
  const hit = svg.querySelector('.hit');
  hit.addEventListener('pointermove', (event) => {
    const rect = svg.getBoundingClientRect();
    const px = (event.clientX - rect.left) * (W / rect.width);
    const i = clamp(Math.floor((px - m.left) / cw), 0, candles.length - 1);
    const c = candles[i];
    cross.setAttribute('x1', f1(x(i)));
    cross.setAttribute('x2', f1(x(i)));
    cross.setAttribute('visibility', 'visible');
    const when = mode === 'intraday' ? c.time : new Date(c.time + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
    showTip(
      html`<strong>${when}</strong>
        <span class="tip-row">Open<b>${num(c.open)}</b></span><span class="tip-row">High<b>${num(c.high)}</b></span>
        <span class="tip-row">Low<b>${num(c.low)}</b></span><span class="tip-row">Close<b>${num(c.close)}</b></span>
        <span class="tip-row">Volume<b>${Number(c.volume).toLocaleString('en-IN')}</b></span>`,
      event.clientX, event.clientY
    );
  });
  hit.addEventListener('pointerleave', () => {
    cross.setAttribute('visibility', 'hidden');
    hideTip();
  });
}

// ---------------------------------------------------------------- equity curve

/** Cumulative P&L after each closed trade. points: [{label, value, note}] */
export function mountEquity(el, points) {
  const W = Math.max(280, el.clientWidth);
  const H = 190;
  const m = { top: 14, right: 14, bottom: 22, left: 58 };
  const plotW = W - m.left - m.right;
  const plotH = H - m.top - m.bottom;
  const values = [0, ...points.map((p) => p.value)];
  let lo = Math.min(...values), hi = Math.max(...values);
  if (hi - lo < 1) { hi += 1; lo -= 1; }
  const pad = (hi - lo) * 0.1;
  lo -= pad; hi += pad;
  const x = (i) => m.left + (values.length === 1 ? 0 : (i / (values.length - 1)) * plotW);
  const y = (v) => m.top + (1 - (v - lo) / (hi - lo)) * plotH;
  const step = niceStep(hi - lo, 3);
  let grid = '';
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    const value = Math.abs(v) < 1e-9 ? 0 : v;
    grid += `<line class="${value === 0 ? 'axis-zero' : 'grid-line'}" x1="${m.left}" x2="${m.left + plotW}" y1="${f1(y(value))}" y2="${f1(y(value))}"/>` +
      `<text class="axis-label" x="${m.left - 8}" y="${f1(y(value) + 4)}" text-anchor="end">${value < 0 ? '−' : ''}₹${Math.abs(value) >= 1e5 ? (Math.abs(value) / 1e5).toFixed(1) + 'L' : num(Math.abs(value), 0)}</text>`;
  }
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${f1(x(i))},${f1(y(v))}`).join('');
  const area = `${line}L${f1(x(values.length - 1))},${f1(y(0))}L${f1(x(0))},${f1(y(0))}Z`;
  const last = values[values.length - 1];
  el.innerHTML =
    `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative profit and loss after each trade">` +
    grid + `<path class="eq-area" d="${area}"/><path class="eq-line" d="${line}"/>` +
    `<circle class="eq-dot" cx="${f1(x(values.length - 1))}" cy="${f1(y(last))}" r="4"/>` +
    `<text class="axis-label" x="${m.left}" y="${H - 6}">Start</text>` +
    `<text class="axis-label" x="${m.left + plotW}" y="${H - 6}" text-anchor="end">${points.length} ${points.length === 1 ? 'trade' : 'trades'}</text>` +
    `<line class="crosshair" x1="0" x2="0" y1="${m.top}" y2="${m.top + plotH}" visibility="hidden"/>` +
    `<rect class="hit" x="${m.left}" y="${m.top}" width="${plotW}" height="${plotH}"/></svg>`;
  const svg = el.firstChild;
  const cross = svg.querySelector('.crosshair');
  const hit = svg.querySelector('.hit');
  hit.addEventListener('pointermove', (event) => {
    const rect = svg.getBoundingClientRect();
    const px = (event.clientX - rect.left) * (W / rect.width);
    const i = clamp(Math.round(((px - m.left) / plotW) * (values.length - 1)), 0, values.length - 1);
    cross.setAttribute('x1', f1(x(i)));
    cross.setAttribute('x2', f1(x(i)));
    cross.setAttribute('visibility', 'visible');
    const point = i === 0 ? null : points[i - 1];
    showTip(
      point
        ? html`<strong>${point.label}</strong><span>${point.note}</span><span class="tip-row">Running total<b>${values[i] < 0 ? '−' : ''}${inr(Math.abs(values[i]), 0)}</b></span>`
        : html`<strong>Start</strong><span>Before the first trade</span>`,
      event.clientX, event.clientY
    );
  });
  hit.addEventListener('pointerleave', () => {
    cross.setAttribute('visibility', 'hidden');
    hideTip();
  });
}
