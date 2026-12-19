'use strict';
/* ═══════════════════════════════════════════════════════════════
   Tagesform: Rechnen ohne Oberfläche

   Alles hier ist reine Funktion: kein DOM, kein Speicher, kein Netz.
   tests/core-test.js lädt die Datei direkt in Node.

   Die Formeln sind eigene, offene Näherungen. Sie bilden keine Werte eines
   anderen Anbieters nach. Jede Konstante steht in K, ihre Begründung in
   DECISIONS.md.

   Inhalt
   1. Konstanten
   2. Zahlen und Statistik
   3. Zeit (Tage in Europe/Berlin)
   4. Quellen → eigenes Format (Garmin, Wahoo, FIT)
   5. Belastung
   6. Doppelte Aktivitäten, Datensatz ergänzen
   7. Schlaf, Erholung, Tagesziel: ein Durchgang über alle Tage
   8. Zusammenhang
   9. Wahoo: Drossel, PKCE, Code von Hand
   10. Formatierung
   ═══════════════════════════════════════════════════════════════ */

const Core = (() => {

/* ── 1. Konstanten ──────────────────────────────────────────── */
const K = {
  // Basis
  WIN: 30, MIN_N: 7,
  // Erholung
  SD_HRV: 0.05, SD_RHR: 1.5,
  W_HRV: 0.55, W_RHR: 0.20, W_SLEEP: 0.25,
  PT_SLOPE: 1.5, PT_OFF: 0.4,
  RR_FROM: 1.5, RR_PER: 5, RR_MAX: 15,
  HIGH: 67, MID: 34,
  // Belastung
  TRIMP: { m: [0.64, 1.92], w: [0.86, 1.67] },
  S_MAX: 21, S_A: 5, S_T: 500,
  DAILY_FROM: 0.30,
  // Schlaf
  NEED: 480, PLUS: 2, PLUS_FROM: 10,
  DEBT_KEEP: 0.75, DEBT_MAX: 300, PAY: 0.25, PAY_MAX: 60,
  REG_DAYS: 7, REG_MIN: 5, REG_GOOD: 15, REG_BAD: 120,
  // Tagesziel
  GOAL_BASE: 3, GOAL_DIV: 10, GOAL_W: 2,
  // Doppelte
  OVERLAP: 0.5,
  // Pulsverteilung
  HIST: 5, DAILY_LOW: 80,
};

/* ── 2. Zahlen und Statistik ────────────────────────────────── */
const fin = (v) => typeof v === 'number' && isFinite(v);
/** Zahl aus einem fremden Feld: auch Text („24909.71", so liefert Wahoo
    Dezimalwerte), sonst undefined. */
const num = (v) => { if (v == null || v === '' || typeof v === 'boolean') return undefined; const n = Number(v); return isFinite(n) ? n : undefined; };
const pos = (v) => { const n = num(v); return n > 0 ? n : undefined; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sum = (a) => a.reduce((s, v) => s + v, 0);
const mean = (a) => (a.length ? sum(a) / a.length : null);
function sd(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(sum(a.map((v) => (v - m) ** 2)) / (a.length - 1));
}
/** Felder ohne Wert weglassen, damit der Datensatz klein bleibt. */
function clean(o) {
  const r = {};
  for (const k of Object.keys(o)) if (o[k] !== undefined && o[k] !== null && !(typeof o[k] === 'number' && !isFinite(o[k]))) r[k] = o[k];
  return r;
}
const rnd = (v, d) => { if (!fin(v)) return undefined; const f = 10 ** (d || 0); return Math.round(v * f) / f; };

/* ── 3. Zeit ────────────────────────────────────────────────── */
/* Kalendertage sind Text 'JJJJ-MM-TT' und gelten in Europe/Berlin, egal wo
   das Handy gerade ist. Zeitpunkte sind Sekunden seit 1970 in UTC. */
const TZ = 'Europe/Berlin';
const pad = (n) => String(n).padStart(2, '0');
const berlinFmt = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

/** Zeitpunkt → {date, min}: Kalendertag und Minuten seit 0 Uhr in Berlin. */
function berlin(sec) {
  const p = {};
  for (const x of berlinFmt.formatToParts(new Date(sec * 1000))) p[x.type] = x.value;
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
}
const dayMs = (s) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
const addDays = (s, n) => new Date(dayMs(s) + n * 86400000).toISOString().slice(0, 10);
/** Tage von a bis b, positiv wenn b später liegt. */
const dayDiff = (a, b) => Math.round((dayMs(b) - dayMs(a)) / 86400000);
const today = (now) => berlin((now == null ? Date.now() : +now) / 1000).date;
/** Wochentag mit Montag = 0. */
const weekday = (s) => (new Date(dayMs(s)).getUTCDay() + 6) % 7;

/** Zeitraum in Stücke zu höchstens maxDays Tagen, neueste zuerst. */
function chunks(from, to, maxDays) {
  const out = [];
  let end = to;
  while (end >= from) {
    let start = addDays(end, -(maxDays - 1));
    if (start < from) start = from;
    out.push([start, end]);
    end = addDays(start, -1);
  }
  return out;
}

/** UTC-Zeitpunkt in Sekunden. Garmins GMT-Felder tragen keine Zone, Wahoos
    Felder enden auf Z. Zahlen sind Millisekunden. */
function utc(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return isFinite(v) ? Math.round(v / 1000) : null;
  if (/^\d{12,}$/.test(String(v))) return Math.round(+v / 1000);
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / 1000 : null;
}
/** Ortszeit in Berlin („2026-01-31 18:05:00") → UTC-Sekunden. */
function fromLocal(v) {
  const want = utc(v);
  if (want == null) return null;
  let t = want;
  for (let i = 0; i < 2; i++) { const b = berlin(t); t += want - (dayMs(b.date) / 1000 + b.min * 60 + (((t % 60) + 60) % 60)); }
  return t;
}
/** Garmins „Local"-Felder: Text ohne Zone oder Millisekunden, in denen die
    Ortszeit als UTC steckt. Die Ziffern sind immer die Ortszeit. */
function localParts(v) {
  const s = utc(v);
  if (s == null) return null;
  const d = new Date(s * 1000);
  return { date: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/* ── 4. Quellen → eigenes Format ────────────────────────────── */

/* Welche Tagesfelder zu welcher Garmin-Quelle gehören. Beim erneuten Abruf
   eines Tages ersetzt die Quelle genau ihre Felder. */
const FIELDS = { daily: ['rh', 'mx'], sleep: ['rr', 'sl', 'bw', 'np', 'nb'], hrv: ['hv'] };

function mapDaily(s) {
  if (!s || !s.calendarDate) return null;
  const hr = s.heartRate || {};
  return { date: String(s.calendarDate).slice(0, 10), v: clean({ rh: pos(hr.restingValue), mx: pos(hr.maxValue) }) };
}

/** Garmin nennt den Schlafbedarf in Minuten. Ein Wert über 1000 wäre in
    Sekunden und wird umgerechnet. */
const needMin = (v) => { const n = pos(v); return n == null ? undefined : Math.round(n > 1000 ? n / 60 : n); };

function mapSleep(s) {
  if (!s || !s.calendarDate) return null;
  const date = String(s.calendarDate).slice(0, 10);
  const total = pos(s.sleepTimeSeconds);
  const min = (v) => Math.round((num(v) || 0) / 60);
  let sl, bw;
  if (total) {
    const deep = min(s.deepSleepSeconds), rem = min(s.remSleepSeconds);
    // Leicht als Rest, damit die Summe der drei Phasen genau Garmins Schlafdauer ergibt
    sl = [deep, Math.max(0, Math.round(total / 60) - deep - rem), rem, min(s.awakeSleepSeconds)];
    const a = localParts(s.sleepStartTimestampLocal), b = localParts(s.sleepEndTimestampLocal);
    if (a && b) bw = [a.min + 1440 * dayDiff(date, a.date), b.min + 1440 * dayDiff(date, b.date)];
  }
  return { date, v: clean({
    rr: total ? pos(s.averageRespirationValue) : undefined, sl, bw,
    np: pos(s.napTimeSeconds) ? min(s.napTimeSeconds) : undefined,
    nb: needMin((s.sleepNeed || {}).baseline),
  }) };
}

function mapHrv(s) {
  if (!s || !s.calendarDate) return null;
  return { date: String(s.calendarDate).slice(0, 10), v: clean({ hv: pos(s.lastNightAvg) }) };
}

/** Pulszonen und HFmax aus dem Garmin-Profil. */
function mapZones(list) {
  const l = Array.isArray(list) ? list : [];
  const p = l.find((x) => x && x.sport === 'DEFAULT') || l[0];
  if (!p) return null;
  const z = [p.zone1Floor, p.zone2Floor, p.zone3Floor, p.zone4Floor, p.zone5Floor].map(num);
  return { hfMax: pos(p.maxHeartRateUsed) || null, rhr: pos(p.restingHeartRateUsed) || null, zones: z.every(fin) ? z : null };
}

/* Sportarten: eine kurze gemeinsame Liste für alle Quellen. */
const SPORTS = { ride: 'Rad', indoor: 'Rolle', run: 'Laufen', swim: 'Schwimmen', gym: 'Kraft', ball: 'Ballsport', ski: 'Ski', walk: 'Gehen', water: 'Wasser', other: 'Sport' };
function garminSport(key) {
  const k = String(key || '').toLowerCase();
  if (/indoor_cycl|virtual_ride|indoor_bik|spin/.test(k)) return 'indoor';
  if (/cycl|bik|bmx|gravel/.test(k)) return 'ride';
  if (/run|treadmill/.test(k)) return 'run';
  if (/swim/.test(k)) return 'swim';
  if (/strength|cardio|hiit|gym|fitness|yoga|pilates|elliptical|stair|training/.test(k)) return 'gym';
  if (/soccer|football|ball|tennis|badminton|squash|padel|hockey|rugby/.test(k)) return 'ball';
  if (/ski|snowboard/.test(k)) return 'ski';
  if (/walk|hik|mountaineer/.test(k)) return 'walk';
  if (/row|paddl|kayak|canoe|surf|sail/.test(k)) return 'water';
  return 'other';
}
/* Wahoos workout_type_id laut Tabelle der Cloud-API-Doku */
const WAHOO_SPORT = (() => {
  const m = {};
  const put = (s, ids) => ids.forEach((i) => { m[i] = s; });
  put('ride', [0, 11, 13, 14, 15, 16, 64, 70]); put('indoor', [12, 21, 49, 61, 68]); put('run', [1, 3, 4, 5, 19, 67, 71]);
  put('swim', [25, 26]); put('gym', [2, 18, 20, 23, 42, 43, 44, 66]); put('ski', [27, 28, 29, 30]);
  put('walk', [6, 7, 8, 9, 10, 56]); put('water', [22, 35, 36, 37, 38, 39, 40, 41]);
  return m;
})();
/* FIT: sport und sub_sport aus dem öffentlichen FIT-Profil */
function fitSport(sport, sub) {
  if (sport === 2 || sport === 21) return [5, 6, 58].includes(sub) ? 'indoor' : 'ride';
  if (sport === 1) return 'run';
  if (sport === 5) return 'swim';
  if (sport === 4 || sport === 10 || sub === 20) return 'gym';
  if ([6, 7, 8, 9].includes(sport)) return 'ball';
  if ([12, 13, 14].includes(sport)) return 'ski';
  if ([11, 16, 17, 35].includes(sport)) return 'walk';
  if ([15, 19, 23, 32, 37, 38, 41, 42, 43, 44].includes(sport)) return 'water';
  return 'other';
}

/** Eintrag der Garmin-Aktivitätsliste. */
function mapActivity(a) {
  if (!a || a.activityId == null) return null;
  const t = utc(a.startTimeGMT) || fromLocal(a.startTimeLocal);
  const mv = pos(a.duration);
  if (!t || !mv) return null;
  const z = [1, 2, 3, 4, 5].map((i) => Math.round(num(a['hrTimeInZone_' + i]) || 0));
  const ty = garminSport((a.activityType || {}).typeKey);
  return clean({
    id: 'g' + a.activityId, t, el: Math.round(Math.max(mv, pos(a.elapsedDuration) || 0)), mv: Math.round(mv), ty,
    nm: String(a.activityName || '').slice(0, 80) || SPORTS[ty],
    di: rnd(pos(a.distance)), up: rnd(pos(a.elevationGain)), hr: rnd(pos(a.averageHR)), hx: rnd(pos(a.maxHR)),
    z: z.some((v) => v > 0) ? z : undefined,
    pw: rnd(pos(a.avgPower)), np: rnd(pos(a.normPower)), kc: rnd(pos(a.calories)),
    cd: rnd(pos(a.averageBikingCadenceInRevPerMinute) || pos(a.averageRunningCadenceInStepsPerMinute)),
  });
}

/** Wahoo-Workout mit Zusammenfassung. Ohne Zusammenfassung null: Dann fehlt
    noch der Detailabruf, oder das Training ist nur geplant. */
function mapWahoo(w) {
  const s = w && w.workout_summary;
  const t = w && utc(w.starts);
  if (!s || !t) return null;
  const el = pos(s.duration_total_accum) || (pos(w.minutes) || 0) * 60;
  const mv = pos(s.duration_active_accum) || el;
  if (!mv) return null;
  const ty = WAHOO_SPORT[w.workout_type_id] || 'other';
  return clean({
    id: 'w' + w.id, t, el: Math.round(Math.max(el, mv)), mv: Math.round(mv), ty,
    nm: String(s.name || w.name || '').slice(0, 80) || SPORTS[ty],
    di: rnd(pos(s.distance_accum)), up: rnd(pos(s.ascent_accum)), hr: rnd(pos(s.heart_rate_avg)),
    pw: rnd(pos(s.power_avg)), np: rnd(pos(s.power_bike_np_last)), ts: rnd(pos(s.power_bike_tss_last)),
    kj: pos(s.work_accum) ? Math.round(num(s.work_accum) / 1000) : undefined, kc: rnd(pos(s.calories_accum)), cd: rnd(pos(s.cadence_avg)),
  });
}

/** Gelesene FIT-Datei in ihre Sitzungen teilen. Fast immer ist es eine, bei
    Mehrsport sind es mehrere mit gemeinsamen Messpunkten. */
const splitFit = (fit) => fit.sessions.map((s) => ({
  file: fit.file, sessions: [s],
  records: fit.sessions.length > 1 ? fit.records.filter((r) => r.ts >= s.start && r.ts <= s.start + (s.elapsed || s.timer || 0)) : fit.records,
}));

/** Eine Sitzung einer FIT-Datei → Aktivität aus dem manuellen Import. */
function mapFit(fit) {
  const s = fit.sessions[0], maker = fit.file && fit.file.manufacturer;
  const t = s && s.start, mv = s && (pos(s.timer) || pos(s.elapsed));
  if (!t || !mv) return null;
  const ty = fitSport(s.sport, s.subSport);
  return takeFit(clean({
    id: `f${t}-${Math.round(mv)}`, br: maker === 1 ? 'g' : maker === 32 ? 'w' : undefined, t, el: Math.round(Math.max(mv, pos(s.elapsed) || 0)), mv: Math.round(mv), ty, nm: SPORTS[ty],
    di: rnd(pos(s.dist)), up: rnd(pos(s.gain)), hr: rnd(pos(s.hr)), hx: rnd(pos(s.hrMax)), pw: rnd(pos(s.pwr)), np: rnd(pos(s.np)), ts: rnd(pos(s.tss)),
    kj: pos(s.work) ? Math.round(s.work / 1000) : undefined, kc: rnd(pos(s.kcal)), cd: rnd(pos(s.cad)),
  }), fit);
}

/** Pulsverteilung und Spitze aus den Messpunkten einer FIT-Datei in eine
    Aktivität übernehmen. Der Start aus der Datei ist genauer als der aus
    der Liste. */
function takeFit(a, fit) {
  const hh = hist(fit.records);
  const s = fit.sessions && fit.sessions[0];
  a.fi = 1;
  if (hh) {
    a.hh = hh;
    const hr = fit.records.map((r) => r.hr).filter((v) => v >= 30 && v <= 240);
    if (!a.hr) a.hr = Math.round(mean(hr));
    if (!a.hx) a.hx = hr.reduce((m, v) => Math.max(m, v), 0);
  }
  if (a.id[0] === 'w' && s) {
    if (s.start) a.t = s.start;
    for (const [k, v] of [['np', s.np], ['ts', s.tss], ['pw', s.pwr]]) if (!a[k] && pos(v)) a[k] = Math.round(v);
  }
  return a;
}

/** Messpunkte {ts, hr} → [untere Grenze, Sekunden je 5er-Klasse …]. Jeder
    Punkt gilt bis zum nächsten, höchstens 30 s: Bei angehaltener Aufnahme
    fehlen Punkte, und die Pause soll nicht zählen. */
const GAP = 30;
function hist(records) {
  const r = (records || []).filter((x) => fin(x.ts));
  const c = new Map();
  for (let i = 0; i < r.length; i++) {
    if (!fin(r[i].hr) || r[i].hr < 30 || r[i].hr > 240) continue;
    const dt = i + 1 < r.length ? clamp(r[i + 1].ts - r[i].ts, 0, GAP) : 1;
    const k = Math.floor(r[i].hr / K.HIST) * K.HIST;
    c.set(k, (c.get(k) || 0) + dt);
  }
  if (!c.size) return null;
  const ks = [...c.keys()], lo = Math.min(...ks), hi = Math.max(...ks), out = [lo];
  for (let k = lo; k <= hi; k += K.HIST) out.push(Math.round(c.get(k) || 0));
  return out;
}

/** Garmins Pulsreihe eines Kalendertags → [[Sekunde UTC, Puls] …].
    Welche Spalte was ist, steht in heartRateValueDescriptors. */
function mapPulse(h) {
  const rows = h && Array.isArray(h.heartRateValues) ? h.heartRateValues : [];
  const desc = h && Array.isArray(h.heartRateValueDescriptors) ? h.heartRateValueDescriptors : [];
  const col = (re, not, d) => { const x = desc.find((q) => q && re.test(String(q.key || '')) && !(not && not.test(String(q.key || '')))); return x && fin(+x.index) ? +x.index : d; };
  const ti = col(/time/i, null, 0), vi = col(/heart|rate|value/i, /time/i, 1);
  const out = [];
  for (const r of rows) {
    if (!Array.isArray(r)) continue;
    const t = utc(r[ti]), v = num(r[vi]);
    if (t != null && v >= 25 && v <= 240) out.push([t, v]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/** Pulsreihe eines Tages → {al, am}: Minuten je 5er-Klasse ab 80 außerhalb
    der Aktivitäten, dazu die Minuten mit Pulswert (Abdeckung). */
function dailyPulse(series, windows) {
  if (!series.length) return { al: [], am: 0 };
  const diffs = series.slice(1).map((p, i) => p[0] - series[i][0]).filter((d) => d > 0).sort((a, b) => a - b);
  const step = clamp(diffs.length ? diffs[diffs.length >> 1] : 120, 15, 900);
  const c = [];
  let am = 0;
  for (const [t, v] of series) {
    am += step / 60;
    if (v < K.DAILY_LOW || windows.some(([a, b]) => t >= a - step && t <= b)) continue;
    const k = Math.floor((v - K.DAILY_LOW) / K.HIST);
    c[k] = (c[k] || 0) + step / 60;
  }
  return { al: Array.from(c, (v) => Math.round(v || 0)), am: Math.round(am) };
}

/* ── 5. Belastung ───────────────────────────────────────────── */

/** Punkte je Minute beim Anteil r der Pulsreserve. */
const rate = (r, c) => r * c[0] * Math.exp(c[1] * r);
const reserve = (hr, p) => clamp((hr - p.rest) / (p.max - p.rest), 0, 1);

/** Punkte → Belastung 0 bis 21. */
const strain = (T) => (fin(T) ? Math.min(K.S_MAX, K.S_MAX * Math.log(1 + T / K.S_A) / Math.log(1 + K.S_T / K.S_A)) : null);
const toPoints = (B) => K.S_A * (Math.exp((B / K.S_MAX) * Math.log(1 + K.S_T / K.S_A)) - 1);

/** Untergrenzen der fünf Zonen: aus dem Garmin-Profil, sonst 50 bis 90 %
    der HFmax. */
const zonesOf = (p) => p.zones || [0.5, 0.6, 0.7, 0.8, 0.9].map((q) => Math.round(q * p.max));
const zoneAt = (hr, z) => { let i = -1; while (i < 4 && hr >= z[i + 1]) i++; return i + 1; };   // 0 = unter Zone 1

/** Punkte einer Aktivität aus der besten vorhandenen Quelle.
    → {T, how, sec[6], pts[6], cover} mit Index 0 = unter Zone 1, sonst Zone 1
    bis 5. `cover` ist der Anteil der Trainingszeit mit Pulswert. */
function load(a, p) {
  if (!a || !fin(p.max) || p.max <= p.rest) return null;
  const z = zonesOf(p), sec = [0, 0, 0, 0, 0, 0], pts = [0, 0, 0, 0, 0, 0];
  const add = (i, s, hr) => { sec[i] += s; pts[i] += (s / 60) * rate(reserve(hr, p), p.c); };
  let how;
  if (Array.isArray(a.hh) && a.hh.length > 1) {
    how = 'curve';
    for (let i = 1; i < a.hh.length; i++) if (a.hh[i]) { const hr = a.hh[0] + (i - 1) * K.HIST + (K.HIST - 1) / 2; add(zoneAt(hr, z), a.hh[i], hr); }
  } else if (Array.isArray(a.z) && fin(a.hr) && p.zones) {
    how = 'zones';
    let tz = 0, hz = 0;
    for (let i = 0; i < 5; i++) { const hr = (z[i] + (i < 4 ? z[i + 1] : Math.max(p.max, z[4] + 5))) / 2; add(i + 1, a.z[i], hr); tz += a.z[i]; hz += a.z[i] * hr; }
    /* Die Minuten unter Zone 1 nennt Garmin nicht. Ihr Puls ergibt sich aus
       dem Durchschnitt, sonst fehlte beim Krafttraining der größte Teil. */
    const rest = Math.max(0, a.mv - tz);
    if (rest > 60) add(0, rest, clamp((a.hr * a.mv - hz) / rest, p.rest, z[0]));
  } else if (fin(a.hr)) {
    how = 'avg';
    add(zoneAt(a.hr, z), a.mv, a.hr);
  } else return null;
  return { T: sum(pts), how, sec, pts, cover: a.mv ? Math.min(1, sum(sec) / a.mv) : 1 };
}

/** Punkte des Alltags: nur Minuten ab 30 % der Reserve. */
function dailyLoad(al, p) {
  let T = 0, min = 0;
  (al || []).forEach((m, i) => {
    const r = reserve(K.DAILY_LOW + i * K.HIST + (K.HIST - 1) / 2, p);
    if (m && r >= K.DAILY_FROM) { T += m * rate(r, p.c); min += m; }
  });
  return { T, min };
}

/** HFmax mit Herkunft: eigener Wert, Garmin-Profil, höchster Tageswert der
    letzten 12 Monate, Altersformel. Spitzen einzelner Aktivitäten zählen
    bewusst nicht, sie enthalten Messfehler des Sensors. */
function hfMax(db, t) {
  const p = db.prof;
  if (fin(p.hfMax)) return { v: p.hfMax, from: 'own' };
  if (fin(p.g.hfMax)) return { v: p.g.hfMax, from: 'garmin' };
  const since = addDays(t, -365);
  let m = 0;
  for (const d in db.days) if (d >= since && db.days[d].mx > m) m = db.days[d].mx;
  if (m >= 150) return { v: m, from: 'measured' };
  if (fin(p.born)) return { v: Math.round(208 - 0.7 * (+t.slice(0, 4) - p.born)), from: 'age' };
  return { v: null, from: 'none' };
}

/* ── 6. Doppelte Aktivitäten ────────────────────────────────── */
const srcOf = (a) => a.id[0];
/** Marke des Geräts: bei importierten Dateien aus der FIT-Datei. */
const brandOf = (a) => (srcOf(a) === 'f' ? a.br || 'f' : srcOf(a));
const isRide = (a) => a.ty === 'ride' || a.ty === 'indoor';
function overlaps(a, b) {
  const o = Math.min(a.t + a.el, b.t + b.el) - Math.max(a.t, b.t);
  return o > K.OVERLAP * Math.min(a.el, b.el);
}

/** Wie genau der Puls einer Aktivität vorliegt: Kurve, Zonen, Mittelwert. */
const pulseRank = (a) => (a.hh ? 3 : a.z && fin(a.hr) ? 2 : fin(a.hr) ? 1 : 0);

/** Aktivitäten zu Einheiten zusammenfassen. Zwei Aufzeichnungen sind eine,
    wenn sie sich zu mehr als der Hälfte der kürzeren überschneiden, egal aus
    welcher Quelle: Niemand trainiert zweimal gleichzeitig.
    → [{m: alle, lead: führende, hr: Quelle des Pulses, t, date}], neueste
    zuerst. */
function group(acts) {
  const out = [];
  for (const a of acts.slice().sort((x, y) => x.t - y.t)) {
    let hit = null;
    for (let i = out.length - 1; i >= 0 && a.t - out[i].m[0].t < 2 * 86400; i--) {
      if (out[i].m.some((b) => overlaps(a, b))) { hit = out[i]; break; }
    }
    if (hit) hit.m.push(a); else out.push({ m: [a] });
  }
  for (const g of out) {
    g.m.sort((x, y) => y.el - x.el);                 // bei Gleichstand führt die längere
    const by = (f) => g.m.find(f), power = (a) => isRide(a) && a.pw > 0;
    g.lead = by((a) => srcOf(a) === 'w' && power(a)) || by((a) => brandOf(a) === 'w' && power(a))
      || by((a) => srcOf(a) === 'g') || by((a) => brandOf(a) === 'g') || by((a) => srcOf(a) === 'w') || g.m[0];
    g.m.sort((x, y) => (y === g.lead) - (x === g.lead));
    /* Den Puls liefert die genaueste Aufzeichnung, bei gleicher Genauigkeit
       die führende. Die Belastung zählt damit genau einmal. */
    g.hr = g.m.reduce((b, a) => (pulseRank(a) > (b ? pulseRank(b) : 0) ? a : b), null);
    g.t = g.lead.t; g.date = berlin(g.lead.t).date;
  }
  return out.sort((x, y) => y.t - x.t);
}

/* Was die App aus der FIT-Datei ergänzt hat, übersteht den nächsten Abruf der
   Liste. Bei Wahoo gehört auch der genaue Start dazu. */
const KEEP = ['hh', 'fi'];

/** Aktivitäten einer Quelle eintragen. Mit `range` {src, from, to, ids}
    verschwinden Aktivitäten dieser Quelle, die im Zeitraum (Sekunden) liegen
    und in der Antwort fehlen: Sie wurden dort gelöscht.
    → Menge der Tage, deren Aktivitäten sich geändert haben. */
function mergeActs(db, list, range) {
  const by = new Map(db.acts.map((a) => [a.id, a])), dirty = new Set();
  const touch = (a) => { dirty.add(berlin(a.t).date); dirty.add(berlin(a.t + a.el).date); };
  for (const a of list) {
    const old = by.get(a.id);
    if (old) {
      for (const k of KEEP) if (old[k] != null && a[k] == null) a[k] = old[k];
      if (old.fi === 1 && a.id[0] === 'w') a.t = old.t;
      if (old.t !== a.t || old.el !== a.el || !old.hr !== !a.hr) { touch(old); touch(a); }
    } else touch(a);
    by.set(a.id, a);
  }
  if (range) for (const [id, a] of by) if (id[0] === range.src && a.t >= range.from && a.t <= range.to && !range.ids.has(id)) { by.delete(id); touch(a); }
  db.acts = [...by.values()].sort((x, y) => y.t - x.t);
  return dirty;
}

/** Zeitfenster der Aufzeichnungen, aus denen die Belastung der Aktivitäten
    kommt. Eine Aktivität ohne Puls bleibt draußen: Dann zählt der Alltagspuls. */
const windows = (acts) => group(acts).filter((g) => g.hr).map((g) => [g.hr.t, g.hr.t + g.hr.el]);

/** Pulsreihe eines Tages als Alltagspuls in den Tag eintragen. */
function putPulse(db, date, series) {
  if (!series.length && !db.days[date]) return;
  const a = series.length ? series[0][0] : 0, near = db.acts.filter((x) => Math.abs(x.t - a) < 3 * 86400);
  const r = dailyPulse(series, windows(near)), x = db.days[date] || (db.days[date] = {});
  x.am = r.am;
  if (r.al.length) x.al = r.al; else delete x.al;
}

/** Einen Tageswert eintragen. Die Quelle ersetzt genau ihre eigenen Felder. */
function mergeDay(db, id, rec) {
  const x = db.days[rec.date] || (db.days[rec.date] = {});
  for (const k of FIELDS[id]) delete x[k];
  Object.assign(x, rec.v);
}

/* ── 7. Alle Tage ───────────────────────────────────────────── */
const points = (z) => 100 / (1 + Math.exp(-(K.PT_SLOPE * z + K.PT_OFF)));
const zoneOf = (e) => (e >= K.HIGH ? 'high' : e >= K.MID ? 'mid' : 'low');
const goalOf = (e) => { const m = K.GOAL_BASE + e / K.GOAL_DIV; return [Math.max(0, m - K.GOAL_W), m + K.GOAL_W]; };
const slept = (x) => (x && Array.isArray(x.sl) ? x.sl[0] + x.sl[1] + x.sl[2] : null);

/** Aus Rohwerten alle Tageswerte rechnen. Ein Durchgang vom ersten Tag bis
    heute, weil Schlafschuld und Zuschlag vom Vortag abhängen.
    → {days: {Datum: Tag}, first, today, max, groups, tonight} */
function build(db, now) {
  const t = today(now), groups = group(db.acts), byDay = {};
  for (const g of groups) (byDay[g.date] || (byDay[g.date] = [])).push(g);
  const have = Object.keys(db.days).concat(Object.keys(byDay)).filter((d) => d <= t).sort();
  const max = hfMax(db, t);
  const out = { days: {}, first: have[0] || null, today: t, max, groups };
  if (!have.length) return out;

  const n = dayDiff(have[0], t) + 1;
  const c = K.TRIMP[db.prof.sex === 'w' ? 'w' : 'm'];
  // Werte je Tag als Reihen; nur Tage mit gemessener Nacht zählen zur Basis
  const X = [], N = [], H = [], R = [], B = [];
  for (let i = 0; i < n; i++) {
    const x = db.days[addDays(have[0], i)] || null, night = x && slept(x) > 0;
    X.push(x); N.push(night ? 1 : null); H.push(night && x.hv > 0 ? Math.log(x.hv) : null); R.push(night && x.rh > 0 ? x.rh : null); B.push(night && x.rr > 0 ? x.rr : null);
  }
  const base = (v, i) => {
    const w = v.slice(Math.max(0, i - K.WIN), i).filter(fin);
    return w.length >= K.MIN_N ? { m: mean(w), sd: sd(w), n: w.length } : { n: w.length };
  };

  let debt = 0, before = 0;
  for (let i = 0; i < n; i++) {
    const date = addDays(have[0], i), x = X[i], d = { date, raw: x };
    const bR = base(R, i), bH = base(H, i), bB = base(B, i), min = slept(x);
    d.nights = base(N, i).n;
    d.bands = { hv: fin(bH.m) ? [Math.exp(bH.m - bH.sd), Math.exp(bH.m + bH.sd)] : null, rh: fin(bR.m) ? [bR.m - bR.sd, bR.m + bR.sd] : null };

    // Belastung
    d.rest = fin(bR.m) ? bR.m : db.prof.g.rhr || (x && x.rh) || 60;
    d.restFrom = fin(bR.m) ? 'base' : db.prof.g.rhr ? 'garmin' : x && x.rh ? 'day' : 'guess';
    d.max = max.v;
    const p = { rest: d.rest, max: max.v, c, zones: db.prof.g.zones };
    d.p = p;
    d.acts = (byDay[date] || []).slice().reverse().map((g) => { const l = load(g.hr, p); return { g, l, T: l ? l.T : null, B: l ? strain(l.T) : null }; });
    const counted = !!x && fin(x.am);
    d.daily = counted && fin(max.v) ? Object.assign(dailyLoad(x.al, p), { cover: x.am }) : null;
    d.T = sum(d.acts.map((a) => a.T || 0)) + (d.daily ? d.daily.T : 0);
    d.B = (x || d.acts.length) && fin(max.v) ? strain(d.T) : null;
    d.BA = d.B == null ? null : strain(sum(d.acts.map((a) => a.T || 0)));   // nur Aktivitäten, zum Vergleichen
    d.onlyActs = !d.daily;

    // Schlaf
    const nb = fin(db.prof.need) ? db.prof.need : (x && x.nb) || K.NEED;
    const plus = K.PLUS * Math.max(0, before - K.PLUS_FROM), pay = Math.min(K.PAY_MAX, K.PAY * debt);
    d.need = { base: nb, from: fin(db.prof.need) ? 'own' : x && x.nb ? 'garmin' : 'std', plus, pay, debt, before, sum: nb + plus + pay };
    d.min = min;
    d.perf = min > 0 ? Math.min(100, (100 * min) / d.need.sum) : null;
    if (min > 0) debt = clamp(K.DEBT_KEEP * debt + nb + plus - min - (x.np || 0), 0, K.DEBT_MAX);
    else debt *= K.DEBT_KEEP;
    d.debtAfter = debt;
    d.reg = regularity(X, i);

    // Erholung
    if (min > 0) {
      if (d.nights < K.MIN_N) d.wait = K.MIN_N - d.nights;
      else d.e = recover(x, d.perf, bR, bH, bB);
      if (d.e) d.e.n = d.nights;
    }
    if (d.e) d.goal = goalOf(d.e.v);
    out.days[date] = d;
    before = d.B || 0;
  }
  // Ausblick: Bedarf der kommenden Nacht nach heutigem Stand
  const last = out.days[t];
  if (last) {
    const nb = fin(db.prof.need) ? db.prof.need : lastOf(X, 'nb') || K.NEED;
    const plus = K.PLUS * Math.max(0, (last.B || 0) - K.PLUS_FROM), pay = Math.min(K.PAY_MAX, K.PAY * last.debtAfter);
    out.tonight = { base: nb, plus, pay, sum: nb + plus + pay };
  }
  return out;
}
const lastOf = (X, k) => { for (let i = X.length - 1; i >= 0; i--) if (X[i] && X[i][k]) return X[i][k]; return null; };

/** Erholung eines Tages mit allen Zwischenwerten für „So wird das berechnet".
    Schlaf allein ergibt keinen Wert: HRV oder Ruhepuls muss da sein. */
function recover(x, perf, bR, bH, bB) {
  const parts = [];
  if (x.hv > 0 && fin(bH.m)) {
    const s = Math.max(bH.sd, K.SD_HRV), z = (Math.log(x.hv) - bH.m) / s;
    parts.push({ k: 'hrv', v: x.hv, base: Math.exp(bH.m), z, p: points(z), w: K.W_HRV });
  }
  if (x.rh > 0 && fin(bR.m)) {
    const s = Math.max(bR.sd, K.SD_RHR), z = (bR.m - x.rh) / s;
    parts.push({ k: 'rhr', v: x.rh, base: bR.m, z, p: points(z), w: K.W_RHR });
  }
  if (!parts.length) return null;
  parts.push({ k: 'sleep', v: perf, p: clamp((perf - 50) * 2, 0, 100), w: K.W_SLEEP });
  const w = sum(parts.map((q) => q.w));
  parts.forEach((q) => { q.w /= w; });
  let rr = null, cut = 0;
  if (x.rr > 0 && fin(bB.m)) {
    const dev = x.rr - bB.m;
    cut = dev >= K.RR_FROM ? Math.min(K.RR_MAX, K.RR_PER * dev) : 0;
    rr = { v: x.rr, base: bB.m, dev, cut };
  }
  const v = Math.round(clamp(sum(parts.map((q) => q.p * q.w)) - cut, 0, 100));
  return { v, zone: zoneOf(v), parts, rr, noHrv: !parts.some((q) => q.k === 'hrv') };
}

/** Konstanz der Schlafzeiten über 7 Nächte: mittlere Streuung von
    Einschlafen und Aufwachen. */
function regularity(X, i) {
  const w = X.slice(Math.max(0, i - K.REG_DAYS + 1), i + 1).filter((x) => x && Array.isArray(x.bw)).map((x) => x.bw);
  if (w.length < K.REG_MIN || !X[i] || !X[i].bw) return null;
  const s = (sd(w.map((b) => b[0])) + sd(w.map((b) => b[1]))) / 2;
  return { v: Math.round(clamp((100 * (K.REG_BAD - s)) / (K.REG_BAD - K.REG_GOOD), 0, 100)), sd: s, n: w.length };
}

/* ── 8. Zusammenhang ────────────────────────────────────────── */
function ranks(a) {
  const s = a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), r = [];
  for (let i = 0; i < s.length;) { let j = i; while (j + 1 < s.length && s[j + 1][0] === s[i][0]) j++; for (let k = i; k <= j; k++) r[s[k][1]] = (i + j) / 2; i = j + 1; }
  return r;
}
function pearson(x, y) {
  const mx = mean(x), my = mean(y);
  let a = 0, b = 0, c = 0;
  for (let i = 0; i < x.length; i++) { a += (x[i] - mx) * (y[i] - my); b += (x[i] - mx) ** 2; c += (y[i] - my) ** 2; }
  return b && c ? a / Math.sqrt(b * c) : null;
}
/** Rangkorrelation mit Urteil. `sure`: über der Zufallsgrenze (5 %). */
function relate(pairs) {
  const n = pairs.length;
  if (n < 14) return { n, r: null, word: 'few', sure: false };
  const r = pearson(ranks(pairs.map((p) => p[0])), ranks(pairs.map((p) => p[1])));
  if (r == null) return { n, r: null, word: 'none', sure: false };
  const sure = Math.abs(r) * Math.sqrt(n - 1) > 1.96, a = Math.abs(r);
  return { n, r, sure, word: !sure || a < 0.1 ? 'none' : a < 0.3 ? 'weak' : a < 0.5 ? 'mid' : 'strong' };
}
/** Paare: Belastung eines Tages und Erholung am Tag danach. Tage mit und ohne
    Alltagspuls messen Verschiedenes und dürfen nicht gemischt werden: Sind es
    genug Tage mit Alltag, zählen nur sie, sonst zählen bei allen Tagen nur die
    Aktivitäten. → {pts: [[Belastung, Erholung, Datum]], whole: mit Alltag} */
function nextDay(idx, from, to) {
  const all = [];
  for (let d = from; d < to; d = addDays(d, 1)) {
    const a = idx.days[d], b = idx.days[addDays(d, 1)];
    if (a && b && fin(a.B) && b.e) all.push([a, b.e.v]);
  }
  const full = all.filter(([a]) => a.daily), whole = full.length >= 14 && full.length * 2 >= all.length;
  return { whole, pts: (whole ? full : all).map(([a, e]) => [whole ? a.B : a.BA, e, a.date]) };
}

/* ── 9. Wahoo: Drossel, PKCE, Code von Hand ─────────────────── */
/* Grenzen der Sandbox laut Doku: [Fenster in Sekunden, Anfragen] */
const LIMITS = [[300, 25], [3600, 100], [86400, 250]];
/** Sekunden, bis die nächste Anfrage erlaubt ist (0 = sofort). `calls` sind
    die Zeitpunkte der eigenen Anfragen in Sekunden, aufsteigend. */
function quota(calls, now) {
  let wait = 0;
  for (const [win, max] of LIMITS) {
    const w = calls.filter((c) => c > now - win);
    if (w.length >= max) wait = Math.max(wait, w[w.length - max] + win - now);
  }
  return Math.max(0, Math.ceil(wait));
}
const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** Code aus einer eingefügten Adresse oder der nackte Code. */
function codeFrom(text) {
  const s = String(text || '').trim();
  const m = s.match(/[?&]code=([^&#\s]+)/);
  if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; } }
  return /^[A-Za-z0-9._~-]{6,}$/.test(s) ? s : '';
}

/* ── 10. Formatierung ───────────────────────────────────────── */
/** Minuten → „7:05". */
const hm = (min) => { const m = Math.round(min); return `${Math.floor(m / 60)}:${pad(m % 60)}`; };
/** Minuten ab 0 Uhr, auch negativ (Vorabend) → „23:25". */
const clock = (min) => { const m = ((Math.round(min) % 1440) + 1440) % 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };

return {
  K, fin, num, clamp, sum, mean, sd, TZ, berlin, addDays, dayDiff, today, weekday, chunks, utc, fromLocal,
  FIELDS, mapDaily, mapSleep, mapHrv, mapZones, mapActivity, mapWahoo, splitFit, mapFit, takeFit, mapPulse, dailyPulse, hist, SPORTS, garminSport, WAHOO_SPORT, fitSport,
  rate, reserve, strain, toPoints, zonesOf, zoneAt, load, dailyLoad, hfMax, srcOf, brandOf, isRide, overlaps, pulseRank, group, mergeActs, windows, putPulse, mergeDay,
  points, zoneOf, goalOf, slept, build, relate, nextDay, LIMITS, quota, b64url, codeFrom, hm, clock,
};
})();

if (typeof module === 'object' && module.exports) module.exports = Core;
