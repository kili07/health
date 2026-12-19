'use strict';
/* ═══════════════════════════════════════════════════════════════
   Tagesform: Wahoo (Cloud API, direkt aus dem Browser)

   Anmeldung mit PKCE als öffentliche App, kein client_secret. Endpunkte und
   Felder aus https://cloud-api.wahooligan.com/ (gelesen am 18.12.2026).

   Drei Regeln von Wahoo prägen den Code:
   1. Jeder Refresh-Token gilt einmal. Das neue Paar wird gespeichert, bevor
      irgendetwas anderes passiert, und nur ein Fenster darf erneuern.
   2. Höchstens 10 gültige Tokens. Erneuert wird deshalb nur unmittelbar vor
      einer Anfrage, und nach einer Ablehnung gibt es keinen zweiten Anlauf.
   3. 25 Anfragen je 5 min, 100 je Stunde, 250 je Tag. Die Kopfzeilen dazu
      sind im Browser nicht lesbar, die App zählt selbst. Anmelden, Erneuern
      und Datei-Downloads zählen nicht.

   Kein DOM. `env` wie in garmin.js, dazu:
     lock(name, fn)    fn unter navigator.locks ausführen
     random(n)         n Zufallsbytes, sha256(text) Prüfsumme als Bytes
     redirect          Adresse, an die Wahoo zurückleitet
   ═══════════════════════════════════════════════════════════════ */

const Wahoo = (() => {

const API = 'https://api.wahooligan.com';
/* user_read liest die App nicht aus. Ohne diesen Scope antwortet die API laut
   Doku aber mit 403. */
const SCOPE = 'user_read workouts_read';
const TOKEN_ID = 'health.wahoo.token', LOGIN_ID = 'health.wahoo.login', CALLS_ID = 'health.wahoo.calls';
const PER = 30;                       // Seitengröße, Vorgabe der API
const FIT_BACK = 90, FIT_BATCH = 10;  // FIT-Dateien: nur für den Zeitraum des Verlaufs, zehn je Abgleich
const SKIP_MAX = 60;

function err(kind, msg, status) { const e = new Error(msg); e.kind = kind; e.status = status; return e; }
const hhmm = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });

