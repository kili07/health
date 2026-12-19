'use strict';
/* ═══════════════════════════════════════════════════════════════
   Tagesform: Oberfläche

   Gerechnet wird in core.js, geholt in garmin.js und wahoo.js, gezeichnet in
   charts.js. Hier hängt alles zusammen.

   Aufbau:
   1. Konstanten, Helfer, Icons
   2. Daten: Grundstruktur, Laden, Speichern, Theme
   3. Zwischenspeicher, Verbindung zu den Quellen
   4. Abgleich
   5. Navigation und Rendern
   6. Bewegung
   7. Heute
   8. „So wird das berechnet"
   9. Verlauf
   10. Aktivitäten und Detail
   11. Einstellungen, Quellen, Import, Backup
   12. Sheet und Dialoge
   13. Zurück-Taste
   14. Updates, Installieren
   15. Diagramme ablesen, Verdrahten, Start
   ═══════════════════════════════════════════════════════════════ */

/* ── 1. Konstanten, Helfer, Icons ───────────────────────────── */
const KEY = 'health.v1';
/* Bei jeder Änderung hochzählen: wird in den Einstellungen angezeigt, damit
   sich auf dem Handy prüfen lässt, welche Fassung wirklich läuft. */
const APP_VERSION = '1.0.0';
const THEME_KEY = 'health.theme';
/* `bar` landet im <meta name="theme-color">, damit die Systemleiste mitzieht.
   Muss mit --bg in tokens.css übereinstimmen (einzige erlaubte feste Farbe). */
const THEMES = {
  dark: { label: 'Dunkel', bar: '#1A1623' },
  light: { label: 'Hell', bar: '#F5F3F7' },
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = Charts.esc;
const { fin, hm, clock, SPORTS } = Core;

const nf0 = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/* Kalendertage sind Text. Zum Formatieren wird daraus 12 Uhr UTC, damit keine
   Zeitzone den Tag verschiebt. */
const noon = (s) => new Date(s + 'T12:00:00Z');
const dayFmt = (o) => { const f = new Intl.DateTimeFormat('de-DE', Object.assign({ timeZone: 'UTC' }, o)); return (s) => f.format(noon(s)); };
const fDay = dayFmt({ weekday: 'long', day: 'numeric', month: 'long' });
const fDayS = dayFmt({ weekday: 'short', day: 'numeric', month: 'short' });
const fDayM = dayFmt({ day: 'numeric', month: 'short' });
const fWd = dayFmt({ weekday: 'short' });
const fDM = dayFmt({ day: 'numeric', month: 'numeric' });
const fDate = dayFmt({ day: 'numeric', month: 'long', year: 'numeric' });
const fMonth = dayFmt({ month: 'long', year: 'numeric' });
const fMonS = dayFmt({ month: 'short', year: 'numeric' });
const timeF = new Intl.DateTimeFormat('de-DE', { timeZone: Core.TZ, hour: '2-digit', minute: '2-digit' });
const fTime = (sec) => timeF.format(sec * 1000);
const isoDay = (iso) => Core.berlin(Date.parse(iso) / 1000).date;

/** Dauer aus Sekunden: „45 min", ab einer Stunde „1:25 h". */
const dur = (s) => (s < 3570 ? `${nf0.format(Math.round(s / 60))} min` : `${hm(s / 60)} h`);
const km = (m) => (m >= 1e5 ? nf0 : m >= 1e4 ? nf1 : nf2).format(m / 1000) + ' km';
const plural = (n, one, many) => `${nf0.format(n)} ${n === 1 ? one : many}`;
/** Eingabe mit deutschem Komma → Zahl oder null. */
const numIn = (v) => { const n = parseFloat(String(v).trim().replace(',', '.')); return isFinite(n) ? n : null; };
function ago(iso) {
  const m = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (!(m >= 1)) return 'gerade eben';
  if (m < 60) return `vor ${m} min`;
  if (m < 1440) return `vor ${Math.floor(m / 60)} h`;
  return m < 2880 ? 'gestern' : `vor ${Math.floor(m / 1440)} Tagen`;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2800);
}

