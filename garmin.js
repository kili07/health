'use strict';
/* ═══════════════════════════════════════════════════════════════
   Tagesform: Garmin (Personal API über den eigenen Worker)

   Übernommen aus der Garmin-PWA: Token-Tausch, Wiederholungen bei 526 und
   502 bis 504, Bremse bei 429, Lückenliste, Verlauf rückwärts in Blöcken.
   Neu: Puls über den Tag und die FIT-Dateien der neuesten Aktivitäten.

   Kein DOM. Alles Äußere kommt über `env` herein, deshalb läuft die Datei in
   tests/garmin-test.js auch in Node:
     db()              aktueller Datensatz
     save(), paint()   speichern, neu rechnen und zeichnen
     say(text)         Fortschritt anzeigen
     check()           wirft, wenn der Nutzer angehalten hat
     store             get/set/del für Geheimnisse (eigene Schlüssel)
     files             get/put für den Zwischenspeicher
     touch(tage)       Alltagspuls dieser Tage neu rechnen
     curve(a, fit)     gelesene FIT-Datei in eine Aktivität übernehmen
     now(), sleep(ms), fetch
   ═══════════════════════════════════════════════════════════════ */

const Garmin = (() => {

const KEY_ID = 'health.garmin.key', TOKEN_ID = 'health.garmin.token';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';

/* Hinter dem Worker antwortet Garmin auf die meisten Anfragen mit 526, direkt
   nie. Jeder Versuch gelingt unabhängig vom vorigen, also gleich noch einmal.
   Nach 25 Versuchen scheitert noch etwa 1 % der Anfragen, die holt der
   nächste Abgleich nach. */
const FLAKY_TRIES = 25;
const flaky = (s) => s === 502 || s === 503 || s === 504 || (s >= 520 && s <= 530);

const BLOCK = 93;                     // Verlauf rückwärts in Vierteljahres-Blöcken
const ACT_PAGE = 99;                  // Höchstwert der Aktivitätssuche
const GAP_TRIES = 5;                  // so oft wird eine Lücke nachgeholt, dann nicht mehr
const TAIL = 3;                       // die letzten Tage ändern sich noch
const FIRST = 28;                     // Tage beim ersten Abruf
const DETAIL_BACK = 90;               // Alltagspuls und FIT nur für den Zeitraum, den der Verlauf zeigt
const PULSE_BATCH = 8;                // Tage mit Alltagspuls je Abgleich, eine Anfrage je Tag
const FIT_BATCH = 3;                  // FIT-Dateien je Abgleich

function err(kind, msg, status) { const e = new Error(msg); e.kind = kind; e.status = status; return e; }
/* Diese Fehler brechen den Abgleich ab, der nächste macht dort weiter. Alles
   andere trifft nur eine Quelle und einen Zeitraum und wird eine Lücke. */
const FATAL = ['net', 'key', 'nokey', 'noproxy', 'proxy', 'auth', 'rate', 'token', 'path'];
const fatal = (e) => !!e.stopped || FATAL.includes(e.kind);

/** Kurzer Fingerabdruck: Ein gespeicherter Token gilt nur für den Schlüssel,
    mit dem er geholt wurde. */
function fingerprint(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

const mon = new Intl.DateTimeFormat('de-DE', { timeZone: 'UTC', month: 'short', year: 'numeric' });
const monOf = (d) => mon.format(new Date(d + 'T12:00:00Z'));
const span = (a, b) => (a.slice(0, 7) === b.slice(0, 7) ? monOf(a) : `${monOf(a)} bis ${monOf(b)}`);
const maxOf = (a, b) => (a > b ? a : b);

function create(env) {
  const S = () => env.db().sync.g;
  const proxy = () => env.db().set.proxy.trim().replace(/\/+$/, '');
  const key = () => (env.store.get(KEY_ID) || '').trim();
  const ready = () => !!(proxy() && key());
  const oldest = (t) => Core.addDays(t, -(env.db().set.hist - 1));

  function setKey(k) {
    if (k) env.store.set(KEY_ID, k.trim()); else env.store.del(KEY_ID);
    env.store.del(TOKEN_ID);
  }

  /* ── Anfragen ── */
  async function raw(url, init, timeout) {
    const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), timeout || 45000);
    try {
      return await env.fetch(url, Object.assign({ signal: ctl.signal, cache: 'no-store' }, init));
    } catch (e) {
      if (env.offline && env.offline()) throw err('net', 'Keine Internetverbindung.');
      if (e && e.name === 'AbortError') throw err('net', 'Keine Antwort vom Proxy (Zeitüberschreitung).');
      throw err('net', 'Der Proxy ist nicht erreichbar. Stimmt die Adresse in den Einstellungen?');
    } finally { clearTimeout(tm); }
  }
  /** Bis zu FLAKY_TRIES Versuche. `before(n)` läuft vor jedem weiteren und
      darf abbrechen. */
  async function steady(url, init, timeout, before) {
    for (let n = 1; ; n++) {
      const res = await raw(url, init, timeout);
      if (!flaky(res.status) || n >= FLAKY_TRIES) return res;
      try { if (res.body && res.body.cancel) res.body.cancel(); } catch (e) { /* egal */ }
      await env.sleep(300);
      if (before) before(n + 1);
    }
  }
  async function httpError(res, isToken) {
    let body = '';
    try { body = await res.text(); } catch (e) { /* egal */ }
    try { const j = JSON.parse(body); if (j && j.proxy) return err('proxy', j.message, res.status); } catch (e) { /* kein JSON */ }
    const s = res.status;
    if (isToken && (s === 400 || s === 401 || s === 403)) return err('key', 'Garmin lehnt den API-Schlüssel ab. Er ist abgelaufen oder unvollständig. Auf connect.garmin.com lässt sich ein neuer erzeugen.', s);
    if (s === 401) return err('auth', 'Garmin hat die Anmeldung abgelehnt (401).', s);
    if (s === 403) return err('forbidden', 'Garmin verweigert den Zugriff auf diese Daten (403).', s);
    if (s === 404) return err('missing', 'Garmin kennt diese Daten nicht (404).', s);
    if (s === 429) return err('rate', 'Garmin bremst wegen zu vieler Anfragen. In ein paar Minuten geht es weiter.', s);
    if (flaky(s)) return err('path', `Der Weg vom Proxy zu Garmin klemmt (Fehler ${s}, auch nach ${FLAKY_TRIES} Versuchen). Später noch einmal abgleichen.`, s);
    if (s >= 500) return err('server', `Garmin meldet einen Serverfehler (${s}).`, s);
    return err('http', `Unerwartete Antwort von Garmin (${s}).`, s);
  }

  async function token(force) {
    const k = key();
    if (!k) throw err('nokey', 'Kein Garmin-Schlüssel eingetragen.');
    if (!proxy()) throw err('noproxy', 'Keine Proxy-Adresse eingetragen.');
    const kf = fingerprint(k);
    let tk = null;
    try { tk = JSON.parse(env.store.get(TOKEN_ID) || 'null'); } catch (e) { /* neu holen */ }
    // Eine Stunde Puffer, damit kein Token mitten im Abgleich abläuft
    if (!force && tk && tk.kf === kf && tk.exp - env.now() > 3600e3) return tk.t;
    const res = await steady(proxy() + TOKEN_PATH, { method: 'POST', headers: { Authorization: 'ApiKey ' + k, Accept: '*/*' } });
    if (!res.ok) throw await httpError(res, true);
    let t = (await res.text()).trim();
    // Laut Doku kommt der Token als nackter Text. Falls doch JSON, das Feld nehmen
    if (t.startsWith('{')) { try { const j = JSON.parse(t); t = j.access_token || j.accessToken || j.token || ''; } catch (e) { t = ''; } }
    t = t.replace(/^"|"$/g, '');
    if (!t) throw err('token', 'Garmin hat keinen Token geliefert.');
    let exp = env.now() + 23 * 3600e3;
    try { const p = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); if (p.exp) exp = p.exp * 1000; } catch (e) { /* kein JWT */ }
    env.store.set(TOKEN_ID, JSON.stringify({ t, exp, kf }));
    return t;
  }

  let lastReq = 0, label = '';
  const say = (t) => { label = t; env.say(t); };
  /** GET an die Personal API. `o.sync`: gehört zum Abgleich, zeigt Fortschritt
      und lässt sich anhalten. */
  async function api(path, o) {
    o = o || {};
    let t = await token();
    const before = (n) => { if (o.sync) { env.check(); env.say(`${label}, Versuch ${n}`); } };
    for (let attempt = 0; ; attempt++) {
      if (o.sync) env.check();
      const w = lastReq + 250 - env.now();             // kleiner Abstand, Garmin nennt keine Grenzen
      if (w > 0) await env.sleep(w);
      lastReq = env.now();
      const res = await steady(proxy() + path, { headers: { Authorization: 'Bearer ' + t, Accept: o.accept || 'application/json' } }, o.binary ? 90000 : 45000, before);
      if (res.status === 401 && attempt === 0) { t = await token(true); continue; }
      if (res.status === 429 && attempt < 3) {
        const ra = parseInt(res.headers.get('Retry-After'), 10), wait = Math.min(120, ra > 0 ? ra : 20 * (attempt + 1));
        if (o.sync) env.say(`Garmin bremst, weiter in ${wait} s`);
        await env.sleep(wait * 1000);
        continue;
      }
      if (res.status === 204) return null;
      if (!res.ok) throw await httpError(res);
      if (o.binary) return res.arrayBuffer();
      const txt = await res.text();
      if (!txt) return null;
      try { return JSON.parse(txt); } catch (e) { throw err('parse', 'Garmin hat keine lesbare Antwort geschickt.'); }
    }
  }

  /** Nur den Worker fragen, ohne Garmin. */
  async function ping() {
    const res = await raw(proxy() + '/ping', {}, 10000);
    if (!res.ok) throw await httpError(res);
    return true;
  }

  /* ── Quellen ── */
  /* Größte Spanne je Abfrage laut Garmins API-Beschreibung. Für HRV nennt
     Garmin keine, 31 Tage sind vorsichtig gewählt. */
  const SRC = {
    daily: { label: 'Ruhepuls', max: 365, get: (a, b) => `/usersummary-service/v2/dailysummaries?startDate=${a}&endDate=${b}`, map: (r) => ((r && r.data) || []).map(Core.mapDaily) },
    sleep: { label: 'Schlaf', max: 31, get: (a, b) => `/sleep-service/sleep/dailySleepSummariesByDate?startDate=${a}&endDate=${b}`, map: (r) => (Array.isArray(r) ? r : []).map(Core.mapSleep) },
    hrv: { label: 'HRV', max: 31, get: (a, b) => `/hrv-service/hrv/daily/${a}/${b}`, map: (r) => ((r && r.hrvSummaries) || []).map(Core.mapHrv) },
  };
  const IDS = [...Object.keys(SRC), 'acts'];

  /* Lücken: Zeiträume, deren Abruf fehlschlug. gaps[id] = [[von, bis, Versuche]] */
  function cutGap(id, a, b) {
    const out = [], g = S().gaps;
    for (const x of g[id] || []) {
      if (x[1] < a || x[0] > b) { out.push(x); continue; }
      if (x[0] < a) out.push([x[0], Core.addDays(a, -1), x[2]]);
      if (x[1] > b) out.push([Core.addDays(b, 1), x[1], x[2]]);
    }
    if (out.length) g[id] = out; else delete g[id];
  }
  function addGap(id, a, b, tries) {
    cutGap(id, a, b);
    const g = S().gaps;
    (g[id] || (g[id] = [])).push([a, b, tries]);
  }

  async function fetchActs(a, b) {
    const list = [], ids = new Set();
    for (let start = 0; ; start += ACT_PAGE) {
      const page = await api(`/activitylist-service/activities/search/activities?startDate=${a}&endDate=${b}&start=${start}&limit=${ACT_PAGE}&sortOrder=desc`, { sync: true });
      const rows = Array.isArray(page) ? page : [];
      for (const r of rows) { const m = Core.mapActivity(r); if (m) { list.push(m); ids.add(m.id); } }
      if (rows.length < ACT_PAGE) break;
    }
    const at = (d) => Core.fromLocal(d + ' 00:00:00');
    await env.touch(Core.mergeActs(env.db(), list, { src: 'g', from: at(a), to: at(Core.addDays(b, 1)) - 1, ids }));
    return list.length;
  }

  /** Eine Quelle für [a, b] holen. Was gelingt, schließt eine Lücke, was
      scheitert, wird eine. */
  async function fetchSource(id, a, b, tries) {
    const src = SRC[id];
    let got = 0, failed = 0;
    for (const [x, y] of src ? Core.chunks(a, b, src.max) : [[a, b]]) {
      say(`${src ? src.label : 'Aktivitäten'}, ${span(x, y)}`);
      try {
        if (src) for (const rec of src.map(await api(src.get(x, y), { sync: true }))) { if (rec && Object.keys(rec.v).length) { Core.mergeDay(env.db(), id, rec); got++; } }
        else got += await fetchActs(x, y);
        cutGap(id, x, y);
      } catch (e) {
        if (fatal(e)) throw e;
        addGap(id, x, y, (tries || 0) + 1);
        failed++;
      }
    }
    return { got, failed };
  }
  async function fetchBlock(a, b) {
    let got = 0, failed = 0;
    for (const id of IDS) { const r = await fetchSource(id, a, b); got += r.got; failed += r.failed; }
    return { got, failed };
  }

  async function fetchProfile(t) {
    try {
      say('Pulszonen');
      const z = Core.mapZones(await api('/biometric-service/heartRateZones/v2', { sync: true }));
      Object.assign(env.db().prof.g, z, { at: t });       // leere Antwort: die alten Werte gelten weiter
    } catch (e) { if (fatal(e)) throw e; }
  }

  /* ── Abgleich in zwei Teilen ── */
  /** Teil 1: das Aktuelle. Danach stimmt die Anzeige für heute. */
  async function recent() {
    const t = Core.today(env.now()), s = S();
    say('Garmin, Anmeldung');
    await token();
    const at = env.db().prof.g.at;
    if (!at || Core.dayDiff(at, t) >= 7) await fetchProfile(t);
    const from = maxOf(oldest(t), s.to ? Core.addDays(s.to, -TAIL) : Core.addDays(t, 1 - FIRST));
    await fetchBlock(from, t);
    s.to = t;
    if (!s.from || s.from > from) s.from = from;
    s.last = new Date(env.now()).toISOString();
    s.err = null;
    env.save(); env.paint();
  }

  /** Teil 2: Alltagspuls, Kurven, Lücken, Verlauf. Nach jedem Schritt wird
      gespeichert, wer die App schließt, verliert nichts. */
  async function rest() {
    await pulses();
    await curves();
    const t = Core.today(env.now()), old = oldest(t), s = S();
    for (const id of IDS) {
      cutGap(id, '0000-01-01', Core.addDays(old, -1));
      for (const [a, b, tries] of (s.gaps[id] || []).slice()) {
        if (tries >= GAP_TRIES) continue;
        for (const [x, y] of Core.chunks(a, b, SRC[id] ? SRC[id].max : BLOCK)) { await fetchSource(id, x, y, tries); env.save(); }
        env.paint();
      }
    }
    const floor = () => maxOf(old, s.floor || '0000-00-00');
    while (s.from > floor()) {
      const b = Core.addDays(s.from, -1), a = maxOf(floor(), Core.addDays(b, 1 - BLOCK));
      const r = await fetchBlock(a, b);
      s.from = a;
      s.empty = r.got || r.failed ? 0 : (s.empty || 0) + 1;   // ein Block mit Fehlern gilt nicht als leer
      if (s.empty >= 2) s.floor = a;                          // ein halbes Jahr ohne Wert: davor gab es keine Uhr
      env.save(); env.paint();
    }
  }

  const dayName = new Intl.DateTimeFormat('de-DE', { timeZone: 'UTC', day: 'numeric', month: 'short' });
  /** Puls über den Tag: die letzten Tage, solange sie unvollständig sind, dann
      fehlende ältere. */
  async function pulses() {
    const t = Core.today(env.now()), old = oldest(t);
    let done = 0;
    for (let i = 0; i < DETAIL_BACK && done < PULSE_BATCH; i++) {
      const d = Core.addDays(t, -i), x = env.db().days[d];
      if (d < old) break;
      if (i < TAIL) {
        // Fertig ist ein vergangener Tag, wenn die Reihe bis in die letzte Stunde reicht
        const s = i && x && x.am ? await env.files.get('pulse:' + d) : null;
        if (s && s.length && Core.berlin(s[s.length - 1][0] + 3600).date > d) continue;
      } else if (!x || x.am != null) continue;
      done++;
      say(`Puls am ${dayName.format(new Date(d + 'T12:00:00Z'))}`);
      let s = [];
      try { s = Core.mapPulse(await api(`/wellness-service/wellness/dailyHeartRate?date=${d}`, { sync: true })); } catch (e) {
        if (fatal(e)) throw e;
        if (e.kind !== 'missing') continue;             // beim nächsten Abgleich neu versuchen
      }
      if (s.length) await env.files.put('pulse:' + d, s);
      Core.putPulse(env.db(), d, s);
      env.save();
    }
    if (done) env.paint();
  }

  /** FIT-Dateien der neuesten Aktivitäten, damit die Belastung aus der Kurve
      kommt statt aus Zonen. Wo schon eine Kurve da ist (Wahoo), unnötig. */
  async function curves() {
    const since = env.now() / 1000 - DETAIL_BACK * 86400;
    const todo = Core.group(env.db().acts).filter((g) => g.t > since && g.hr && !g.hr.hh).map((g) => g.m.find((a) => a.id[0] === 'g' && !a.fi && a.hr)).filter(Boolean);
    for (const a of todo.slice(0, FIT_BATCH)) {
      say(`Kurve, ${a.nm}`);
      try { await curve(a, true); } catch (e) {
        if (fatal(e)) throw e;
        if (e.kind !== 'server') a.fi = 2;              // keine brauchbare Datei, nicht jedes Mal neu fragen
      }
      env.save();
    }
    if (todo.length) env.paint();
  }

  /** Originaldatei einer Aktivität holen und übernehmen → Kurven. */
  async function curve(a, inSync) {
    const buf = await api(`/download-service/files/activity/${a.id.slice(1)}`, { binary: true, sync: inSync, accept: 'application/zip, application/x-zip-compressed, application/octet-stream' });
    return env.curve(a, await Fit.fromDownload(buf, env.inflate));
  }

  const gaps = () => IDS.reduce((n, id) => n + (S().gaps[id] || []).length, 0);
  return { ready, key, setKey, ping, recent, rest, curve, gaps };
}

return { create, KEY_ID, TOKEN_ID, fatal, FLAKY_TRIES, PULSE_BATCH, FIT_BATCH };
})();

if (typeof module === 'object' && module.exports) module.exports = Garmin;