function create(env) {
  const S = () => env.db().sync.w;
  const read = (id) => { try { return JSON.parse(env.store.get(id) || 'null'); } catch (e) { return null; } };
  const clientId = () => env.db().set.wahooId.trim();
  const ready = () => !!read(TOKEN_ID);

  /* ── Anmeldung ── */
  /** Anmeldung vorbereiten → Adresse der Wahoo-Seite. Der Verifier bleibt auf
      dem Gerät, Wahoo bekommt nur seine Prüfsumme. */
  async function login() {
    if (!clientId()) throw err('noid', 'Zuerst die Client-ID eintragen.');
    const v = Core.b64url(env.random(48));
    env.store.set(LOGIN_ID, JSON.stringify({ v, c: clientId(), at: env.now() }));
    const q = new URLSearchParams({
      client_id: clientId(), redirect_uri: env.redirect, scope: SCOPE, response_type: 'code',
      code_challenge: Core.b64url(await env.sha256(v)), code_challenge_method: 'S256',
    });
    return `${API}/oauth/authorize?${q}`;
  }
  const pending = () => !!read(LOGIN_ID);

  async function post(form) {
    let res;
    try { res = await env.fetch(API + '/oauth/token', { method: 'POST', body: new URLSearchParams(form), headers: { Accept: 'application/json' }, cache: 'no-store' }); } catch (e) { throw err('net', 'Wahoo ist nicht erreichbar.'); }
    if (res.status >= 500 || res.status === 429) throw err('server', `Wahoo nimmt gerade keine Anmeldung an (${res.status}).`, res.status);
    let j = null;
    try { j = await res.json(); } catch (e) { /* unten */ }
    if (!res.ok || !j || !j.access_token || !j.refresh_token) throw err('login', (j && j.error_description) || `Wahoo hat die Anmeldung abgelehnt (${res.status}).`, res.status);
    return j;
  }
  const keep = (j, v, c) => env.store.set(TOKEN_ID, JSON.stringify({ a: j.access_token, r: j.refresh_token, exp: env.now() + (Core.num(j.expires_in) || 7200) * 1000, v, c }));

  /** Code aus der Rückleitung oder von Hand gegen Tokens tauschen. */
  const finish = (text) => env.lock('health-wahoo', async () => {
    const code = Core.codeFrom(text), l = read(LOGIN_ID);
    if (!code) throw err('code', 'Darin steckt kein Code. Kopiere die ganze Adresse aus der Adresszeile.');
    if (!l) throw err('nologin', 'Die Anmeldung wurde nicht in diesem Browser begonnen. Starte sie hier neu.');
    const j = await post({ client_id: l.c, code, redirect_uri: env.redirect, grant_type: 'authorization_code', code_verifier: l.v })
      .catch((e) => { if (e.kind === 'login') env.store.del(LOGIN_ID); throw e; });     // ein Code gilt nur einmal
    keep(j, l.v, l.c);
    env.store.del(LOGIN_ID);
    S().err = null;
    env.save();
  });

  /** Die Anmeldung gilt nicht mehr: Token weg, der Grund steht in den
      Einstellungen, auch wenn der Anlass nur eine Kurve im Detail war. */
  function lost(msg) { env.store.del(TOKEN_ID); S().err = msg; env.save(); return err('login', msg, 401); }

  /** Gültiger Access-Token. `bad`: dieser Token wurde gerade abgelehnt. */
  const access = (bad) => env.lock('health-wahoo', async () => {
    const t = read(TOKEN_ID);                            // frisch lesen: ein anderes Fenster kann erneuert haben
    if (!t) throw err('login', 'Nicht bei Wahoo angemeldet.');
    if (bad ? t.a !== bad : t.exp - env.now() > 60e3) return t.a;
    let j;
    try { j = await post({ client_id: t.c, grant_type: 'refresh_token', refresh_token: t.r, code_verifier: t.v }); } catch (e) {
      if (e.kind !== 'login') throw e;                   // Netz weg: altes Paar gilt weiter
      throw lost(`Wahoo hat die Anmeldung nicht verlängert (${e.message.replace(/\.$/, '')}). Bitte neu anmelden.`);
    }
    keep(j, t.v, t.c);
    return j.access_token;
  });

  /* ── Drossel ── */
  /* Wahoo zählt eine Anfrage erst, wenn sie ankommt. Deshalb steht sie hier
     zwei Sekunden später im Buch, als sie abgeschickt wurde. */
  const LATE = 2;
  function calls() {
    const c = read(CALLS_ID) || {}, now = env.now() / 1000;
    return { c: (c.c || []).filter((x) => x > now - 86400 && x <= now + LATE + 1), u: c.u || 0 };
  }
  /** Zeitpunkt in Sekunden, ab dem wieder gefragt werden darf, 0 = jetzt. */
  function pausedUntil() {
    const k = calls(), now = env.now() / 1000, w = Core.quota(k.c, now);
    return Math.max(w ? now + w : 0, k.u > now ? k.u : 0);
  }
  function count() { const k = calls(); k.c.push(Math.ceil(env.now() / 1000) + LATE); env.store.set(CALLS_ID, JSON.stringify(k)); }
  function guard() {
    const u = pausedUntil();
    if (!u) return;
    S().wait = Math.ceil(u);
    const e = err('quota', `Wahoo-Grenze erreicht, weiter um ${hhmm.format(u * 1000)} Uhr.`);
    e.until = u;
    throw e;
  }

  async function send(path, method, t) {
    guard();
    count();
    try { return await env.fetch(API + path, { method: method || 'GET', headers: { Authorization: 'Bearer ' + t, Accept: 'application/json' }, cache: 'no-store' }); } catch (e) { throw err('net', 'Wahoo ist nicht erreichbar.'); }
  }
  async function api(path, method) {
    guard();                                             // vor dem Erneuern prüfen: kein neuer Token ohne Anfrage
    let t = await access(), res = await send(path, method, t);
    if (res.status === 401) { t = await access(t); res = await send(path, method, t); }
    if (res.status === 429) {
      const k = calls();
      k.u = Math.round(env.now() / 1000) + 300;
      env.store.set(CALLS_ID, JSON.stringify(k));
      guard();
    }
    if (res.status === 401) {
      // Auch der frische Token gilt nicht. Jeder weitere Versuch würde nur neue erzeugen (Grenze 10)
      throw lost('Wahoo lehnt die Anmeldung ab. Bitte neu anmelden.');
    }
    if (res.status === 403) throw err('scope', 'Wahoo verweigert den Zugriff (403). Sind im Portal user_read und workouts_read erlaubt?', 403);
    if (res.status === 404) throw err('missing', 'Wahoo kennt dieses Training nicht (404).', 404);
    if (res.status === 422) throw err('app', 'Wahoo lehnt die Anfrage ab (422). Die App ist im Portal vielleicht noch nicht freigegeben.', 422);
    if (!res.ok) throw err('http', `Wahoo meldet einen Fehler (${res.status}).`, res.status);
    if (res.status === 204) return null;
    try { return await res.json(); } catch (e) { return null; }
  }

  /* ── Import ── */
  const urls = new Map();                                // Adressen der FIT-Dateien aus dieser Sitzung
  const fileUrl = (w) => { const f = w && w.workout_summary && w.workout_summary.file; return f && /^https:\/\//.test(String(f.url || '')) ? f.url : ''; };
  const oldest = () => env.now() / 1000 - env.db().set.hist * 86400;

  /** Ein Workout eintragen. `sure`: Antwort des Einzelabrufs, eine leere
      Zusammenfassung heißt dann: nur geplant, nie gefahren. */
  function take(w, sure) {
    const s = S(), id = w.id, a = Core.mapWahoo(w);
    if (a) urls.set(a.id, fileUrl(w));
    if (a || sure) s.todo = s.todo.filter((x) => x !== id);
    if (!a && sure) s.skip = [id, ...s.skip.filter((x) => x !== id)].slice(0, SKIP_MAX);
    if (!a && !sure && !s.todo.includes(id) && !s.skip.includes(id) && !env.db().acts.some((x) => x.id === 'w' + id)) s.todo.push(id);
    return a;
  }

  async function page(n) {
    const s = S(), known = new Set(env.db().acts.map((a) => a.id)), now = env.now() / 1000;
    env.say(`Wahoo, Seite ${n}${s.total ? ` von ${Math.ceil(s.total / PER)}` : ''}`);
    const r = await api(`/v1/workouts?page=${n}&per_page=${PER}`), list = r && Array.isArray(r.workouts) ? r.workouts : [];
    s.total = Core.num(r && r.total) || null;
    const got = [], ids = new Set(), ts = [];
    let fresh = 0, end = list.length < (Core.num(r && r.per_page) || PER);
    for (const w of list) {
      const t = w && Core.utc(w.starts);
      if (!t || t > now) continue;                       // geplante Trainings liegen in der Zukunft
      if (t < oldest()) { end = true; continue; }
      ids.add('w' + w.id); ts.push(t);
      if (!known.has('w' + w.id) && !s.skip.includes(w.id)) fresh++;
      const a = take(w);
      if (a) got.push(a);
    }
    // Die Liste ist lückenlos sortiert: Was zwischen ihren Enden fehlt, wurde bei Wahoo gelöscht
    const range = ts.length ? { src: 'w', from: Math.min(...ts) + 1, to: n === 1 ? Infinity : Math.max(...ts) - 1, ids } : undefined;
    await env.touch(Core.mergeActs(env.db(), got, range));
    env.save(); env.paint();
    return { all: fresh === ts.length, end };            // all: auf dieser Seite war nichts bekannt
  }

  async function sync() {
    const s = S();
    s.wait = 0;
    let r = await page(1);
    if (s.page) {                                        // erster Import, über mehrere Abgleiche verteilt
      let p = Math.max(2, s.page - 1);                   // eine Seite Überlappung, falls dort etwas gelöscht wurde
      while (!r.end) { env.check(); r = await page(p); s.page = ++p; env.save(); }
      s.page = 0;
    } else {                                             // Anschluss an das Bekannte suchen
      for (let p = 2; !r.end && r.all; p++) { env.check(); r = await page(p); }
    }
    s.last = new Date(env.now()).toISOString();
    s.err = null;
    env.save();
    await details();
    await curves();
  }

  /** Trainings, deren Zusammenfassung in der Liste fehlte. */
  async function details() {
    const s = S(), all = s.todo.length;
    while (s.todo.length) {
      env.check();
      env.say(`Wahoo, Training ${all - s.todo.length + 1} von ${all}`);
      const id = s.todo[0];
      let w = null;
      try { w = await api('/v1/workouts/' + encodeURIComponent(id)); } catch (e) { if (e.kind !== 'missing') throw e; }
      const a = w && take(w, true);
      if (a) await env.touch(Core.mergeActs(env.db(), [a]));
      s.todo = s.todo.filter((x) => x !== id);           // in jedem Fall erledigt, sonst dreht sich die Schleife
      env.save(); env.paint();
    }
  }

  async function curves() {
    const since = env.now() / 1000 - FIT_BACK * 86400, todo = env.db().acts.filter((a) => a.id[0] === 'w' && !a.fi && a.t > since).slice(0, FIT_BATCH);
    for (const a of todo) {
      env.check();
      env.say(`Kurve, ${a.nm}`);
      try { await curve(a); } catch (e) {
        if (e.kind === 'quota' || e.kind === 'login' || e.stopped) throw e;
        if (e.kind === 'host') { S().warn = e.message; break; }   // gilt für alle Dateien, nicht zehnmal versuchen
        if (e.kind !== 'net' && !(e.status >= 500)) a.fi = 2;   // sonst beim nächsten Abgleich neu
      }
      env.save();
    }
    if (todo.length) env.paint();
  }

  /** FIT-Datei holen und übernehmen → Kurven. */
  async function curve(a) {
    let url = urls.get(a.id);
    if (url === undefined) { const w = await api('/v1/workouts/' + encodeURIComponent(a.id.slice(1))); url = fileUrl(w); urls.set(a.id, url); }
    if (!url) throw err('nofile', 'Wahoo hat zu diesem Training keine Datei.');
    let res;
    try { res = await env.fetch(url, { cache: 'no-store' }); } catch (e) {
      if (env.offline && env.offline()) throw err('net', 'Keine Internetverbindung.');
      throw err('host', `Der Browser darf die FIT-Datei von ${new URL(url).host} nicht lesen.`);
    }
    if (!res.ok) { urls.delete(a.id); throw err('file', `Die FIT-Datei ließ sich nicht laden (${res.status}).`, res.status); }
    const fit = await Fit.fromDownload(await res.arrayBuffer(), env.inflate);
    S().warn = null;
    const r = await env.curve(a, fit);
    await env.touch(new Set([Core.berlin(a.t).date, Core.berlin(a.t + a.el).date]));   // der Start aus der Datei ist genauer
    return r;
  }

  /** Verbindung lösen und den Zugriff bei Wahoo widerrufen → true, wenn der
      Widerruf ankam. Die Tokens verschwinden in jedem Fall. */
  async function disconnect() {
    let ok = false;
    try { await api('/v1/permissions', 'DELETE'); ok = true; } catch (e) { /* Hinweis gibt die Oberfläche */ }
    [TOKEN_ID, LOGIN_ID].forEach((k) => env.store.del(k));
    Object.assign(S(), { page: 1, todo: [], err: null, warn: null, wait: 0 });
    env.save();
    return ok;
  }

  return { ready, login, pending, finish, access, sync, curve, disconnect, pausedUntil };
}

return { create, TOKEN_ID, LOGIN_ID, CALLS_ID, SCOPE, API };
})();

if (typeof module === 'object' && module.exports) module.exports = Wahoo;
