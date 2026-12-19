'use strict';
/* ═══════════════════════════════════════════════════════════════
   Tagesform: Ringe und Diagramme als inline-SVG

   Jede Funktion bekommt fertige Zahlen und liefert einen SVG-Text. Keine
   Farben im Code: alles läuft über Klassen, die style.css mit Tokens
   einfärbt. Die Farbe einer Reihe kommt als Klasse an das SVG und steht
   dort als --cc bereit.

   Diagramme sind im viewBox 340 breit und skalieren auf die Spaltenbreite.
   Solche mit Datenreihe tragen data-n, data-x0 und data-x1, daraus rechnet
   app.js den angetippten Punkt aus (onChartPointer).
   ═══════════════════════════════════════════════════════════════ */

const Charts = (() => {

const W = 340;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fin = (v) => typeof v === 'number' && isFinite(v);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;

/* ── Ringe ──────────────────────────────────────────────────── */
/** Punkt auf dem Kreis beim Anteil p (0 bis 100), 0 oben, im Uhrzeigersinn. */
function at(c, r, p) { const a = (p / 100) * 2 * Math.PI - Math.PI / 2; return `${r2(c + r * Math.cos(a))} ${r2(c + r * Math.sin(a))}`; }
function arc(c, r, a, b, cls, w) {
  if (b <= a) return '';
  if (b - a >= 99.99) return `<circle class="${cls}" cx="${c}" cy="${c}" r="${r}" stroke-width="${w}"/>`;
  return `<path class="${cls}" d="M${at(c, r, a)}A${r} ${r} 0 ${b - a > 50 ? 1 : 0} 1 ${at(c, r, b)}" stroke-width="${w}"/>`;
}

let gid = 0;
/** Ring mit geraden Enden. o: { size, r, w, v (0 bis 100), cuts: Lücken bei
    diesen Werten, gap: Breite der Lücke, cls, goal: [von, bis], goalR, goalCls }
    Die Füllung steht fertig da. Die Maske darüber läuft nur beim Einblenden
    einmal herum (Klasse .anim), sonst ist sie ganz offen. */
function ring(o) {
  const c = o.size / 2, e = [0, ...(o.cuts || []), 100], g = o.gap || 0, id = 'rm' + (++gid);
  let track = '', fill = '';
  for (let i = 0; i < e.length - 1; i++) {
    const a = e[i] + g / 2, b = e[i + 1] - g / 2;
    track += arc(c, o.r, a, b, 'ring-track', o.w);
    if (o.v > a) fill += arc(c, o.r, a, Math.min(o.v, b), 'ring-fill', o.w);
  }
  return `<svg class="ring-svg ${o.cls || ''}" viewBox="0 0 ${o.size} ${o.size}" aria-hidden="true">`
    + `<mask id="${id}" maskUnits="userSpaceOnUse" x="0" y="0" width="${o.size}" height="${o.size}"><circle class="ring-mask" cx="${c}" cy="${c}" r="${o.r}" stroke-width="${o.w + 2}" pathLength="100" transform="rotate(-90 ${c} ${c})"/></mask>`
    + `${track}${fill ? `<g mask="url(#${id})">${fill}</g>` : ''}`
    + `${o.goal ? arc(c, o.goalR, Math.max(0, o.goal[0]), Math.min(100, o.goal[1]), `ring-goal ${o.goalCls || ''}`, 3) : ''}</svg>`;
}

/* ── Achsen ─────────────────────────────────────────────────── */
function scale(d0, d1, p0, p1) { const k = (p1 - p0) / ((d1 - d0) || 1); return (v) => p0 + (v - d0) * k; }

/** „Schöne" Achsenwerte: 1, 2 oder 5 mal einer Zehnerpotenz, höchstens
    n + 1 Stück, aber nie nur einer. */
function ticks(lo, hi, n) {
  if (!fin(lo) || !fin(hi)) return [];
  n = n || 4;
  if (hi === lo) { hi = lo + 1; lo = lo - 1; }
  const p = Math.pow(10, Math.floor(Math.log10((hi - lo) / n))), cands = [];
  for (const q of [p / 10, p, p * 10, p * 100]) for (const m of [1, 2, 5]) cands.push(q * m);
  const count = (s) => Math.floor(hi / s + 1e-9) - Math.ceil(lo / s - 1e-9) + 1;
  let i = cands.findIndex((s) => count(s) <= n + 1);
  if (i < 0) i = cands.length - 1;
  if (count(cands[i]) < 2 && i > 0) i--;
  const step = cands[i], out = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(10));
  return out;
}

/** Wertebereich mehrerer Reihen, mit etwas Luft oben und unten. */
function extent(arrs, zero) {
  let lo = Infinity, hi = -Infinity;
  for (const a of arrs) for (const v of a || []) if (fin(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (lo === Infinity) return null;
  if (zero) lo = Math.min(0, lo);
  const pad = (hi - lo) * 0.08 || Math.abs(hi) * 0.05 || 1;
  return [zero && lo === 0 ? 0 : lo - pad, hi + pad];
}

/** Linienzug; null unterbricht die Linie (Lücke statt erfundener Verbindung). */
function path(xs, ys) {
  let d = '', open = false;
  for (let i = 0; i < ys.length; i++) {
    if (!fin(ys[i])) { open = false; continue; }
    d += (open ? 'L' : 'M') + r1(xs[i]) + ' ' + r1(ys[i]);
    open = true;
  }
  return d;
}

const yAxis = (yt, y, x0, x1, fmt) => yt.map((v) => `<line class="grid" x1="${x0}" x2="${x1}" y1="${r1(y(v))}" y2="${r1(y(v))}"/>`
  + (y(v) >= 4 ? `<text class="ax" x="${x0 - 6}" y="${r1(y(v)) + 3}" text-anchor="end">${esc(fmt(v))}</text>` : '')).join('');

/** Beschriftungen unter der Achse. Von hinten gezählt, die letzte steht immer
    da; was sich überlappen würde, fällt weg. */
function xAxis(labels, x, step, y) {
  if (!labels || !labels.length) return '';
  const w = Math.max(...labels.map((l) => String(l || '').length)) * 5.6 + 14, every = Math.max(1, Math.ceil(w / step)), n = labels.length;
  return labels.map((l, i) => ((n - 1 - i) % every || !l ? '' : `<text class="ax" x="${r1(Math.min(x(i), W - (String(l).length * 5.6) / 2))}" y="${y}" text-anchor="middle">${esc(l)}</text>`)).join('');
}
const open = (o, h, n, x0, x1) => `<svg class="chart-svg ${o.cls || ''}" viewBox="0 0 ${W} ${h}" data-n="${n}" data-x0="${x0}" data-x1="${x1}" role="img" aria-label="${esc(o.alt || '')}">`;
const cursor = (top, bot) => `<line class="cursor hidden" x1="0" x2="0" y1="${top}" y2="${bot}"/></svg>`;
const EMPTY = '<div class="chart-empty">Keine Werte im Zeitraum</div>';

/* ── Linie ──────────────────────────────────────────────────── */
/** o: { vals, labels, lo, hi: Normalband je Punkt, ticks: feste Achsenwerte,
    xt: [[Index, Text]] statt labels, dots: Punkte zeigen, fmt, h, cls, alt } */
function line(o) {
  const n = o.vals.length, h = o.h || 150, x0 = 32, x1 = W - 6, top = 8, bot = h - 20;
  const ex = extent([o.vals, o.lo, o.hi, o.ticks]);
  if (!ex || o.vals.filter(fin).length < 2) return EMPTY;
  const step = (x1 - x0) / n, x = (i) => x0 + step * (i + 0.5), y = scale(ex[0], ex[1], bot, top);
  const xs = o.vals.map((_, i) => x(i)), yv = (a) => a.map((v) => (fin(v) ? y(v) : null)), ys = yv(o.vals);
  let s = open(o, h, n, x0, x1);
  if (o.lo && o.hi) {                                    // Normalbereich als Band hinter der Linie
    const lo = yv(o.lo), hi = yv(o.hi);
    let d = '', seg = [];
    const flush = () => { if (seg.length > 1) d += 'M' + seg.map((i) => `${r1(xs[i])} ${r1(hi[i])}`).join('L') + 'L' + seg.slice().reverse().map((i) => `${r1(xs[i])} ${r1(lo[i])}`).join('L') + 'Z'; seg = []; };
    for (let i = 0; i < n; i++) { if (lo[i] != null && hi[i] != null) seg.push(i); else flush(); }
    flush();
    s += `<path class="band" d="${d}"/>`;
  }
  s += yAxis(o.ticks || ticks(ex[0], ex[1], 3), y, x0, x1, o.fmt || String) + `<path class="ln-main" d="${path(xs, ys)}"/>`;
  if (o.dots) ys.forEach((v, i) => { if (v != null) s += `<circle class="dot" cx="${r1(xs[i])}" cy="${r1(v)}" r="${n > 10 ? 2 : 3}"/>`; });
  s += o.xt ? o.xt.map(([i, l]) => `<text class="ax" x="${r1(x(i))}" y="${h - 4}" text-anchor="middle">${esc(l)}</text>`).join('') : xAxis(o.labels, x, step, h - 4);
  return s + cursor(top, bot);
}

/* ── Balken ─────────────────────────────────────────────────── */
/** o: { vals, labels, cls, st: Klasse je Balken, need: Sollwert je Balken,
    max, ticks, fmt, h, alt }. Höchstens 24 breit, Ecken gerade wie die
    Enden der Ringe. */
function bars(o) {
  const n = o.vals.length, h = o.h || 130, x0 = 32, x1 = W - 6, top = 8, bot = h - 20;
  const ex = extent([o.vals, o.need, o.ticks], true);
  if (!ex || !o.vals.some(fin)) return EMPTY;
  const y = scale(0, o.max || ex[1], bot, top), step = (x1 - x0) / n, bw = Math.min(24, step * 0.68), x = (i) => x0 + step * (i + 0.5);
  let s = open(o, h, n, x0, x1) + yAxis(o.ticks || ticks(0, ex[1], 3), y, x0, x1, o.fmt || String);
  o.vals.forEach((v, i) => {
    if (fin(v)) { const hh = Math.max(1, bot - y(v)); s += `<rect class="bar ${(o.st && o.st[i]) || ''}" x="${r1(x(i) - bw / 2)}" y="${r1(bot - hh)}" width="${r1(bw)}" height="${r1(hh)}"/>`; }
    if (o.need && fin(o.need[i])) s += `<line class="need" x1="${r1(x(i) - step * 0.46)}" x2="${r1(x(i) + step * 0.46)}" y1="${r1(y(o.need[i]))}" y2="${r1(y(o.need[i]))}"/>`;
  });
  return s + xAxis(o.labels, x, step, h - 4) + cursor(top, bot);
}

/* ── Punktwolke ─────────────────────────────────────────────── */
/** o: { pts: [[x, y]], x: [von, bis, Achsenwerte], y: ebenso, xl: Text unter der Achse,
    cls, alt } */
function scatter(o) {
  const h = o.h || 210, x0 = 32, x1 = W - 6, top = 8, bot = h - 34;
  const x = scale(o.x[0], o.x[1], x0 + 4, x1 - 4), y = scale(o.y[0], o.y[1], bot, top);
  return `<svg class="chart-svg ${o.cls || ''}" viewBox="0 0 ${W} ${h}" role="img" aria-label="${esc(o.alt || '')}">`
    + yAxis(o.y[2], y, x0, x1, String)
    + o.x[2].map((v) => `<text class="ax" x="${r1(x(v))}" y="${bot + 14}" text-anchor="middle">${esc(v)}</text>`).join('')
    + o.pts.map(([a, b]) => `<circle class="pt" cx="${r1(x(a))}" cy="${r1(y(b))}" r="3.5"/>`).join('')
    + `<text class="ax" x="${(x0 + x1) / 2}" y="${h - 4}" text-anchor="middle">${esc(o.xl || '')}</text></svg>`;
}

return { ring, line, bars, scatter, ticks, esc };
})();

if (typeof module === 'object' && module.exports) module.exports = Charts;