/* Icons: Lucide (ISC-Lizenz, licenses/lucide-ISC.txt), Pfade unverändert. */
const lucide = (paths, cls) => `<svg${cls ? ` class="${cls}"` : ''} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICON = {
  chev: lucide('<path d="m9 18 6-6-6-6"/>', 'chev'),
  left: lucide('<path d="m15 18-6-6 6-6"/>'),
  right: lucide('<path d="m9 18 6-6-6-6"/>'),
};
const WORD = { high: 'hoch', mid: 'mittel', low: 'niedrig' };
const SRC_NAME = { g: 'Garmin', w: 'Wahoo', f: 'Datei' };

/* ── 2. Daten ───────────────────────────────────────────────── */
/** Frische Grundstruktur. Gespeichert werden nur Rohwerte, alles Berechnete
    entsteht in Core.build(). Geheimnisse liegen in eigenen Schlüsseln. */
const blank = () => ({
  v: 1,               // Format-Version
  theme: 'dark',      // 'dark' | 'light', steht zusätzlich in health.theme
  lastBackup: null,   // ISO-Zeitpunkt des letzten Backups
  prof: {             // Angaben zur Person, gehen in die Formeln ein
    born: null,       // Geburtsjahr, nur für den Ersatzwert der HFmax
    sex: null,        // 'm' | 'w' | null, wählt die TRIMP-Konstanten (null rechnet wie 'm')
    hfMax: null,      // eigene HFmax, null = automatisch
    need: null,       // eigener Basis-Schlafbedarf in Minuten, null = Garmins Basis, sonst 480
    g: {              // von Garmin geholt
      hfMax: null,    // maximale HF aus dem Garmin-Profil
      rhr: null,      // Ruhepuls aus dem Garmin-Profil, Ersatz bis die eigene Basis steht
      zones: null,    // [5] Untergrenzen der Pulszonen
      at: null,       // Tag des letzten Abrufs
    },
  },
  days: {},           // 'JJJJ-MM-TT' → Tageswerte, Felder siehe DAY
  acts: [],           // Aktivitäten aller Quellen, neueste zuerst, Felder siehe normAct
  sync: {
    g: {              // Garmin
      last: null,     // Zeitpunkt des letzten Abgleichs
      to: null,       // neuester abgeglichener Tag
      from: null,     // ältester abgeglichener Tag
      floor: null,    // davor hat Garmin nichts mehr
      empty: 0,       // leere Blöcke in Folge beim Rückwärtsholen
      gaps: {},       // Lücken je Quelle: [[von, bis, Versuche]]
      err: null,      // letzter Fehler als Text
    },
    w: {              // Wahoo
      last: null,     // Zeitpunkt des letzten Abgleichs
      page: 1,        // nächste Seite des ersten Imports, 0 = Import fertig
      total: null,    // Anzahl laut Wahoo
      todo: [],       // IDs, deren Zusammenfassung noch fehlt
      skip: [],       // IDs ohne Zusammenfassung (nur geplant)
      wait: 0,        // Anfragegrenze: weiter ab diesem Zeitpunkt (Sekunden)
      warn: null,     // FIT-Dateien nicht lesbar, mit Grund
      err: null,      // letzter Fehler als Text
    },
  },
  set: {
    proxy: '',        // Adresse des Workers für Garmin
    wahooId: '',      // Client-ID der Wahoo-App, öffentlich und kein Geheimnis
    hist: 365,        // so viele Tage zurück holen
    auto: true,       // beim Öffnen abgleichen, wenn der letzte Abgleich älter als 1 h ist
  },
});

/* Felder eines Tages. 0 = Zahl, sonst Liste dieser Länge (-1 = beliebig). */
const DAY = {
  rh: 0,    // Ruhepuls
  mx: 0,    // höchster Puls des Tages
  hv: 0,    // HRV der Nacht in ms
  rr: 0,    // Atemfrequenz der Nacht
  sl: 4,    // Minuten tief, leicht, REM, wach. Geschlafen = Summe der ersten drei
  bw: 2,    // Einschlafen, Aufwachen in Minuten ab 0 Uhr des Aufwachtags (negativ = Vorabend)
  np: 0,    // Nickerchen in Minuten
  nb: 0,    // Garmins Basis-Schlafbedarf in Minuten
  al: -1,   // Alltagspuls: Minuten je 5er-Klasse ab 80, ohne Zeiten von Aktivitäten
  am: 0,    // Minuten mit Pulswert (Abdeckung). Fehlt = Reihe nicht abgerufen
};
const HIST = [90, 365, 730];

const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
const str = (v) => (typeof v === 'string' ? v : '');
const strOr = (v) => (typeof v === 'string' ? v : null);
const within = (v, a, b) => (fin(v) && v >= a && v <= b ? v : null);
const nums = (a, n) => Array.isArray(a) && (n < 0 || a.length === n) && a.every(fin);
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(noon(s));
const dayOr = (s) => (isDay(s) ? s : null);

function normDay(x) {
  const r = {};
  for (const k in DAY) if (DAY[k] ? nums(x[k], DAY[k]) : fin(x[k])) r[k] = x[k];
  return r;
}
/** Eine Aktivität prüfen. Felder: id Quelle + Nummer (g Garmin, w Wahoo, f
    Datei), t Start in UTC-Sekunden, el Sekunden bis zum Ende, mv Sekunden ohne
    Pausen, ty Sportart, nm Name, di Strecke und up Anstieg in m, hr Puls im
    Mittel, hx höchster Puls, z Sekunden je Garmin-Zone, hh Pulsverteilung
    (untere Grenze, Sekunden je 5er-Klasse), pw Leistung, np NP, ts TSS, kj
    Arbeit, kc Energie, cd Trittfrequenz, fi FIT-Datei (1 gelesen, 2 nicht
    lesbar), br Gerät bei importierten Dateien. */
function normAct(a) {
  a = obj(a);
  if (!/^[gwf][\w-]+$/.test(str(a.id)) || !fin(a.t) || !(a.el > 0) || !(a.mv > 0)) return null;
  const r = { id: a.id, t: a.t, el: a.el, mv: a.mv, ty: SPORTS[a.ty] ? a.ty : 'other', nm: str(a.nm).slice(0, 80) };
  for (const k of ['di', 'up', 'hr', 'hx', 'pw', 'np', 'ts', 'kj', 'kc', 'cd', 'fi']) if (fin(a[k])) r[k] = a[k];
  if (nums(a.z, 5)) r.z = a.z;
  if (nums(a.hh, -1) && a.hh.length > 1) r.hh = a.hh;
  if (a.br === 'g' || a.br === 'w') r.br = a.br;
  return r;
}

/** Fremden Datensatz (localStorage oder Backup) auf die aktuelle Struktur
    bringen. Feld für Feld statt Object.assign: So fehlen keine neuen Felder,
    und Kaputtes aus einer fremden Datei kommt gar nicht erst herein. */
function normalize(src) {
  const d = obj(src), b = blank(), p = obj(d.prof), pg = obj(p.g), g = obj(obj(d.sync).g), w = obj(obj(d.sync).w), s = obj(d.set);
  b.theme = THEMES[d.theme] ? d.theme : b.theme;
  b.lastBackup = strOr(d.lastBackup);
  b.prof = {
    born: within(p.born, 1900, 2100), sex: p.sex === 'm' || p.sex === 'w' ? p.sex : null, hfMax: within(p.hfMax, 120, 240), need: within(p.need, 240, 720),
    g: { hfMax: within(pg.hfMax, 120, 240), rhr: within(pg.rhr, 25, 120), zones: nums(pg.zones, 5) ? pg.zones : null, at: dayOr(pg.at) },
  };
  for (const k of Object.keys(obj(d.days))) if (isDay(k)) b.days[k] = normDay(obj(d.days[k]));
  b.acts = (Array.isArray(d.acts) ? d.acts : []).map(normAct).filter(Boolean).sort((x, y) => y.t - x.t);
  Object.assign(b.sync.g, { last: strOr(g.last), to: dayOr(g.to), from: dayOr(g.from), floor: dayOr(g.floor), empty: fin(g.empty) ? g.empty : 0, err: strOr(g.err) });
  for (const k of ['daily', 'sleep', 'hrv', 'acts']) {
    const l = (Array.isArray(obj(g.gaps)[k]) ? g.gaps[k] : []).filter((x) => Array.isArray(x) && isDay(x[0]) && isDay(x[1]) && fin(x[2]));
    if (l.length) b.sync.g.gaps[k] = l;
  }
  const ids = (a) => (Array.isArray(a) ? a.filter(fin) : []);
  Object.assign(b.sync.w, { last: strOr(w.last), page: fin(w.page) ? w.page : 1, total: fin(w.total) ? w.total : null, todo: ids(w.todo), skip: ids(w.skip), wait: fin(w.wait) ? w.wait : 0, warn: strOr(w.warn), err: strOr(w.err) });
  b.set = { proxy: str(s.proxy), wahooId: str(s.wahooId), hist: HIST.includes(s.hist) ? s.hist : b.set.hist, auto: s.auto !== false };
  return b;
}

let db = blank();
let idx = Core.build(db);             // alles Berechnete, siehe Core.build
const reindex = () => { idx = Core.build(db); };

function load() {
  try { const raw = localStorage.getItem(KEY); if (raw) db = normalize(JSON.parse(raw)); } catch (e) { console.warn('Laden fehlgeschlagen', e); }
  reindex();
}
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { toast('Speichern fehlgeschlagen, der Speicher ist voll'); console.error(e); }
}

/** Theme aufs Dokument legen. Der Spiegel in THEME_KEY ist das, was das
    Startskript in index.html liest; ohne ihn flackert der Start. */
function applyTheme(t) {
  if (!THEMES[t]) t = 'dark';
  db.theme = t;
  document.documentElement.dataset.theme = t;
  $('meta[name="theme-color"]').content = THEMES[t].bar;
  store.set(THEME_KEY, t);
}

/* ── 3. Zwischenspeicher, Verbindung zu den Quellen ─────────── */
/* Eigene Schlüssel neben dem Datensatz: Theme und Geheimnisse. Sie stehen nie
   im Backup. */
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) { toast('Speichern fehlgeschlagen, der Speicher ist voll'); } },
  del: (k) => { try { localStorage.removeItem(k); } catch (e) { /* nichts zu löschen */ } },
};

/* Messreihen liegen in IndexedDB, für localStorage sind sie zu groß. Nur ein
   Zwischenspeicher: Garmin und Wahoo liefern sie jederzeit neu. */
const files = (() => {
  let p = null;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('health-files', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }).catch((e) => { p = null; throw e; }));
  const run = async (mode, fn) => {
    try {
      const d = await open();
      return await new Promise((res, rej) => {
        const tx = d.transaction('files', mode), q = fn(tx.objectStore('files'));
        tx.oncomplete = () => res(q ? q.result : undefined);
        tx.onerror = tx.onabort = () => rej(tx.error);
      });
    } catch (e) { return undefined; }                    // dann wird neu geladen
  };
  return {
    get: async (k) => (await run('readonly', (s) => s.get(k))) || null,
    put: (k, v) => run('readwrite', (s) => s.put(v, k)),
    del: (k) => run('readwrite', (s) => s.delete(k)),
    clear: () => run('readwrite', (s) => s.clear()),
  };
})();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lock = (name, fn) => (navigator.locks ? navigator.locks.request(name, fn) : fn());

/** Alltagspuls dieser Tage neu rechnen, weil sich ihre Aktivitäten geändert
    haben. Fehlt die Reihe im Zwischenspeicher, holt sie der nächste Abgleich. */
async function touchDays(dates) {
  for (const d of dates) {
    const x = db.days[d];
    if (!x || !x.am) continue;
    const s = await files.get('pulse:' + d);
    if (s) Core.putPulse(db, d, s); else { delete x.am; delete x.al; }
  }
}

/** Gelesene FIT-Datei in eine Aktivität übernehmen, Kurven ablegen. */
async function takeCurve(a, fit) {
  const st = Fit.streams(fit, 400);
  if (!st) throw new Error('Die Datei enthält keine Messpunkte.');
  Core.takeFit(db.acts.find((x) => x.id === a.id) || a, fit);
  await files.put('act:' + a.id, st);
  return st;
}

const env = {
  db: () => db, save, paint: () => { reindex(); render(); }, say,
  check: () => { if (stopAsked) { const e = new Error('angehalten'); e.stopped = true; throw e; } },
  store, files, touch: touchDays, curve: takeCurve, lock, sleep,
  now: () => Date.now(), fetch: (u, o) => fetch(u, o), offline: () => navigator.onLine === false,
  random: (n) => crypto.getRandomValues(new Uint8Array(n)),
  sha256: async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))),
  redirect: new URL('./', location.href).href,           // auf GitHub Pages genau https://kili07.github.io/health/
};
const garmin = Garmin.create(env), wahoo = Wahoo.create(env);

/* ── 4. Abgleich ────────────────────────────────────────────── */
let syncing = false, stopAsked = false, syncMsg = '';
const tried = { g: 0, w: 0 };         // letzter Versuch in dieser Sitzung

function say(t) { syncMsg = t; syncUi(); }

/** Reihenfolge: erst das Aktuelle von Garmin (darauf wartet man morgens), dann
    Wahoo, zum Schluss Garmins langer Rest. Ein Fehler bei einer Quelle hält
    die andere nicht auf. `only`: nur diese Quelle. */
async function sync(manual, only) {
  if (syncing) { if (manual) { stopAsked = true; say('Wird angehalten'); } return; }
  const steps = [['g', garmin, garmin.recent], ['w', wahoo, wahoo.sync], ['g', garmin, garmin.rest]].filter((s) => s[1].ready() && (!only || only === s[0]));
  if (!steps.length) { if (manual) { nav('set'); toast('Zuerst eine Quelle verbinden'); } return; }
  syncing = true; stopAsked = false;
  say('Abgleich beginnt');
  if (!idx.first) render();                      // leere App: sagen, dass gerade geholt wird
  const bad = {};
  let msg = '';
  const run = async () => {
    for (const [id, , fn] of steps) {
      if (bad[id]) continue;
      tried[id] = Date.now();
      try { await fn(); } catch (e) {
        if (e.stopped) { msg = 'Angehalten, der Rest folgt beim nächsten Abgleich'; return; }
        bad[id] = e.kind || 'app';
        if (e.kind !== 'quota') db.sync[id].err = e.message;
        if (!e.kind) console.error(e);
      }
    }
    if (manual) msg = Object.values(bad).some((k) => k !== 'quota') ? 'Abgleich unvollständig' : bad.w === 'quota' ? 'Abgeglichen, Wahoo macht später weiter' : 'Abgeglichen';
  };
  try {
    if (navigator.locks) {
      // Tab und installierte App teilen sich den Speicher: nur ein Fenster gleicht ab
      await navigator.locks.request('health-sync', { ifAvailable: true }, async (l) => {
        if (!l) { if (manual) msg = 'Der Abgleich läuft schon in einem anderen Fenster'; return; }
        load();
        await run();
      });
    } else await run();
  } finally {
    syncing = false; stopAsked = false; syncMsg = '';
    save(); env.paint(); syncUi(); refreshSheet();
    if (msg) toast(msg);
    planWahoo();
  }
}

/** Wahoo-Grenze erreicht: bei offener App von selbst weitermachen. */
let wahooTimer;
function planWahoo() {
  clearTimeout(wahooTimer);
  const w = db.sync.w.wait * 1000 - Date.now();
  if (wahoo.ready() && db.set.auto && w > 0 && w < 6 * 3600e3) wahooTimer = setTimeout(() => sync(false, 'w'), w + 2000);
}

/** Beim Öffnen und Sichtbarwerden: nach einer Stunde, bei offenem Import
    sofort. Nach einem Fehlversuch erst nach zehn Minuten wieder, sonst fragt
    jedes Umschalten zwischen zwei Apps neu an. */
function maybeAutoSync() {
  if (!db.set.auto || syncing || navigator.onLine === false) return;
  const w = db.sync.w, due = (id, open) => Date.now() - tried[id] > 600e3 && (open || !db.sync[id].last || Date.now() - Date.parse(db.sync[id].last) > 3600e3);
  const go = [garmin.ready() && due('g') && 'g', wahoo.ready() && w.wait * 1000 < Date.now() && due('w', w.page || w.todo.length) && 'w'].filter(Boolean);
  if (go.length) sync(false, go.length > 1 ? undefined : go[0]);
}

const lastSync = () => [db.sync.g.last, db.sync.w.last].filter(Boolean).sort().pop() || null;
const syncErr = () => (garmin.ready() && db.sync.g.err) || (wahoo.ready() && db.sync.w.err);
function syncUi() {
  const b = $('#btnSync'), l = $('#syncLine'), t = $('#syncText'), h = $('#viewTitle'), on = garmin.ready() || wahoo.ready(), bad = !syncing && on && syncErr();
  b.classList.toggle('busy', syncing);
  b.classList.toggle('err', !!bad);
  b.classList.toggle('hidden', !on);
  b.setAttribute('aria-label', syncing ? 'Abgleich anhalten' : 'Abgleichen');
  t.textContent = syncing ? '' : lastSync() ? ago(lastSync()) : '';
  t.classList.remove('hidden');
  t.classList.toggle('hidden', h.scrollWidth > h.clientWidth);      // „Donnerstag, 17. September" braucht die ganze Zeile
  l.textContent = syncing ? syncMsg : bad ? 'Abgleich unvollständig, Grund in den Einstellungen' : '';
  l.classList.toggle('hidden', !l.textContent);
}

/* ── 5. Navigation und Rendern ──────────────────────────────── */
const TITLES = { heute: 'Heute', verlauf: 'Verlauf', akt: 'Aktivitäten', set: 'Einstellungen' };
let view = 'heute';
let range = 30;                       // Verlauf: 7, 30 oder 90 Tage
let curDay = null;                    // gewählter Tag, null = neuester mit Nacht
let listMax = 40;                     // Aktivitäten: so viele Zeilen

/* Zustand der Ansichten liegt in sessionStorage: Lädt die App wegen eines
   Updates neu, landet man wieder dort, wo man war. */
const VIEW_KEY = 'health.view';
function saveViewState() { try { sessionStorage.setItem(VIEW_KEY, JSON.stringify({ view, range })); } catch (e) { /* dann eben wieder Heute */ } }
function restoreViewState() {
  let s;
  try { s = JSON.parse(sessionStorage.getItem(VIEW_KEY) || 'null'); } catch (e) { s = null; }
  if (!s || !TITLES[s.view]) return 'heute';
  if ([7, 30, 90].includes(s.range)) range = s.range;
  return s.view;
}

function nav(v) {
  if (v === view || v === 'heute') curDay = null;
  view = v;
  $$('.view').forEach((s) => s.classList.toggle('hidden', s.id !== 'view-' + v));
  $$('.tabbar button').forEach((b) => { b.classList.toggle('on', b.dataset.nav === v); if (b.dataset.nav === v) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  armBack();                    // Zurück soll auf Heute führen, nicht aus der App
  animNext = true;              // ein Wechsel durch den Benutzer darf animieren
  render();
}

/* Ablesefunktionen der Diagramme: Schlüssel mit 'v' gehören zur Ansicht
   (render() räumt sie ab), mit 's' zum Sheet. */
const readers = new Map();
let rid = 0;

function render() {
  for (const k of readers.keys()) if (k[0] === 'v') readers.delete(k);
  ({ heute: renderHeute, verlauf: renderVerlauf, akt: renderAkt, set: renderSet })[view]();
  $('#viewTitle').textContent = view === 'heute' && idx.first ? fDay(shownDay()) : TITLES[view];
  if (animNext) { animNext = false; runAnims($('#view-' + view)); }
  syncUi();
  saveViewState();
}

/* ── 6. Bewegung ────────────────────────────────────────────────
   Zahlen zählen hoch, Ringe und Balken werden aufgedeckt, in 600 ms mit
   ease-out (dieselbe Kurve wie --ease-out in tokens.css). Nur nach einem
   Wechsel durch den Benutzer, nicht wenn die App zwischendurch neu zeichnet.
   Im HTML steht immer der Endwert. */
let animNext = true;
const ANIM_MS = 600;
const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

/** Zahl, die beim ersten Zeichnen hochzählt. Im HTML steht der fertige Text. */
function countNum(v, dec) {
  const to = dec ? Math.round(v * 10) / 10 : Math.round(v);
  return `<span data-count="${to}"${dec ? ' data-dec="1"' : ''}>${esc((dec ? nf1 : nf0).format(to))}</span>`;
}

function runAnims(root) {
  if (!root || reduceMotion() || document.hidden) return;
  root.classList.add('anim');
  setTimeout(() => root.classList.remove('anim'), ANIM_MS + 100);
  const items = $$('[data-count]', root).map((e) => ({ e, end: e.textContent, to: +e.dataset.count, dec: !!e.dataset.dec }));
  if (!items.length) return;
  const show = (it, v) => { it.e.textContent = (it.dec ? nf1 : nf0).format(v); };
  let done = false;
  const finish = () => { if (!done) { done = true; items.forEach((it) => { it.e.textContent = it.end; }); } };
  const t0 = performance.now();
  const step = (now) => {
    if (done) return;
    const p = Math.min(1, (now - t0) / ANIM_MS);
    if (p >= 1) { finish(); return; }
    const k = 1 - Math.pow(1 - p, 3);            // ease-out, wie --ease-out
    items.forEach((it) => show(it, it.to * k));
    requestAnimationFrame(step);
  };
  items.forEach((it) => show(it, 0));
  requestAnimationFrame(step);
  setTimeout(finish, ANIM_MS + 250);             // falls requestAnimationFrame ausbleibt
}

/* ── 7. Heute ───────────────────────────────────────────────── */
/* Garmin liefert die letzte Nacht manchmal erst Stunden oder Tage später. Bis
   dahin zeigt die App den letzten Tag mit Nacht und sagt das dazu. */
const NIGHT_BACK = 3;
function autoDay() {
  for (let i = 0; i <= NIGHT_BACK; i++) { const d = idx.days[Core.addDays(idx.today, -i)]; if (d && d.min > 0) return d.date; }
  return idx.today;
}
const shownDay = () => (curDay && idx.days[curDay] ? curDay : autoDay());

function renderHeute() {
  const el = $('#view-heute');
  if (!idx.first) { el.innerHTML = emptyHtml(); return; }
  const date = shownDay(), d = idx.days[date];
  el.innerHTML = `<div class="day">
      <button class="day-nav" data-day="-1" aria-label="Tag davor"${date <= idx.first ? ' disabled' : ''}>${ICON.left}</button>
      ${bigRing(d)}
      <button class="day-nav" data-day="1" aria-label="Tag danach"${date >= idx.today ? ' disabled' : ''}>${ICON.right}</button>
    </div>
    <div class="two">${loadRing(d)}${sleepRing(d)}</div>
    ${hintHtml(d)}
    <button class="goal" data-open="ziel"><span class="grow">Tagesziel<span class="sub">${esc(goalText(d))}</span></span><span class="num${d.goal ? '' : ' na'}">${d.goal ? `${nf1.format(d.goal[0])} bis ${nf1.format(d.goal[1])}` : '–'}</span></button>
    <div class="vals">${valueRows(d)}</div>
    ${d.acts.length ? `<div class="sec-h">Aktivitäten<span class="end">Belastung</span></div><div class="rows">${d.acts.map((a) => actRow(a)).join('')}</div>` : ''}`;
}

function emptyHtml() {
  if (syncing) return `<div class="empty"><h2>Der erste Abgleich läuft</h2><p>Die letzten vier Wochen kommen zuerst, danach der Verlauf. Du kannst die App jederzeit schließen, der nächste Abgleich macht dort weiter.</p></div>`;
  if (garmin.ready() || wahoo.ready()) return `<div class="empty"><h2>Noch keine Daten</h2><p>${esc(syncErr() || 'Starte den Abgleich, dann füllt sich diese Seite.')}</p><button class="btn btn-primary btn-block" data-do="sync">Abgleichen</button><button class="btn btn-block" data-nav="set">Einstellungen</button></div>`;
  return `<div class="empty"><h2>Noch keine Daten</h2><p>Erholung und Schlaf kommen von Garmin. Belastung kommt von Garmin, Wahoo oder aus FIT-Dateien.</p>
    <button class="btn btn-primary btn-block" data-do="garmin">Garmin verbinden</button>
    <button class="btn btn-block" data-do="wahoo">Wahoo verbinden</button>
    <button class="btn btn-block" data-do="import">Dateien importieren</button>
    <button class="btn btn-block" data-do="restore">Backup laden</button></div>`;
}

const ringBtn = (cls, key, label, svg, inner) => `<button class="ring ${cls}" data-open="${key}" aria-label="${esc(label)}. So wird das berechnet">${svg}<span class="ring-in">${inner}</span></button>`;

function bigRing(d) {
  const e = d.e;
  const svg = Charts.ring({ size: 224, r: 102, w: 13, v: e ? e.v : 0, cuts: [33.5, 66.5], gap: 1.1, cls: e ? 'r-' + e.zone : '' });
  if (e) return ringBtn('big', 'erholung', `Erholung ${e.v} Prozent, ${WORD[e.zone]}${e.noHrv ? ', ohne HRV' : ''}`, svg, `<span class="num">${countNum(e.v)}<small>%</small></span><span class="cap">Erholung <b class="st-${e.zone}">${WORD[e.zone]}</b></span>${e.noHrv ? '<span class="sub">ohne HRV</span>' : ''}`);
  if (d.wait) return ringBtn('big', 'erholung', `Erholung: Basis wird aufgebaut, noch ${plural(d.wait, 'Nacht', 'Nächte')}`, svg, `<span class="num word">Noch ${plural(d.wait, 'Nacht', 'Nächte')}</span><span class="cap">Basis wird aufgebaut</span>`);
  return ringBtn('big', 'erholung', 'Erholung, kein Wert', svg, '<span class="num na">–</span><span class="cap">Erholung</span>');
}
function loadRing(d) {
  const ok = fin(d.B);
  const svg = Charts.ring({ size: 160, r: 64, w: 10, v: ok ? (d.B / 21) * 100 : 0, cls: 'r-load', goal: d.goal && d.goal.map((v) => (v / 21) * 100), goalR: 76, goalCls: d.e ? 'st-' + d.e.zone : '' });
  return ringBtn('mid', 'belastung', ok ? `Belastung ${nf1.format(d.B)} von 21` : 'Belastung, kein Wert', svg, `<span class="num${ok ? '' : ' na'}">${ok ? countNum(d.B, true) : '–'}</span><span class="cap">Belastung</span>${ok && d.onlyActs ? '<span class="sub">nur Aktivitäten</span>' : ''}`);
}
function sleepRing(d) {
  const ok = fin(d.perf);
  return ringBtn('mid', 'schlaf', ok ? `Schlaf ${nf0.format(d.perf)} Prozent vom Bedarf` : 'Schlaf, kein Wert', Charts.ring({ size: 160, r: 64, w: 10, v: ok ? d.perf : 0, cls: 'r-sleep' }),
    `<span class="num${ok ? '' : ' na'}">${ok ? `${countNum(d.perf)}<small>%</small>` : '–'}</span><span class="cap">Schlaf</span>`);
}

function hintHtml(d) {
  const hint = (t, go, l) => `<div class="hint"><span class="grow">${esc(t)}</span>${go ? `<button class="link" ${go}>${esc(l)}</button>` : ''}</div>`;
  const nights = Object.keys(db.days).length > 0;
  if (!fin(d.max) && d.acts.length) return hint('Für die Belastung fehlt deine maximale Herzfrequenz.', 'data-set="hfmax"', 'Eintragen');
  if (!nights) return hint('Erholung und Schlaf brauchen Garmin.', garmin.ready() ? '' : 'data-do="garmin"', 'Verbinden');
  if (!curDay && d.date < idx.today) return hint('Die letzte Nacht ist noch nicht da. Das ist dein letzter vollständiger Tag.', `data-goto="${idx.today}"`, 'Heute');
  if (d.min) return '';
  return hint(d.date === idx.today ? 'Garmin hat die letzte Nacht noch nicht geliefert.' : 'Für diese Nacht hat Garmin keinen Schlaf.');
}

function goalText(d) {
  if (!d.goal) return d.wait ? 'Kommt mit der Erholung' : 'Braucht eine Erholung';
  const B = d.B || 0, [a, b] = d.goal, cur = d.date === idx.today;
  if (a - B >= 0.05) return cur ? `Noch ${nf1.format(a - B)} bis zum Bereich` : `${nf1.format(a - B)} unter dem Bereich`;
  if (B - b >= 0.05) return `${nf1.format(B - b)} über dem Bereich`;
  return cur ? 'Du liegst im Bereich' : 'Im Bereich';
}

/** Basis einer Größe als Mitte ihres üblichen Bereichs. */
const baseOf = (d, k) => { const b = d.bands[k]; return b ? (k === 'hv' ? Math.sqrt(b[0] * b[1]) : (b[0] + b[1]) / 2) : null; };
function valueRows(d) {
  const x = d.raw || {};
  const row = (key, name, val, base) => `<button class="vrow" data-open="${key}"><span>${name}</span><span class="num${val == null ? ' na' : ''}">${val == null ? '–' : esc(val)}</span><span class="base">${esc(base)}</span></button>`;
  const bh = baseOf(d, 'hv'), br = baseOf(d, 'rh');
  return row('hrv', 'HRV', x.hv ? nf0.format(x.hv) : null, bh ? `Basis ${nf0.format(bh)} ms` : 'Basis folgt')
    + row('ruhe', 'Ruhepuls', x.rh ? nf0.format(x.rh) : null, br ? `Basis ${nf0.format(br)}` : 'Basis folgt')
    + row('schlaf', 'Geschlafen', d.min ? hm(d.min) : null, `Bedarf ${hm(d.need.sum)} h`);
}

/** Zeile einer Aktivität: {g Gruppe, l Rechnung, B Belastung}. */
function actRow(a, withDay) {
  const L = a.g.lead, from = new Set(a.g.m.map((x) => x.br || x.id[0])).size;
  const sub = [withDay ? `${fWd(a.g.date).replace('.', '')} ${+a.g.date.slice(8)}.` : fTime(a.g.t), SPORTS[L.ty], dur(L.mv), L.di ? km(L.di) : '', from > 1 ? `${from} Quellen` : ''].filter(Boolean).join(', ');
  return `<button class="row" data-act="${esc(L.id)}"><span class="grow"><span class="t">${esc(L.nm || SPORTS[L.ty])}</span><span class="sub">${esc(sub)}</span></span><span class="end num${fin(a.B) ? '' : ' na'}">${fin(a.B) ? nf1.format(a.B) : '–'}</span></button>`;
}

/* ── 8. „So wird das berechnet" ─────────────────────────────── */
/** Rechnung als Liste: [Posten, Erklärung, Zahl, 'sum']. Alles Text. */
const calc = (rows) => `<div class="calc">${rows.filter(Boolean).map(([a, sub, v, cls]) => `<div${cls ? ` class="${cls}"` : ''}><span>${esc(a)}${sub ? `<small>${esc(sub)}</small>` : ''}</span><span class="num">${esc(v)}</span></div>`).join('')}</div>`;
const bigN = (v, unit, sub, cls) => `<div class="big-n"><span class="num">${esc(v)}${unit ? `<small>${esc(unit)}</small>` : ''}</span><span class="sub${cls ? ' ' + cls : ''}">${esc(sub)}</span></div>`;
const note = (t) => `<p class="note">${esc(t)}</p>`;
const head = (t) => `<div class="sec-h">${esc(t)}</div>`;

const OPEN = { erholung: openErholung, belastung: openBelastung, schlaf: openSchlaf, ziel: openZiel, hrv: (d) => openBase(d, 'hv'), ruhe: (d) => openBase(d, 'rh') };
const closeOnly = (title, html) => openSheet(title, html, null, null, 'Schließen');

function openErholung(d) {
  const e = d.e, title = `Erholung, ${fDayM(d.date)}`;
  if (!e) {
    const why = d.wait ? `Die Erholung vergleicht jede Nacht mit deiner eigenen Basis. Dafür braucht sie mindestens ${Core.K.MIN_N} gemessene Nächte aus den 30 Tagen davor, bisher sind es ${d.nights}.`
      : d.min ? 'Für diese Nacht fehlen HRV und Ruhepuls. Aus dem Schlaf allein entsteht kein Wert.' : 'Für diesen Tag hat Garmin keine Nacht geliefert.';
    closeOnly(title, `<p class="dlg-t">${esc(why)}</p>`);
    return;
  }
  const NAME = { hrv: 'HRV', rhr: 'Ruhepuls', sleep: 'Schlaf' };
  const inp = (q) => (q.k === 'hrv' ? `${nf0.format(q.v)} ms, Basis ${nf0.format(q.base)} ms` : q.k === 'rhr' ? `${nf0.format(q.v)}, Basis ${nf1.format(q.base)}` : `${nf0.format(q.v)} % vom Bedarf`);
  const rr = e.rr;
  closeOnly(title, bigN(e.v, '%', WORD[e.zone], 'st-' + e.zone)
    + calc([...e.parts.map((q) => [NAME[q.k], `${inp(q)}: ${nf1.format(q.p)} Punkte × ${nf0.format(q.w * 100)} %`, nf1.format(q.p * q.w)]),
      rr && ['Atemfrequenz', `${nf0.format(rr.v)}, Basis ${nf1.format(rr.base)}`, rr.cut ? '−' + nf1.format(rr.cut) : 'kein Abzug'],
      ['Erholung', '', `${e.v} %`, 'sum']])
    + (e.noHrv ? '<div class="hint warn">Ohne HRV gerechnet. Ruhepuls und Schlaf teilen sich ihr Gewicht, der Wert ist gröber.</div>' : '')
    + note(`Verglichen wird mit ${e.n} Nächten aus den 30 Tagen davor. Eine ganz normale Nacht gibt 60 Punkte, eine deutlich bessere 87, eine deutlich schlechtere 25.`)
    + note('Hoch ab 67 %, mittel ab 34 %, darunter niedrig. Die Formel ist eine eigene Näherung und kein medizinischer Wert.'));
}

const FROM_MAX = { own: 'eigener Wert', garmin: 'Garmin-Profil', measured: 'höchster Tageswert aus 12 Monaten', age: 'aus dem Alter geschätzt', none: 'fehlt' };
const FROM_REST = { base: 'Mittel der 30 Tage davor', garmin: 'Garmin-Profil', day: 'Wert des Tages', guess: 'angenommen' };
const HOW = { curve: 'Pulskurve', zones: 'Zeit in Zonen', avg: 'Durchschnittspuls' };

function openBelastung(d) {
  const title = `Belastung, ${fDayM(d.date)}`;
  if (!fin(d.max)) {
    closeOnly(title, '<p class="dlg-t">Für die Belastung fehlt deine maximale Herzfrequenz. Trag sie oder dein Geburtsjahr in den Einstellungen ein.</p><button class="btn btn-primary btn-block" data-nav="set">Einstellungen</button>');
    return;
  }
  const r = (q) => nf1.format(Core.rate(q, d.p.c)), noHr = d.acts.filter((a) => !a.l).length;
  closeOnly(title, bigN(fin(d.B) ? nf1.format(d.B) : '–', '', 'von 21')
    + calc([...d.acts.filter((a) => a.l).map((a) => [a.g.lead.nm, `${dur(a.g.lead.mv)}, ${HOW[a.l.how]}`, nf1.format(a.l.T)]),
      d.daily && ['Alltag', `${nf0.format(d.daily.min)} min ab 30 % der Pulsreserve`, nf1.format(d.daily.T)],
      ['Punkte', '', nf1.format(d.T), 'sum']])
    + (d.onlyActs ? '<div class="hint">Nur Aktivitäten: Der Puls über den Tag liegt für dieses Datum nicht vor.</div>' : '')
    + (noHr ? `<div class="hint">${plural(noHr, 'Aktivität', 'Aktivitäten')} ohne Puls, deshalb ohne eigenen Wert.</div>` : '')
    + head('Eingangswerte')
    + calc([['Ruhepuls', FROM_REST[d.restFrom], nf1.format(d.rest)], ['Maximale Herzfrequenz', FROM_MAX[idx.max.from], nf0.format(d.max)]])
    + note(`Jede Minute zählt nach der Pulsreserve, also dem Bereich zwischen Ruhepuls und Maximum. Bei der Hälfte der Reserve gibt sie ${r(0.5)} Punkte, bei 80 % schon ${r(0.8)}.`)
    + note(`Die Skala ist logarithmisch: Belastung = 21 × ln(1 + Punkte / ${Core.K.S_A}) / ln(1 + ${Core.K.S_T} / ${Core.K.S_A}). Deshalb addieren sich die Punkte, nicht die Belastungswerte.`));
}

function openSchlaf(d) {
  const title = `Schlaf, ${fDayM(d.date)}`, x = d.raw || {}, n = d.need;
  const FROM = { own: 'eigener Wert', garmin: 'von Garmin', std: 'Vorgabe' };
  const need = [['Basis', FROM[n.from], hm(n.base)],
    ['Zuschlag', n.before > Core.K.PLUS_FROM ? `Belastung am Vortag ${nf1.format(n.before)}` : `erst ab Belastung ${Core.K.PLUS_FROM}, am Vortag ${nf1.format(n.before)}`, '+' + hm(n.plus)],
    ['Ausgleich', `ein Viertel der Schlafschuld von ${hm(n.debt)} h`, '+' + hm(n.pay)]];
  const next = d.date === autoDay() && idx.tonight ? head('Kommende Nacht') + calc([['Bedarf', 'nach der Belastung bis jetzt', hm(idx.tonight.sum) + ' h']]) : '';
  if (!d.min) {
    closeOnly(title, `<p class="dlg-t">Garmin hat für diese Nacht keinen Schlaf geliefert.</p>${head('Bedarf')}${calc([...need, ['Bedarf', '', hm(n.sum) + ' h', 'sum']])}${next}`);
    return;
  }
  const PH = [['deep', 'Tief', 0], ['rem', 'REM', 2], ['light', 'Leicht', 1], ['awake', 'Wach', 3]], tot = Core.sum(x.sl);
  closeOnly(title, bigN(nf0.format(d.perf), '%', `${hm(d.min)} von ${hm(n.sum)} h`)
    + `<div class="phases" aria-hidden="true">${PH.map(([c, , i]) => (x.sl[i] ? `<i class="p-${c}" style="width:${(100 * x.sl[i]) / tot}%"></i>` : '')).join('')}</div>`
    + `<div class="legend">${PH.map(([c, l, i]) => `<span><i class="p-${c}"></i>${l}<br><b class="num">${hm(x.sl[i])}</b></span>`).join('')}</div>`
    + head('So wird das berechnet')
    + calc([...need, ['Bedarf', '', hm(n.sum) + ' h', 'sum'], ['Geschlafen', 'tief, leicht und REM', hm(d.min) + ' h'], ['Schlafleistung', 'geschlafen / Bedarf, höchstens 100 %', nf0.format(d.perf) + ' %']])
    + head('Diese Nacht')
    + calc([x.bw && ['Zeiten', '', `${clock(x.bw[0])} bis ${clock(x.bw[1])}`],
      d.reg ? ['Konstanz', `Zeiten streuen um ${nf0.format(d.reg.sd)} min über ${d.reg.n} Nächte`, d.reg.v + ' %'] : ['Konstanz', `ab ${Core.K.REG_MIN} Nächten in einer Woche`, '–'],
      x.rr && ['Atemfrequenz', 'Atemzüge je Minute', nf0.format(x.rr)],
      x.np && ['Nickerchen', 'mindert die Schlafschuld', hm(x.np) + ' h']])
    + next
    + note('Die Nacht zählt zum Aufwachtag. Eine Nacht unter dem Bedarf baut Schlafschuld auf, jede weitere Nacht lässt ein Viertel davon verfallen.'));
}

function openZiel(d) {
  const title = `Tagesziel, ${fDayM(d.date)}`;
  if (!d.goal) { closeOnly(title, '<p class="dlg-t">Das Tagesziel folgt aus der Erholung. Ohne Erholungswert gibt es keins.</p>'); return; }
  const K = Core.K, [a, b] = d.goal, mid = K.GOAL_BASE + d.e.v / K.GOAL_DIV, T = Core.toPoints(a) - (d.T || 0);
  // Wie lange noch? Bei zwei Pulswerten, damit man wählen kann
  const way = (q) => { const hr = Math.round((d.p.rest + q * (d.p.max - d.p.rest)) / 5) * 5; return `${nf0.format(Math.ceil(T / Core.rate(Core.reserve(hr, d.p), d.p.c)))} min bei Puls ${hr}`; };
  closeOnly(title, bigN(`${nf1.format(a)} bis ${nf1.format(b)}`, '', goalText(d))
    + calc([['Erholung', WORD[d.e.zone], `${d.e.v} %`], ['Mitte', `${K.GOAL_BASE} + Erholung / ${K.GOAL_DIV}`, nf1.format(mid)], ['Bereich', `${K.GOAL_W} nach unten und oben`, `${nf1.format(a)} bis ${nf1.format(b)}`], ['Belastung bisher', d.onlyActs ? 'nur Aktivitäten' : 'mit Alltag', fin(d.B) ? nf1.format(d.B) : '–']])
    + (d.date === idx.today && T > 0 && fin(d.max) ? note(`Bis zum Bereich fehlen etwa ${way(0.6)} oder ${way(0.8)}.`) : '')
    + note('Gut erholt verträgt der Körper mehr, schlecht erholt weniger. Das Ziel ist ein Vorschlag, kein Trainingsplan.'));
}

/** HRV oder Ruhepuls gegen die eigene Basis, mit den 30 Tagen davor. */
function openBase(d, k) {
  const H = k === 'hv', name = H ? 'HRV' : 'Ruhepuls', unit = H ? ' ms' : '', v = (d.raw || {})[k], band = d.bands[k], q = d.e && d.e.parts.find((p) => p.k === (H ? 'hrv' : 'rhr'));
  const days = Array.from({ length: 30 }, (_, i) => Core.addDays(d.date, i - 29)), get = (s) => { const y = idx.days[s]; return y && y.raw ? y.raw[k] : null; };
  const vals = days.map((s) => (fin(get(s)) ? get(s) : null)), bd = (i) => days.map((s) => { const y = idx.days[s]; return y && y.bands[k] ? y.bands[k][i] : null; });
  const svg = Charts.line({ vals, lo: bd(0), hi: bd(1), labels: days.map(fDM), fmt: (x) => nf0.format(x), alt: `${name} der letzten 30 Tage` });
  closeOnly(`${name}, ${fDayM(d.date)}`, bigN(fin(v) ? nf0.format(v) : '–', H ? 'ms' : '', band ? `Basis ${(H ? nf0 : nf1).format(baseOf(d, k))}${unit}` : 'Basis folgt')
    + chartBox(svg, (i) => (fin(vals[i]) ? `<b>${nf0.format(vals[i])}${unit}</b>${esc(fDayS(days[i]))}` : null), 'Der Streifen ist dein üblicher Bereich', 's')
    + head('So wird das berechnet')
    + calc([band && ['Üblicher Bereich', 'Mittel ± Streuung der 30 Tage davor', `${nf0.format(band[0])} bis ${nf0.format(band[1])}${unit}`],
      q && ['Abweichung', H ? 'auf der ln-Skala, in Streuungen' : 'in Streuungen, niedriger ist besser', (q.z < 0 ? '−' : '+') + nf1.format(Math.abs(q.z))],
      q && ['Punkte', '100 / (1 + exp(−1,5 × Abweichung − 0,4))', nf1.format(q.p)]])
    + note(H ? 'Die HRV schwankt stark von Nacht zu Nacht. Aussagekräftig ist der Vergleich mit deiner eigenen Basis, nicht mit anderen Menschen.' : 'Ein Ruhepuls deutlich über der Basis kann auf Belastung, wenig Schlaf oder einen Infekt hindeuten.'));
}

/* ── 9. Verlauf ─────────────────────────────────────────────── */
const dirText = (diff, f, up, down, n) => `${f(Math.abs(diff))} ${diff > 0 ? up : down} als in den ${n} Tagen davor`;

function renderVerlauf() {
  const el = $('#view-verlauf'), n = range;
  const tabs = seg('range', [[7, '7 Tage'], [30, '30 Tage'], [90, '90 Tage']], n);
  if (!idx.first) { el.innerHTML = tabs + '<div class="empty"><p>Der Verlauf entsteht, sobald Daten da sind.</p></div>'; return; }
  const days = Array.from({ length: n }, (_, i) => Core.addDays(idx.today, i - n + 1)), labels = days.map(n === 7 ? fWd : fDM);
  const D = (s) => idx.days[s] || null, col = (f, off) => days.map((s) => { const x = D(off ? Core.addDays(s, -n) : s), v = x ? f(x) : null; return fin(v) ? v : null; });
  const avg = (a) => { const v = a.filter(fin); return v.length >= Math.max(2, n / 5) ? Core.mean(v) : null; };
  const done = (a) => a.slice(0, -1);                    // die Belastung von heute wächst noch und zählt in keinem Mittel
  /** Ein Abschnitt: Titel, Mittel, Diagramm, Vergleich mit dem Zeitraum davor. */
  const part = (o) => {
    const full = o.open ? done : (a) => a, vals = col(o.f), m = avg(full(vals)), c = o.cmp ? avg(full(col(o.cmp))) : m, p = avg(col(o.cmp || o.f, true));
    const cmp = fin(c) && fin(p) ? (o.pre || '') + (Math.abs(c - p) < o.tiny ? `${o.pre ? 'fast' : 'Fast'} gleich wie in den ${n} Tagen davor` : dirText(c - p, o.diff, o.up, o.down, n)) : '';
    return `<div class="sec-h">${o.name}<span class="end">${fin(m) ? `Mittel ${esc(o.val(m))}` : ''}</span></div>`
      + chartBox(o.draw(vals), (i) => { const x = D(days[i]); return fin(vals[i]) ? `<b>${esc(o.val(vals[i]))}</b>${esc(o.more ? o.more(x) + ', ' : '')}${esc(fDayS(days[i]))}` : `${esc(fDayS(days[i]))}: kein Wert`; }, esc(cmp || 'Antippen zum Ablesen'));
  };
  const band = (k, i) => days.map((s) => { const x = D(s); return x && x.bands[k] ? x.bands[k][i] : null; });
  // Alltagspuls gibt es nicht für jeden Tag. Verglichen wird nur, was in beiden Zeiträumen gemessen ist
  const share = (off) => { const l = (off ? days.map((s) => Core.addDays(s, -n)) : done(days)).map(D).filter((x) => x && fin(x.B)); return l.filter((x) => x.daily).length / (l.length || 1); };
  const acts = Math.min(share(false), share(true)) < 0.9 ? { cmp: (x) => x.BA, pre: 'Aktivitäten: ' } : {};
  el.innerHTML = tabs
    + part({ name: 'Erholung', f: (x) => (x.e ? x.e.v : null), val: (v) => nf0.format(v) + ' %', diff: (v) => `${nf0.format(v)} Punkte`, up: 'höher', down: 'niedriger', tiny: 1, more: (x) => WORD[x.e.zone] + (x.e.noHrv ? ', ohne HRV' : ''),
      draw: (vals) => Charts.bars({ vals, labels, max: 100, ticks: [0, 34, 67, 100], st: vals.map((v) => (fin(v) ? 'b-' + Core.zoneOf(v) : '')), alt: `Erholung der letzten ${n} Tage` }) })
    + part(Object.assign(acts, { name: 'Belastung', open: true, f: (x) => x.B, val: (v) => nf1.format(v), diff: (v) => nf1.format(v), up: 'höher', down: 'niedriger', tiny: 0.2, more: (x) => (x.onlyActs ? 'nur Aktivitäten' : 'mit Alltag'),
      draw: (vals) => Charts.bars({ vals, labels, cls: 'c-load', max: 21, ticks: [0, 7, 14, 21], st: days.map((s) => (s === idx.today ? 'b-open' : '')), alt: `Belastung der letzten ${n} Tage` }) }))
    + part({ name: 'Schlaf', f: (x) => x.min, val: (v) => hm(v) + ' h', diff: (v) => `${nf0.format(v)} min`, up: 'länger', down: 'kürzer', tiny: 3, more: (x) => `${nf0.format(x.perf)} % von ${hm(x.need.sum)} h`,
      draw: (vals) => Charts.bars({ vals, labels, cls: 'c-sleep', need: days.map((s, i) => (fin(vals[i]) ? D(s).need.sum : null)), ticks: [0, 240, 480], fmt: (v) => nf0.format(v / 60) + ' h', alt: `Schlaf der letzten ${n} Tage mit Bedarf` }) })
    + part({ name: 'HRV', f: (x) => (x.raw ? x.raw.hv : null), val: (v) => nf0.format(v) + ' ms', diff: (v) => `${nf0.format(v)} ms`, up: 'höher', down: 'niedriger', tiny: 1,
      draw: (vals) => Charts.line({ vals, labels, lo: band('hv', 0), hi: band('hv', 1), dots: n < 90, fmt: (v) => nf0.format(v), alt: `HRV der letzten ${n} Tage mit üblichem Bereich` }) })
    + part({ name: 'Ruhepuls', f: (x) => (x.raw ? x.raw.rh : null), val: (v) => nf0.format(v), diff: (v) => (Math.round(v) === 1 ? '1 Schlag' : `${nf0.format(v)} Schläge`), up: 'höher', down: 'niedriger', tiny: 0.6,
      draw: (vals) => Charts.line({ vals, labels, lo: band('rh', 0), hi: band('rh', 1), dots: n < 90, fmt: (v) => nf0.format(v), alt: `Ruhepuls der letzten ${n} Tage mit üblichem Bereich` }) })
    + relateHtml();
}

/** Belastung heute gegen Erholung morgen, immer über 90 Tage: In kürzeren
    Zeiträumen sind es zu wenige Paare. */
function relateHtml() {
  const { pts, whole } = Core.nextDay(idx, Core.addDays(idx.today, -90), idx.today), r = Core.relate(pts), title = '<div class="sec-h">Belastung heute, Erholung morgen<span class="end">90 Tage</span></div>';
  if (r.word === 'few') return title + note(`Dafür braucht es 14 Paare aus Belastung und Erholung am Tag danach, bisher sind es ${r.n}.`);
  const svg = Charts.scatter({ pts, cls: 'c-load', x: [0, 21, [0, 7, 14, 21]], y: [0, 100, [0, 34, 67, 100]], xl: 'Belastung, nach oben die Erholung am Tag danach', alt: 'Punktwolke: Belastung eines Tages und Erholung am nächsten' });
  const T = { none: 'Kein erkennbarer Zusammenhang.', weak: 'Ein schwacher Zusammenhang:', mid: 'Ein mittlerer Zusammenhang:', strong: 'Ein starker Zusammenhang:' };
  const dir = r.word === 'none' ? '' : r.r < 0 ? ' Nach mehr Belastung ist die Erholung am nächsten Tag eher niedriger.' : ' Nach mehr Belastung ist die Erholung am nächsten Tag eher höher.';
  return title + `<div class="chart">${svg}</div>` + note(`${T[r.word]}${dir} ${r.n} Paare, Rangkorrelation ${(r.r < 0 ? '−' : '') + nf2.format(Math.abs(r.r))}.${whole ? '' : ' Gezählt sind hier nur Aktivitäten, weil der Alltagspuls noch für viele Tage fehlt.'}`);
}

/* ── 10. Aktivitäten und Detail ─────────────────────────────── */
/** Rechnung zu einer Gruppe. Sie steht am Tag, weil Ruhepuls und HFmax von
    ihm abhängen. */
const calcOf = (g) => { const d = idx.days[g.date]; return (d && d.acts.find((a) => a.g === g)) || { g, l: null, T: null, B: null }; };

function renderAkt() {
  const el = $('#view-akt'), all = idx.groups;
  if (!all.length) {
    el.innerHTML = '<div class="empty"><h2>Noch keine Aktivitäten</h2><p>Sie kommen mit dem Abgleich von Garmin und Wahoo oder aus FIT-Dateien.</p><button class="btn btn-primary btn-block" data-do="import">Dateien importieren</button></div>';
    return;
  }
  let h = '', month = '';
  for (const g of all.slice(0, listMax)) {
    const m = g.date.slice(0, 7);
    if (m !== month) { h += `${month ? '</div>' : ''}<div class="sec-h">${esc(fMonth(g.date))}<span class="end">${month ? '' : 'Belastung'}</span></div><div class="rows">`; month = m; }
    h += actRow(calcOf(g), true);
  }
  el.innerHTML = h + '</div>' + (all.length > listMax ? `<button class="btn btn-block" style="margin-top:var(--s2)" data-do="more">Ältere anzeigen</button>` : '');
}

/** Kurven einer Aktivität: aus dem Zwischenspeicher, sonst aus der Quelle. */
async function loadStreams(a) {
  const st = await files.get('act:' + a.id);
  if (st) return st;
  const src = a.id[0] === 'g' ? garmin : a.id[0] === 'w' ? wahoo : null;
  if (!src) throw new Error('Die Kurven dieser Datei liegen nicht mehr im Zwischenspeicher. Importiere sie neu.');
  if (!src.ready()) throw new Error(`Ohne Verbindung zu ${SRC_NAME[a.id[0]]} lassen sich die Kurven nicht laden.`);
  const r = await src.curve(a);
  save(); env.paint();
  return r;
}

let openId = null;                    // Aktivität im offenen Sheet
const loaded = new Map();             // geladene Kurven dieser Sitzung

function openAct(id, keepScroll) {
  const g = idx.groups.find((x) => x.m.some((a) => a.id === id));
  if (!g) { closeSheet(); return; }
  if (!keepScroll) g.m.forEach((a) => { if ((loaded.get(a.id) || {}).err) loaded.delete(a.id); });   // neu geöffnet, neuer Versuch
  const { l, B } = calcOf(g), d = idx.days[g.date], L = g.lead, P = g.m.find((a) => a.pw > 0), top = keepScroll ? $('#sheetBody').scrollTop : 0;
  const hrFrom = g.hr ? SRC_NAME[g.hr.id[0]] : '';
  let h = `${L.nm && L.nm !== SPORTS[L.ty] ? `<h2 class="name">${esc(L.nm)}</h2>` : ''}<p class="note q" style="margin:0 0 var(--s1)">${esc(`${fDay(g.date)}, ${fTime(L.t)} bis ${fTime(L.t + L.el)} Uhr`)}</p>`
    + bigN(fin(B) ? nf1.format(B) : '–', '', fin(B) ? `Belastung aus ${{ curve: 'der Pulskurve', zones: 'der Zeit in Zonen', avg: 'dem Durchschnittspuls' }[l.how]}` : 'Belastung: ohne Puls kein Wert')
    + `<div id="curves">${curvesHtml(g, d)}</div>`;
  if (l) h += head('Zeit in Zonen') + zonesHtml(l, d.p)
    + note(`Das sind ${nf1.format(l.T)} Punkte mit Ruhepuls ${nf0.format(d.rest)} und HFmax ${nf0.format(d.max)}, also Belastung ${nf1.format(B)}. Puls von ${hrFrom}.${l.cover < 0.9 ? ` Der Puls deckt nur ${nf0.format(l.cover * 100)} % der Zeit ab.` : ''}`);
  if (P) h += head('Leistung') + calc([['Durchschnitt', '', nf0.format(P.pw) + ' W'], P.np && ['NP', 'gewichtete Leistung', nf0.format(P.np) + ' W'], P.ts && ['TSS', 'aus der Aufzeichnung', nf0.format(P.ts)], P.kj && ['Arbeit', '', nf0.format(P.kj) + ' kJ']]);
  h += head(g.m.length > 1 ? 'Beide Quellen' : 'Werte') + sourcesHtml(g);
  if (g.m.length > 1) h += note(`Die Aufzeichnungen überschneiden sich zu mehr als der Hälfte und gelten als eine Aktivität. Es führt ${SRC_NAME[L.id[0]]}, die Belastung zählt einmal.`);
  const F = g.m.filter((a) => a.id[0] === 'f');
  if (F.length) h += `<button class="btn btn-danger btn-block" style="margin-top:var(--s3)" id="actDel">Importierte Datei entfernen</button>`;
  closeOnly(SPORTS[L.ty], h);
  $('#sheetBody').scrollTop = top;
  openId = id;
  if (F.length) $('#actDel').onclick = () => askSheet('Datei entfernen?', 'Die Aktivität verschwindet aus der App. Aus Garmin oder Wahoo wird nichts gelöscht.', 'Entfernen', async () => {
    const ids = new Set(F.map((a) => a.id)), dates = new Set(F.flatMap((a) => [Core.berlin(a.t).date, Core.berlin(a.t + a.el).date]));
    db.acts = db.acts.filter((a) => !ids.has(a.id));
    F.forEach((a) => files.del('act:' + a.id));
    await touchDays(dates);
    save(); closeSheet(); env.paint(); toast('Entfernt');
  }, () => openAct(id), true);

  // Kurven nachladen und danach neu zeichnen, weil die Belastung genauer wird
  const need = [...new Set([g.hr, P].filter(Boolean))].filter((a) => !loaded.has(a.id));
  if (need.length) Promise.all(need.map((a) => loadStreams(a).then((s) => loaded.set(a.id, s), (e) => loaded.set(a.id, { err: e.message })))).then(() => { if (openId === id) openAct(id, true); });
}

function curvesHtml(g, d) {
  const P = g.m.find((a) => a.pw > 0), out = [];
  const one = (a, key, name, unit, opt) => {
    const st = loaded.get(a.id);
    if (!st) return note('Kurve wird geladen');
    if (st.err) return `<div class="hint">${esc(st.err)}</div>`;
    if (!st[key]) return '';
    const last = st.t[st.t.length - 1], step = [5, 10, 15, 20, 30, 60, 120, 240].find((m) => last / 60 / m <= 5) || 480;
    const xt = [];
    for (let m = 0; m * 60 <= last; m += step) { const i = st.t.findIndex((v) => v >= m * 60); if (i >= 0) xt.push([Math.max(i, 4), m ? hm(m) : '0']); }
    const svg = Charts.line(Object.assign({ vals: st[key], xt, fmt: (v) => nf0.format(v), alt: `${name} über die Zeit` }, opt));
    return `<div class="sec-h">${name}</div>` + chartBox(svg, (i) => (fin(st[key][i]) ? `<b>${nf0.format(st[key][i])}${unit}</b>nach ${esc(st.t[i] < 3600 ? nf0.format(st.t[i] / 60) + ' min' : hm(st.t[i] / 60) + ' h')}` : null), 'Antippen zum Ablesen', 's');
  };
  if (g.hr) out.push(one(g.hr, 'hr', 'Puls', '', { cls: 'c-load', ticks: d && fin(d.max) ? Core.zonesOf(d.p) : undefined }));
  if (P && !(P !== g.hr && loaded.get(P.id) && loaded.get(P.id).err)) out.push(one(P, 'pwr', 'Leistung', ' W', {}));
  return [...new Set(out)].join('');                       // derselbe Grund steht nur einmal da
}

/** Zeit je Zone, oben die härteste. Die Balken zeigen den Anteil. */
function zonesHtml(l, p) {
  const z = Core.zonesOf(p), tot = Core.sum(l.sec) || 1, max = Math.max(...l.sec) || 1;
  const name = (i) => (i === 0 ? `unter ${z[0]}` : i === 5 ? `ab ${z[4]}` : `${z[i - 1]} bis ${z[i] - 1}`);
  return [5, 4, 3, 2, 1, 0].map((i) => `<div class="zone" title="${nf0.format((100 * l.sec[i]) / tot)} %"><span class="lbl">${i ? `Z${i}, ` : ''}${esc(name(i))}</span><span class="zbar"><i class="z${i}" style="width:${(100 * l.sec[i]) / max}%"></i></span><span class="num">${l.sec[i] ? dur(l.sec[i]) : '–'}</span></div>`).join('');
}

/** Werte aller Aufzeichnungen nebeneinander. */
function sourcesHtml(g) {
  const name = (a) => (a.id[0] === 'f' ? (a.br ? `${SRC_NAME[a.br]}-Datei` : 'Datei') : SRC_NAME[a.id[0]]);
  const ROWS = [['Start', (a) => fTime(a.t)], ['Trainingszeit', (a) => dur(a.mv)], ['Strecke', (a) => a.di && km(a.di)], ['Anstieg', (a) => a.up && nf0.format(a.up) + ' m'], ['Puls im Mittel', (a) => a.hr], ['Puls höchstens', (a) => a.hx],
    ['Leistung', (a) => a.pw && a.pw + ' W'], ['NP', (a) => a.np && a.np + ' W'], ['TSS', (a) => a.ts], ['Trittfrequenz', (a) => a.cd && a.cd + (Core.isRide(a) ? ' /min' : '')], ['Energie', (a) => a.kc && nf0.format(a.kc) + ' kcal']];
  const body = ROWS.map(([l, f]) => { const v = g.m.map(f); return v.some((x) => x) ? `<tr><th scope="row">${l}</th>${v.map((x) => `<td>${x ? esc(x) : '–'}</td>`).join('')}</tr>` : ''; }).join('');
  return `<table class="src"><thead><tr><th></th>${g.m.map((a) => `<th scope="col">${esc(name(a))}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table>`;
}

/* ── 11. Einstellungen, Quellen, Import, Backup ─────────────── */
const row = (key, t, sub, end, cls) => `<button class="row" data-set="${key}"><span class="grow"><span class="t">${esc(t)}</span>${sub ? `<span class="sub wrap${cls ? ' ' + cls : ''}">${esc(sub)}</span>` : ''}</span>${end ? `<span class="end">${esc(end)}</span>` : ''}${ICON.chev}</button>`;

function garminState() {
  const s = db.sync.g;
  if (!garmin.ready()) return ['Nicht verbunden', ''];
  if (s.err) return [s.err, 'err'];
  return [s.last ? `Stand ${ago(s.last)}${s.from ? `, Verlauf ab ${fMonS(s.from)}` : ''}` : 'Verbunden, noch nicht abgeglichen', ''];
}
function wahooState() {
  const s = db.sync.w, n = db.acts.filter((a) => a.id[0] === 'w').length;
  if (!wahoo.ready()) return [s.err || 'Nicht verbunden', s.err ? 'err' : ''];
  if (s.err) return [s.err, 'err'];
  if (s.wait * 1000 > Date.now()) return [`Import pausiert, weiter um ${fTime(s.wait)} Uhr`, ''];
  return [s.last ? `Stand ${ago(s.last)}, ${plural(n, 'Training', 'Trainings')}` : 'Verbunden, noch nicht abgeglichen', ''];
}

function renderSet() {
  const p = db.prof, g = garminState(), w = wahooState(), m = idx.max;
  const last = db.lastBackup ? fDate(isoDay(db.lastBackup)) : 'noch nie';
  $('#view-set').innerHTML = `<div class="sec-h">Quellen</div><div class="rows">
      ${row('garmin', 'Garmin', g[0], '', g[1])}${row('wahoo', 'Wahoo', w[0], '', w[1])}${row('import', 'Dateien importieren', 'FIT und ZIP, auch mehrere auf einmal')}</div>
    <div class="sec-h">Person</div><div class="rows">
      ${row('born', 'Geburtsjahr', '', p.born || 'offen')}
      ${row('sex', 'Geschlecht', 'bestimmt die Konstanten der Belastung', { m: 'männlich', w: 'weiblich' }[p.sex] || 'offen')}
      ${row('hfmax', 'Maximale Herzfrequenz', FROM_MAX[m.from], m.v ? nf0.format(m.v) : 'offen')}
      ${row('need', 'Basis-Schlafbedarf', p.need ? 'eigener Wert' : 'von Garmin, sonst 8 Stunden', p.need ? hm(p.need) + ' h' : 'automatisch')}</div>
    <div class="sec-h">Abgleich</div>
    <div class="lbl">Verlauf holen</div>${seg('hist', [[90, '90 Tage'], [365, '1 Jahr'], [730, '2 Jahre']], db.set.hist)}
    <div class="rows"><div class="row"><span class="grow"><span class="t">Beim Öffnen abgleichen</span><span class="sub wrap">wenn der letzte Abgleich über eine Stunde her ist</span></span><button class="switch" role="switch" aria-checked="${db.set.auto}" aria-label="Beim Öffnen abgleichen" data-do="auto"></button></div></div>
    <div class="sec-h">Darstellung</div>${seg('theme', Object.keys(THEMES).map((k) => [k, THEMES[k].label]), db.theme)}
    <div class="sec-h">Backup</div>
    <p class="note" style="margin:0 0 var(--s2)">Deine Daten liegen nur auf diesem Gerät. „Browserdaten löschen“ entfernt sie ohne Vorwarnung. Das Backup enthält keine Schlüssel und keine Anmeldung. Letztes Backup: ${esc(last)}.</p>
    <button class="btn btn-block" data-do="export">Backup speichern</button>
    <button class="btn btn-block" data-do="restore">Backup laden</button>
    <div class="sec-h">App</div>
    <button class="btn btn-block${installEvt ? '' : ' hidden'}" id="btnInstall" data-do="install">App installieren</button>
    <button class="btn btn-block" data-do="update">Nach Update suchen</button>
    <button class="btn btn-danger btn-block" data-do="wipe">Alle Daten löschen</button>
    <p class="note q">Version ${esc(APP_VERSION)}. Erholung, Belastung und Schlafbedarf sind eigene Näherungen. Tippe auf einen Wert, dann siehst du die Rechnung.</p>`;
}

const SET = {
  garmin: openGarmin, wahoo: openWahoo, import: () => pickFiles(),
  born: () => askText('Geburtsjahr', 'Jahr', { value: db.prof.born, numeric: true, hint: 'Nur nötig, wenn weder dein Garmin-Profil noch Messwerte eine maximale Herzfrequenz liefern.' }, (v) => setProf('born', v, 1900, new Date().getFullYear())),
  hfmax: () => askText('Maximale Herzfrequenz', 'Schläge je Minute', { value: db.prof.hfMax, numeric: true, hint: 'Leer lassen für automatisch: Garmin-Profil, dann höchster Tageswert aus 12 Monaten, dann Schätzung aus dem Alter.' }, (v) => setProf('hfMax', v, 120, 240)),
  need: () => askText('Basis-Schlafbedarf', 'Stunden', { value: db.prof.need ? nf2.format(db.prof.need / 60).replace(/,?0+$/, '') : '', numeric: true, hint: 'Leer lassen für automatisch. Zuschlag und Ausgleich kommen jede Nacht dazu.' }, (v) => setProf('need', v.includes(':') ? v : numIn(v) == null ? '' : String(Math.round(numIn(v) * 60)), 240, 720)),
  sex() {
    openSheet('Geschlecht', `<p class="dlg-t">Die Punkte je Minute steigen bei Frauen etwas anders mit dem Puls als bei Männern. Ohne Angabe rechnet die App mit den Werten für Männer.</p>${seg('sex', [['m', 'männlich'], ['w', 'weiblich'], ['', 'keine Angabe']], db.prof.sex || '')}`, null, null, 'Schließen');
  },
};
function setProf(k, v, lo, hi) {
  const t = String(v).trim(), h = t.match(/^(\d{1,2}):(\d{2})$/), n = t === '' ? null : h ? +h[1] * 60 + +h[2] : numIn(t);
  if (t !== '' && (n == null || n < lo || n > hi)) { toast(k === 'need' ? 'Bitte 4 bis 12 Stunden eintragen' : `Bitte eine Zahl von ${lo} bis ${hi} eintragen`); return; }
  db.prof[k] = n == null ? null : Math.round(n);
  save(); closeSheet(); env.paint(); toast('Gespeichert');
}

function openGarmin() {
  const s = db.sync.g, st = garminState(), gaps = garmin.gaps(), has = !!garmin.key();
  openSheet('Garmin', `${garmin.ready() ? `<div class="state">${st[1] ? `<div class="hint err">${esc(st[0])}</div>` : ''}${calc([
      ['Letzter Abgleich', '', s.last ? ago(s.last) : 'noch keiner'], s.from && ['Verlauf ab', s.from > Core.addDays(Core.today(), 1 - db.set.hist) && !s.floor ? 'ältere Tage folgen' : '', fDate(s.from)],
      gaps && ['Lücken', 'der nächste Abgleich holt sie nach', nf0.format(gaps)]])}</div>` : ''}
    <label>Proxy-Adresse<input type="url" id="g_proxy" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://garmin-proxy.NAME.workers.dev" value="${esc(db.set.proxy)}"></label>
    <label>API-Schlüssel<input type="password" id="g_key" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="${has ? 'gespeichert, leer lassen zum Behalten' : 'von connect.garmin.com'}"></label>
    <button class="btn btn-block" id="g_take">Schlüssel aus Garmin-PWA übernehmen</button>
    <button class="btn btn-block" id="g_ping">Proxy prüfen</button>
    ${has ? '<button class="btn btn-danger btn-block" id="g_off">Garmin trennen</button>' : ''}
    ${note('Der Schlüssel bleibt auf diesem Gerät und steht nie im Backup. Die Proxy-Adresse ist dieselbe wie in der Garmin-PWA.')}`, () => saveGarmin(), 'Verbinden');
  openId = 'garmin';
  const proxyIn = () => { const u = $('#g_proxy').value.trim().replace(/\/+$/, ''); if (!/^https?:\/\/[^\s/]+/.test(u)) { toast('Die Proxy-Adresse beginnt mit https://'); return null; } return u; };
  const saveGarmin = () => {
    const u = proxyIn(), k = $('#g_key').value.trim();
    if (!u) return;
    if (!k && !garmin.key()) { toast('Der API-Schlüssel fehlt'); return; }
    db.set.proxy = u; s.err = null;
    if (k) garmin.setKey(k);
    save(); closeSheet(); render(); sync(true, 'g');
  };
  // Einzige Stelle, an der diese App einen fremden Schlüssel liest, und nur auf Tippen (DECISIONS.md)
  $('#g_take').onclick = () => { const k = store.get('garmin.key'); if (!k) { toast('In der Garmin-PWA ist auf diesem Gerät kein Schlüssel'); return; } $('#g_key').value = k; toast('Schlüssel eingesetzt, jetzt verbinden'); };
  $('#g_ping').onclick = async () => {
    const u = proxyIn(), old = db.set.proxy;
    if (!u) return;
    db.set.proxy = u;
    try { await garmin.ping(); toast('Der Proxy antwortet'); } catch (e) { toast(e.message); } finally { db.set.proxy = old; }
  };
  if (has) $('#g_off').onclick = () => askSheet('Garmin trennen?', 'Der Schlüssel wird gelöscht. Die geholten Daten bleiben.', 'Trennen', () => { garmin.setKey(''); s.err = null; save(); closeSheet(); render(); toast('Garmin getrennt'); }, openGarmin, true);
}

function openWahoo() {
  const s = db.sync.w, on = wahoo.ready(), st = wahooState(), n = db.acts.filter((a) => a.id[0] === 'w').length;
  if (on) {
    const left = s.todo.length, open = (s.page > 0 || left > 0) && s.total;
    closeOnly('Wahoo', `${st[1] || s.wait * 1000 > Date.now() ? `<div class="hint${st[1] ? ' err' : ''}">${esc(st[0])}</div>` : ''}${s.warn ? `<div class="hint warn">${esc(s.warn)} Die Belastung kommt dann aus dem Durchschnittspuls.</div>` : ''}
      ${open ? `<div class="meter" style="margin-top:var(--s2)"><i style="width:${Math.min(100, (100 * n) / s.total)}%"></i></div>` : ''}
      ${calc([['Letzter Abgleich', '', s.last ? ago(s.last) : 'noch keiner'], ['Trainings', s.total ? `Wahoo kennt ${nf0.format(s.total)}, geholt wird der eingestellte Zeitraum` : '', nf0.format(n)], ['Erster Import', s.page ? `weiter bei Seite ${s.page}` : left ? `${plural(left, 'Training kommt', 'Trainings kommen')} noch einzeln` : '', s.page || left ? 'läuft' : 'fertig']])}
      ${note('Wahoo erlaubt 25 Anfragen in 5 Minuten, 100 je Stunde und 250 am Tag. Ist die Grenze erreicht, macht der Import von selbst weiter, solange die App offen ist, sonst beim nächsten Öffnen.')}
      <button class="btn btn-danger btn-block" style="margin-top:var(--s3)" id="w_off">Wahoo trennen</button>`);
    openId = 'wahoo';
    $('#w_off').onclick = () => askSheet('Wahoo trennen?', 'Die App widerruft den Zugriff bei Wahoo und löscht die Anmeldung. Die geholten Trainings bleiben.', 'Trennen', async () => {
      closeSheet(); toast('Wird getrennt');
      const ok = await wahoo.disconnect();
      render();
      if (ok) toast('Wahoo getrennt'); else infoSheet('Wahoo getrennt', 'Die Anmeldung ist auf diesem Gerät gelöscht. Der Widerruf kam bei Wahoo nicht an. Entferne die App dort in deinem Konto, dann ist der Zugriff sicher beendet.');
    }, openWahoo, true);
    return;
  }
  closeOnly('Wahoo', `${s.err ? `<div class="state"><div class="hint err">${esc(s.err)}</div></div>` : ''}
    <label>Client-ID<input type="text" id="w_id" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="aus developers.wahooligan.com" value="${esc(db.set.wahooId)}"></label>
    <button class="btn btn-primary btn-block" id="w_in">Bei Wahoo anmelden</button>
    ${note('Im Portal steht „Confidential“ auf Nein und als Redirect-URI:')}<p class="note" style="margin-top:0;overflow-wrap:anywhere"><b>${esc(env.redirect)}</b></p>
    <div class="sec-h">Code von Hand</div>
    ${note('Landest du nach der Anmeldung im Browser statt in der App, kopiere dort die ganze Adresse und füge sie hier ein.')}
    <label style="margin-top:var(--s2)">Adresse oder Code<input type="text" id="w_code" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
    <button class="btn btn-block" id="w_go">Code übernehmen</button>`);
  openId = 'wahoo';
  $('#w_in').onclick = async () => {
    const id = $('#w_id').value.trim();
    if (!id) { toast('Die Client-ID fehlt'); return; }
    db.set.wahooId = id; save();
    try { location.assign(await wahoo.login()); } catch (e) { toast(e.message); }
  };
  $('#w_go').onclick = () => finishWahoo($('#w_code').value, openWahoo);
}

async function finishWahoo(text, back) {
  try {
    await wahoo.finish(text);
    closeSheet(); render(); toast('Wahoo verbunden');
    if (syncing) return;                                 // der laufende Abgleich ist Garmin, Wahoo folgt beim nächsten
    sync(false, 'w');
  } catch (e) { infoSheet('Anmeldung nicht abgeschlossen', e.message, back); }
}

/** Rückleitung von Wahoo: Code aus der Adresse nehmen und sie sofort säubern. */
function takeReturn() {
  const q = new URLSearchParams(location.search), code = q.get('code');
  if (!code && !q.get('error')) return null;
  history.replaceState(null, '', location.pathname);
  return () => {
    if (!code) { infoSheet('Wahoo', 'Die Anmeldung wurde abgebrochen.', openWahoo); return; }
    if (wahoo.pending()) { finishWahoo(code, openWahoo); return; }
    // In einem anderen Browser begonnen: Der passende Verifier liegt dort
    openSheet('Code für Tagesform', `<p class="dlg-t">Diese Anmeldung hat in einer anderen App oder einem anderen Browser begonnen. Kopiere den Code und füge ihn dort ein: Einstellungen, Wahoo, Code von Hand.</p><label>Code<input type="text" id="r_code" readonly value="${esc(code)}"></label><button class="btn btn-primary btn-block" id="r_copy">Code kopieren</button>`, null, null, 'Schließen');
    $('#r_copy').onclick = async () => { try { await navigator.clipboard.writeText(code); toast('Kopiert'); } catch (e) { $('#r_code').select(); toast('Bitte von Hand kopieren'); } };
  };
}

/* Dateiauswahl ohne accept: Android kennt .fit nicht und blendet solche
   Dateien sonst aus. */
function pick(multiple, fn) {
  const i = document.createElement('input');
  i.type = 'file'; i.multiple = multiple; i.className = 'hidden';
  i.onchange = () => { const l = [...i.files]; i.remove(); if (l.length) fn(l); };
  i.oncancel = () => i.remove();
  document.body.appendChild(i);
  i.click();
}
const pickFiles = () => pick(true, importFiles);

/** FIT- und ZIP-Dateien einlesen, der Reihe nach, damit auch ein großer
    Export nicht den Speicher füllt. */
async function importFiles(list) {
  if (syncing) { toast('Erst den laufenden Abgleich abwarten'); return; }
  syncing = true; stopAsked = false;
  let fresh = 0, known = 0, other = 0;
  const acts = [], errs = [], have = new Set(db.acts.map((a) => a.id));
  try {
    for (const f of list) {
      say(`Import, ${f.name}`);
      let r;
      try { r = await Fit.collect(await f.arrayBuffer(), f.name); } catch (e) { errs.push(`${f.name}: ${e.message}`); continue; }
      if (!r.fits.length) { errs.push(`${f.name}: keine FIT-Datei`); continue; }
      other += r.skipped;
      for (let i = 0; i < r.fits.length; i++) {
        env.check();
        if (i % 20 === 19) { say(`Import, Datei ${i + 1} von ${r.fits.length}`); await sleep(0); }
        try {
          const fit = Fit.parse(r.fits[i].data), kind = fit.file && fit.file.type;
          const parts = kind == null || kind === 4 ? Core.splitFit(fit) : [];      // 4 = Aktivität, anderes sind z. B. Tagesprotokolle
          let hit = false;
          for (const p of parts) {
            const a = Core.mapFit(p);
            if (!a) continue;
            hit = true;
            if (have.has(a.id)) known++; else { fresh++; have.add(a.id); }
            acts.push(a);
            const st = Fit.streams(p, 400);
            if (st) { await files.put('act:' + a.id, st); loaded.delete(a.id); }
          }
          if (!hit) other++;
        } catch (e) { if (e.stopped) throw e; other++; }
      }
    }
  } catch (e) { if (!e.stopped) errs.push(e.message); } finally {
    await touchDays(Core.mergeActs(db, acts));
    syncing = false; stopAsked = false; syncMsg = '';
    save(); env.paint(); syncUi();
  }
  const merged = idx.groups.filter((g) => g.m.length > 1 && g.m.some((a) => acts.some((x) => x.id === a.id))).length;
  infoSheet(fresh || known ? 'Import fertig' : 'Nichts importiert', [
    fresh ? `${plural(fresh, 'Aktivität', 'Aktivitäten')} neu.` : '', known ? `${nf0.format(known)} schon vorhanden.` : '',
    merged ? `${plural(merged, 'gehört', 'gehören')} zu einer Aktivität aus einer anderen Quelle.` : '',
    other ? `${plural(other, 'Datei', 'Dateien')} ohne Aktivität übersprungen.` : '', ...errs.slice(0, 5)].filter(Boolean).join('\n'));
}

function exportBackup() {
  db.lastBackup = new Date().toISOString();
  save();
  /* Der Datensatz wandert unverändert in die Datei, `meta` steht nur als
     Kopfzeile davor. Geheimnisse liegen in eigenen Schlüsseln und kommen nie
     hier hinein. */
  const payload = Object.assign({ meta: { app: 'Tagesform', appVersion: APP_VERSION, format: db.v, exported: db.lastBackup } }, db);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: 'application/json' }));
  a.download = `tagesform-${Core.today()}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  render(); toast('Backup gespeichert');
}

async function importBackup(file) {
  let d;
  try { d = JSON.parse(await file.text()); } catch (e) { infoSheet('Backup nicht geladen', 'Die Datei ist nicht lesbar.'); return; }
  if (!d || typeof d !== 'object' || !d.days || !Array.isArray(d.acts) || !(d.meta && d.meta.app === 'Tagesform')) { infoSheet('Backup nicht geladen', 'Die Datei ist kein Backup dieser App.'); return; }
  if (syncing) { toast('Erst den laufenden Abgleich abwarten'); return; }
  const n = normalize(d), from = d.meta.exported && !isNaN(Date.parse(d.meta.exported)) ? ` vom ${fDate(isoDay(d.meta.exported))}` : '';
  askSheet('Backup laden?', `Das Backup${from} enthält ${plural(Object.keys(n.days).length, 'Tag', 'Tage')} und ${plural(n.acts.length, 'Aktivität', 'Aktivitäten')}. Deine jetzigen Daten werden ersetzt.`, 'Laden', () => {
    // Der Garmin-Schlüssel geht an die Proxy-Adresse. Eine Datei darf sie deshalb nie austauschen
    if (db.set.proxy) n.set.proxy = db.set.proxy;
    db = n;
    applyTheme(db.theme);
    save(); closeSheet(); env.paint(); toast('Backup geladen');
  });
}

function wipe() {
  askSheet('Alle Daten löschen?', 'Tageswerte, Aktivitäten, Schlüssel und Anmeldungen dieser App verschwinden von diesem Gerät. Garmin, Wahoo und die Garmin-PWA bleiben unberührt.', 'Löschen', async () => {
    if (syncing) { toast('Erst den laufenden Abgleich anhalten'); return; }
    if (wahoo.ready()) await wahoo.disconnect();
    [KEY, Garmin.KEY_ID, Garmin.TOKEN_ID, Wahoo.TOKEN_ID, Wahoo.LOGIN_ID, Wahoo.CALLS_ID].forEach(store.del);
    await files.clear();
    loaded.clear();
    const t = db.theme;
    db = blank();
    applyTheme(t); save(); closeSheet(); reindex(); nav('heute'); toast('Gelöscht');
  }, null, true);
}

/* ── 12. Sheet und Dialoge ──────────────────────────────────── */
let sheetSaveFn = null;

function openSheet(title, html, saveFn, saveLabel, cancelLabel) {
  armBack();                              // Zurück soll das Sheet schließen, nicht die App
  openId = null;
  for (const k of readers.keys()) if (k[0] === 's' && !html.includes(`data-cid="${k}"`)) readers.delete(k);
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  $('#sheetCancel').onclick = closeSheet; // ggf. überschriebenes Abbrechen zurücksetzen
  $('#sheetCancel').textContent = cancelLabel || 'Abbrechen';
  sheetSaveFn = saveFn || null;
  const btn = $('#sheetSave');
  btn.classList.toggle('hidden', !saveFn);
  btn.textContent = saveLabel || 'Sichern';
  $('#sheet').classList.remove('hidden');
  $('#scrim').classList.remove('hidden');
  $('#sheetBody').scrollTop = 0;
}

function closeSheet() {
  $('#sheet').classList.add('hidden');
  $('#scrim').classList.add('hidden');
  sheetSaveFn = null; openId = null;
  for (const k of readers.keys()) if (k[0] === 's') readers.delete(k);
}
const sheetOpen = () => !$('#sheet').classList.contains('hidden');

/** Nach einem Abgleich: offene Zustandsanzeige von Wahoo erneuern. Formulare
    bleiben, wie sie sind, sonst ginge eine Eingabe verloren. */
function refreshSheet() { if (sheetOpen() && openId === 'wahoo' && wahoo.ready()) openWahoo(); }

/* Ersatz für confirm() / prompt() / alert(): installierte Web-Apps
   unterdrücken die nativen Dialoge je nach Gerät kommentarlos (Regel 1).
   `back` führt zurück zum vorherigen Sheet statt alles zuzuklappen. */
function askSheet(title, text, okLabel, onOk, back, danger) {
  openSheet(title, `<p class="dlg-t">${esc(text)}</p>
    <button class="btn ${danger ? 'btn-danger' : 'btn-primary'} btn-block" id="dlgOk">${esc(okLabel)}</button>
    <button class="btn btn-block" id="dlgNo">Abbrechen</button>`, null);
  const zurueck = () => (back ? back() : closeSheet());
  $('#dlgOk').onclick = onOk;
  $('#dlgNo').onclick = zurueck;
  $('#sheetCancel').onclick = zurueck;
}

function infoSheet(title, text, back) {
  openSheet(title, `<p class="dlg-t">${esc(text)}</p><button class="btn btn-primary btn-block" id="dlgOk">Verstanden</button>`, null, null, 'Schließen');
  const zurueck = () => (back ? back() : closeSheet());
  $('#dlgOk').onclick = zurueck;
  $('#sheetCancel').onclick = zurueck;
}

/** Einzeiliger Texteingabe-Dialog. `opts`: {value, numeric, hint} */
function askText(title, label, opts, onOk) {
  openSheet(title, `<label>${esc(label)}<input id="dlg_in" type="text" ${opts.numeric ? 'inputmode="decimal"' : ''} autocomplete="off" value="${esc(opts.value == null ? '' : opts.value)}"></label>${opts.hint ? note(opts.hint) : ''}`, () => onOk($('#dlg_in').value), 'Sichern');
  const inp = $('#dlg_in');
  inp.focus(); inp.select();
  inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); sheetSaveFn && sheetSaveFn(); } };
}

/* ── 13. Zurück-Taste ───────────────────────────────────────────
   Ohne Zutun beendet ein einziger Druck auf Zurück die installierte App.
   Deshalb liegt ein zusätzlicher Verlaufseintrag („Wächter") über der App:
   Zurück landet bei uns statt beim System. Der Druck schließt der Reihe
   nach, was offen ist (Sheet, anderer Tab, anderer Tag), und baut den Wächter
   wieder auf. Zusammenspiel ist fummelig und erprobt: nur mit Bedacht ändern. */
let guardUp = false;

function pushGuard() {
  if (guardUp) return;
  guardUp = true;
  try { history.pushState({ g: 1 }, ''); } catch (e) { guardUp = false; }
}
/** Vor allem, was die Zurück-Taste abfangen soll: Sheet öffnen, Seite wechseln. */
function armBack() { pushGuard(); }

/** Zurück auf Heute: Hinweis statt Dialog. JavaScript kann die installierte App
    nicht schließen, nur die Zurückgeste selbst. Deshalb bleibt der Wächter hier
    unten, und der nächste Zurück-Druck schließt die App. Tippt man stattdessen
    in die App, steht der Wächter wieder. */
function leaveHint() {
  if (window.__dashboard) return;
  toast('Zum Verlassen nochmal zurück wischen');
  document.addEventListener('pointerdown', pushGuard, { once: true });
}

function wireBack() {
  pushGuard();
  window.addEventListener('popstate', () => {
    guardUp = false;
    // Über den Abbrechen-Knopf, nicht closeSheet: verschachtelte Sheets haben
    // dort ihren Rückweg zum vorherigen Sheet hinterlegt.
    if (sheetOpen()) { $('#sheetCancel').click(); pushGuard(); return; }
    if (view !== 'heute' || curDay) { nav('heute'); pushGuard(); return; }
    leaveHint();
  });
}

/* ── 14. Updates, Installieren ──────────────────────────────── */
/** Welche APP_VERSION liegt im Offline-Cache? Das ist die Fassung, die beim
    nächsten Laden ausgeliefert wird, nicht zwingend die laufende. */
async function cachedVersion() {
  if (!('caches' in window)) return null;
  for (const k of await caches.keys()) {
    if (!k.startsWith('health-')) continue;       // Caches der anderen Apps auf der Domain
    const c = await caches.open(k);
    const res = (await c.match('./app.js')) || (await c.match('app.js'));
    if (!res) continue;
    const m = (await res.text()).match(/APP_VERSION\s*=\s*'([^']+)'/);
    if (m) return m[1];
  }
  return null;
}

/** Lädt neu, wenn im Cache eine andere Fassung liegt als die laufende. Die
    Sperre in sessionStorage verhindert eine Endlosschleife. */
let reloading = false;
async function applyIfNewer(announce) {
  if (reloading) return false;
  const cv = await cachedVersion();
  if (!cv || cv === APP_VERSION) return false;
  if (sessionStorage.getItem('health.reload') === cv) return false;     // schon versucht
  if (sheetOpen() || syncing) { toast(`Version ${cv} bereit: App neu starten`); return true; }
  reloading = true;
  sessionStorage.setItem('health.reload', cv);
  if (announce) toast(`Version ${cv} wird geladen`);
  setTimeout(() => location.reload(), announce ? 700 : 0);
  return true;
}

function wireUpdates() {
  if (!('serviceWorker' in navigator)) return;
  /* Auf 'controllerchange' ist kein Verlass: aktualisiert sich dieselbe
     Registrierung, bleibt das Ereignis aus. Verlässlich ist der
     Zustandswechsel des neuen Workers auf 'activated'. */
  const watch = (w) => {
    if (!w) return;
    if (w.state === 'activated') { applyIfNewer(false); return; }
    w.addEventListener('statechange', () => { if (w.state === 'activated') applyIfNewer(false); });
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => applyIfNewer(false));
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      watch(reg.installing); watch(reg.waiting);
      reg.addEventListener('updatefound', () => watch(reg.installing));
      navigator.serviceWorker.ready.then(() => applyIfNewer(false));
      setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
    }).catch(() => {});
  });
}

/** Knopf „Nach Update suchen". Findet reg.update() eine neue Fassung,
    übernimmt der Wächter aus wireUpdates() das Neuladen. */
async function checkUpdate() {
  if (!('serviceWorker' in navigator)) { toast('Updates werden hier nicht unterstützt'); return; }
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) {
      await reg.update();
      if (reg.installing || reg.waiting) { toast('Update wird geladen'); return; }
    }
  } catch (e) { /* offline: dann gilt der vorhandene Cache */ }
  if (!(await applyIfNewer(true))) toast(`Version ${APP_VERSION} ist aktuell`);
}

/* Eigener Installieren-Knopf statt Chrome-Menü: Chrome 154 bis 157 meldet dort
   „bereits installiert", sobald irgendeine andere App auf derselben Domain
   installiert ist (crbug.com/568841400). beforeinstallprompt prüft pro App. */
let installEvt = null;
function syncInstall() { const b = $('#btnInstall'); if (b) b.classList.toggle('hidden', !installEvt); }
function wireInstall() {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; syncInstall(); });
  window.addEventListener('appinstalled', () => { installEvt = null; syncInstall(); toast('Tagesform ist installiert'); });
}
async function installApp() {
  const e = installEvt;
  if (!e) return;
  installEvt = null;                // prompt() geht nur einmal pro Ereignis
  syncInstall();
  e.prompt();
  await e.userChoice.catch(() => {});
}

/* ── 15. Diagramme ablesen, Verdrahten, Start ───────────────── */
/** Diagramm mit Ablesezeile. reader(i) liefert HTML für Punkt i oder null.
    `initial` ist fertiges HTML. scope 's' für Diagramme im Sheet. */
function chartBox(svg, reader, initial, scope) {
  const id = (scope || 'v') + (++rid);
  readers.set(id, reader);
  return `<div class="chart" data-cid="${id}"><div class="readout">${initial || ''}</div>${svg}</div>`;
}

function onChartPointer(e) {
  const svg = e.target.closest && e.target.closest('.chart svg[data-n]');
  if (!svg) return;
  const box = svg.closest('.chart'), fn = readers.get(box.dataset.cid);
  if (!fn) return;
  const r = svg.getBoundingClientRect(), x = ((e.clientX - r.left) / r.width) * svg.viewBox.baseVal.width;
  const n = +svg.dataset.n, x0 = +svg.dataset.x0, x1 = +svg.dataset.x1;
  const i = Math.max(0, Math.min(n - 1, Math.floor(((x - x0) / (x1 - x0)) * n))), html = fn(i);
  if (html == null) return;
  box.querySelector('.readout').innerHTML = html;
  const c = svg.querySelector('.cursor'), cx = x0 + ((x1 - x0) * (i + 0.5)) / n;
  c.setAttribute('x1', cx); c.setAttribute('x2', cx);
  c.classList.remove('hidden');
}

/** Auswahl aus 2 bis 4 festen Optionen. */
const seg = (name, opts, cur) => `<div class="seg">${opts.map(([v, l]) =>
  `<button data-seg="${esc(name)}" data-v="${esc(v)}" class="${String(v) === String(cur) ? 'on' : ''}" aria-pressed="${String(v) === String(cur)}">${esc(l)}</button>`).join('')}</div>`;

function onSeg(name, v) {
  if (name === 'range') { range = +v; animNext = true; render(); return; }
  if (name === 'theme') { applyTheme(v); save(); render(); return; }
  if (name === 'sex') { db.prof.sex = v || null; save(); env.paint(); SET.sex(); return; }
  if (name === 'hist') {
    const more = +v > db.set.hist;
    db.set.hist = +v;
    if (more) db.sync.w.page = 1;               // Wahoo geht die Liste noch einmal weiter zurück
    save(); render();
    if (more && (garmin.ready() || wahoo.ready()) && !syncing) toast('Der nächste Abgleich holt den längeren Verlauf');
  }
}

const DO = {
  sync: () => sync(true), garmin: openGarmin, wahoo: openWahoo, import: pickFiles, restore: () => pick(false, (l) => importBackup(l[0])),
  export: exportBackup, install: installApp, update: checkUpdate, wipe,
  auto: () => { db.set.auto = !db.set.auto; save(); render(); }, more: () => { listMax += 60; render(); },
};

/** Klicks per Delegation am body, nicht einzeln pro gerenderter Zeile. */
function wire() {
  document.body.addEventListener('click', (e) => {
    const hit = (sel) => e.target.closest(sel);
    let b;
    if ((b = hit('[data-nav]'))) { if (sheetOpen()) closeSheet(); nav(b.dataset.nav); } else if ((b = hit('[data-seg]'))) onSeg(b.dataset.seg, b.dataset.v);
    else if ((b = hit('[data-do]'))) DO[b.dataset.do]();
    else if ((b = hit('[data-set]'))) SET[b.dataset.set]();
    else if ((b = hit('[data-act]'))) openAct(b.dataset.act);
    else if ((b = hit('[data-open]'))) OPEN[b.dataset.open](idx.days[shownDay()]);
    else if ((b = hit('[data-goto]'))) goDay(b.dataset.goto);
    else if ((b = hit('[data-day]'))) goDay(Core.addDays(shownDay(), +b.dataset.day));
  });
  document.addEventListener('pointerdown', onChartPointer);
  document.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') onChartPointer(e); });
  $('#btnSync').onclick = () => sync(true);
  $('#sheetCancel').onclick = closeSheet;
  $('#scrim').onclick = () => $('#sheetCancel').click();   // wie Abbrechen, mit Rückweg verschachtelter Sheets
  $('#sheetSave').onclick = () => sheetSaveFn && sheetSaveFn();

  // Tab und installierte App teilen sich den Speicher: Änderungen des anderen Fensters übernehmen
  window.addEventListener('storage', (e) => {
    if (syncing) return;
    if (e.key === KEY) { load(); document.documentElement.dataset.theme = db.theme; render(); }
    if (e.key === Wahoo.TOKEN_ID && e.newValue && !e.oldValue) { render(); if (openId === 'wahoo') openWahoo(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (idx.today !== Core.today()) reindex();             // über Mitternacht offen geblieben
    render(); maybeAutoSync();
  });
  setInterval(() => { if (!document.hidden) syncUi(); }, 60000);
}
function goDay(d) { curDay = d; armBack(); animNext = true; render(); window.scrollTo(0, 0); }

const back = takeReturn();            // vor dem Wächter der Zurück-Taste, sonst bliebe der Code im Verlauf
load();
applyTheme(db.theme);
wire();
wireBack();
nav(restoreViewState());
if (back) back(); else maybeAutoSync();
planWahoo();

/* Bittet den Browser, den Speicher nicht bei Platzmangel wegzuräumen. */
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

wireUpdates();
wireInstall();
