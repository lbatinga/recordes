// Recordes de Corrida — backend.
// Strava OAuth (the client secret never leaves this function), token refresh,
// a read-only proxy to the athlete's own activities, and a small per-athlete
// document store. Sessions are random tokens; only their SHA-256 is stored.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const CLIENT_ID = '285788';
const CLIENT_SECRET = Deno.env.get('STRAVA_CLIENT_SECRET') ?? '';
const APP_ORIGIN = 'https://recordes-pi.vercel.app';
const OTHER_ORIGINS = ['https://lbatinga.github.io', 'http://localhost:8080', 'http://127.0.0.1:8080'];
const STRAVA = 'https://www.strava.com/api/v3';
const COLS = ['efforts', 'config'];
const PROTECTED_CONFIG = ['partner', 'weights', 'push', 'live', 'coach', 'errors'];
const FN_URL = 'https://npekkekabsoyoagnelsp.supabase.co/functions/v1/api';
const APP_URL = 'https://recordes-pi.vercel.app/';
// Accounts that can open the Conferência screen (read-only view of their own group).
const ADMIN_IDS = [3938024];

function serviceKey(): string {
  try {
    const k = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    if (k && k.default) return k.default;
  } catch (_) { /* fall back */ }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
}
const sb = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

class HttpError extends Error {
  constructor(public status: number, public code: string, message = '', public extra: Record<string, unknown> = {}) {
    super(message || code);
  }
}

function cors(req: Request): Record<string, string> {
  const o = req.headers.get('origin') ?? '';
  const allow = o === APP_ORIGIN || OTHER_ORIGINS.includes(o) ? o : APP_ORIGIN;
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Headers': 'content-type, x-session, apikey, authorization, x-client-info',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}
function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
function newToken(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// A session not used for 90 days expires; a phone in use renews it every few hours, so only lost or old ones end.
const SESSION_DAYS = 90;
async function athleteFromSession(req: Request): Promise<number> {
  const tok = req.headers.get('x-session') ?? '';
  if (tok.length < 20) throw new HttpError(401, 'no_session');
  const h = await sha256(tok);
  const { data, error } = await sb.from('sessions').select('athlete_id, last_seen').eq('token_hash', h).maybeSingle();
  if (error) throw new HttpError(500, 'db_error', error.message);
  if (!data) throw new HttpError(401, 'no_session');
  const idle = Date.now() - new Date(data.last_seen).getTime();
  if (idle > SESSION_DAYS * 86400 * 1000) {
    await sb.from('sessions').delete().eq('token_hash', h);
    throw new HttpError(401, 'no_session');
  }
  if (idle > 6 * 3600 * 1000) {
    await sb.from('sessions').update({ last_seen: new Date().toISOString() }).eq('token_hash', h);
  }
  return Number(data.athlete_id);
}

async function stravaOAuth(body: Record<string, string>) {
  const r = await fetch('https://www.strava.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...body }),
  });
  const t = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, t };
}

async function accessToken(aid: number): Promise<string> {
  const { data: a, error } = await sb.from('athletes').select('access_token, refresh_token, expires_at').eq('athlete_id', aid).maybeSingle();
  if (error) throw new HttpError(500, 'db_error', error.message);
  if (!a) throw new HttpError(401, 'needs_reauth');
  if (Number(a.expires_at) > Math.floor(Date.now() / 1000) + 300) return a.access_token;
  const { ok, status, t } = await stravaOAuth({ grant_type: 'refresh_token', refresh_token: a.refresh_token });
  if (!ok || !t.access_token) {
    if (status >= 500) throw new HttpError(502, 'upstream_error');
    throw new HttpError(401, 'needs_reauth');
  }
  await sb.from('athletes').update({
    access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at, updated_at: new Date().toISOString(),
  }).eq('athlete_id', aid);
  return t.access_token;
}

async function stravaGet(aid: number, path: string): Promise<unknown> {
  const tok = await accessToken(aid);
  const r = await fetch(STRAVA + path, { headers: { Authorization: 'Bearer ' + tok } });
  if (r.status === 401) throw new HttpError(401, 'needs_reauth');
  if (r.status === 404) throw new HttpError(404, 'not_found');
  if (r.status === 429) {
    const now = new Date();
    const wait = (15 - (now.getUTCMinutes() % 15)) * 60 - now.getUTCSeconds();
    throw new HttpError(429, 'rate_limited', '', { retryAfterMs: Math.max(30, wait) * 1000 });
  }
  if (!r.ok) throw new HttpError(502, 'upstream_error', 'Strava ' + r.status);
  return await r.json();
}

// Body weight comes from the Strava profile (needs profile:read_all), one point per day.
function todayBR(): string {
  return new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
}
type WeightPoint = { d: string; kg: number };
async function readWeights(aid: number): Promise<WeightPoint[]> {
  const { data } = await sb.from('docs').select('data').eq('athlete_id', aid).eq('col', 'config').eq('id', 'weights').maybeSingle();
  const pts = data?.data?.points;
  return Array.isArray(pts) ? pts : [];
}
async function snapshotWeight(aid: number, scope: string): Promise<{ scopeOk: boolean; points: WeightPoint[] }> {
  const points = await readWeights(aid);
  if (!scope.includes('profile:read_all')) return { scopeOk: false, points };
  // deno-lint-ignore no-explicit-any
  const a: any = await stravaGet(aid, '/athlete');
  // The photo changes on Strava without a new login: keep it current (visual 2026-12, the group's faces).
  const pic = a?.profile_medium ?? a?.profile ?? null;
  if (typeof pic === 'string' && /^https:\/\//.test(pic)) await sb.from('athletes').update({ profile: pic }).eq('athlete_id', aid);
  const kg = typeof a?.weight === 'number' ? Math.round(a.weight * 10) / 10 : 0;
  if (!(kg > 20 && kg < 400)) return { scopeOk: true, points };
  // Strava keeps only the latest weight, with no date. A value equal to the last one
  // means no new weigh-in yet, and the first new value of the day (the fasted morning
  // reading) is kept, so later readings never overwrite it.
  const d = todayBR();
  const last = points[points.length - 1];
  if (last && (last.d >= d || last.kg === kg)) return { scopeOk: true, points };
  points.push({ d, kg });
  const keep = points.slice(-1500);
  await sb.from('docs').upsert({ athlete_id: aid, col: 'config', id: 'weights', data: { points: keep }, updated_at: new Date().toISOString() });
  return { scopeOk: true, points: keep };
}

// ---------- push notifications (Web Push, VAPID keys generated and kept in the database) ----------
type PushSub = { endpoint: string; keys: { p256dh: string; auth: string }; at?: string };
async function systemDoc(id: string) {
  const { data } = await sb.from('docs').select('data').eq('athlete_id', 0).eq('col', 'system').eq('id', id).maybeSingle();
  return data?.data ?? null;
}
async function vapid(): Promise<{ publicKey: string; privateKey: string }> {
  const cur = await systemDoc('vapid');
  if (cur?.publicKey && cur?.privateKey) return cur;
  const k = webpush.generateVAPIDKeys();
  await sb.from('docs').upsert({ athlete_id: 0, col: 'system', id: 'vapid', data: k, updated_at: new Date().toISOString() });
  return k;
}
async function readSubs(aid: number): Promise<PushSub[]> {
  const { data } = await sb.from('docs').select('data').eq('athlete_id', aid).eq('col', 'config').eq('id', 'push').maybeSingle();
  return Array.isArray(data?.data?.subs) ? data.data.subs : [];
}
async function writeSubs(aid: number, subs: PushSub[]) {
  await sb.from('docs').upsert({ athlete_id: aid, col: 'config', id: 'push', data: { subs }, updated_at: new Date().toISOString() });
}
// Sends to every device of the athlete; drops subscriptions the push service says are gone.
async function sendPush(aid: number, msg: { title: string; body: string; tag?: string; reload?: boolean; open?: string }): Promise<{ sent: number; failed: number }> {
  const subs = await readSubs(aid);
  if (!subs.length) return { sent: 0, failed: 0 };
  const k = await vapid();
  const keep: PushSub[] = [];
  let sent = 0, failed = 0;
  for (const sub of subs) {
    try {
      const det = webpush.generateRequestDetails(sub, JSON.stringify({ ...msg, url: APP_URL }), {
        vapidDetails: { subject: APP_URL, publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 6 * 3600,
      });
      const r = await fetch(det.endpoint, { method: 'POST', headers: det.headers as Record<string, string>, body: new Uint8Array(det.body as Uint8Array) as unknown as BodyInit });
      if (r.status === 404 || r.status === 410) { failed++; continue; }
      if (r.ok) sent++; else failed++;
      keep.push(sub);
    } catch (_) { failed++; keep.push(sub); }
  }
  if (keep.length !== subs.length) await writeSubs(aid, keep);
  return { sent, failed };
}

// Weeks run Sunday to Saturday (Brazil time). Streak = completed weeks in a row with 2+ runs.
function brNow(): Date { return new Date(Date.now() - 3 * 3600 * 1000); }
function weekKey(iso: string): string {
  const d = new Date(iso.slice(0, 10) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
}
// January 2027 rule: the week (sequence, reminder) also counts walks of 2 km or 20 min.
function WEEK_WALKS(): boolean { return todayBR() >= '2027-01-01'; }
// Weeks the athlete paused (sick note, travel) neither count nor break the streak.
async function readPauses(aid: number): Promise<Record<string, string>> {
  const { data } = await sb.from('docs').select('data').eq('athlete_id', aid).eq('col', 'config').eq('id', 'pauses').maybeSingle();
  const w = data?.data?.weeks;
  return w && typeof w === 'object' ? w : {};
}
async function weekStatus(aid: number): Promise<{ thisWeek: number; streak: number; paused: boolean }> {
  const pauses = await readPauses(aid);
  const after = Math.floor(Date.now() / 1000) - 100 * 86400;
  // deno-lint-ignore no-explicit-any
  const fromStrava: any = await stravaGet(aid, '/athlete/activities?per_page=200&after=' + after);
  // deno-lint-ignore no-explicit-any
  const acts: any[] = Array.isArray(fromStrava) ? fromStrava.slice() : [];
  // Runs added by hand in config/overrides.add (never reached Strava) count like any other,
  // as they do in the app and in refreshLive.
  const ov = (await configDoc(aid, 'overrides'))?.data;
  if (Array.isArray(ov?.add)) {
    // deno-lint-ignore no-explicit-any
    ov.add.forEach((x: any) => {
      if (!x?.start_local) return;
      acts.push({ sport_type: x.sport_type ?? 'Run', start_date_local: x.start_local, distance: Number(x.summary?.distance) || 0, moving_time: Number(x.summary?.moving_time) || 0 });
    });
  }
  const counts: Record<string, number> = {};
  // deno-lint-ignore no-explicit-any
  acts.forEach((a: any) => {
    const t = a.sport_type || a.type;
    // From January 2027 a walk of 2 km or 20 min counts in the week too (same rule as Constância).
    const walk = WEEK_WALKS() && (t === 'Walk' || t === 'Hike') && (a.distance >= 2000 || (a.moving_time ?? 0) >= 1200);
    if (!walk) {
      if (!['Run', 'TrailRun', 'VirtualRun'].includes(t) || !(a.distance > 0)) return;
      if (!(a.distance >= 1000 || a.moving_time >= 600)) return; // warm-ups don't count
    }
    const k = weekKey(String(a.start_date_local ?? ''));
    counts[k] = (counts[k] ?? 0) + 1;
  });
  const cur = weekKey(brNow().toISOString());
  let streak = 0;
  const w = new Date(cur + 'T00:00:00Z');
  for (let i = 0; i < 14; i++) {
    w.setUTCDate(w.getUTCDate() - 7);
    const k = w.toISOString().slice(0, 10);
    if ((counts[k] ?? 0) >= 2) streak++;
    else if (!pauses[k]) break;
  }
  // The 100 days above only see about 14 weeks. The whole streak comes from the summary the app
  // publishes: its count of completed weeks, walked forward with the weeks counted here. Used when
  // the summary is recent enough for those weeks to be inside the 100 days.
  // deno-lint-ignore no-explicit-any
  const sm: any = (await configDoc(aid, 'summary'))?.data;
  if (sm && typeof sm.week === 'string' && sm.week <= cur && sm.week >= addDays(cur, -84) && Number.isFinite(Number(sm.streak))) {
    let s2 = Math.max(0, Number(sm.streak) - ((Number(sm.thisWeek) || 0) >= 2 ? 1 : 0));
    for (let wk = sm.week; wk < cur; wk = addDays(wk, 7)) {
      if ((counts[wk] ?? 0) >= 2) s2++;
      else if (!pauses[wk]) s2 = 0;
    }
    streak = s2;
  }
  return { thisWeek: counts[cur] ?? 0, streak, paused: !!pauses[cur] };
}
function reminderText(day: number, thisWeek: number, streak: number): { title: string; body: string } | null {
  const need = 2 - thisWeek;
  if (need <= 0) return null;
  const n = need === 1 ? 'falta 1 treino' : 'faltam 2 treinos';
  const sem = streak === 1 ? '1 semana seguida' : streak + ' semanas seguidas';
  if (day === 6) {
    return streak > 0
      ? { title: 'Último dia da semana', body: 'Hoje ' + n + ' pra manter ' + sem + '.' }
      : { title: 'Último dia da semana', body: 'Hoje ' + n + ' pra semana contar na constância.' };
  }
  return streak > 0
    ? { title: 'Sequência de ' + sem, body: 'Até sábado ' + n + ' pra manter.' }
    : { title: 'Bora começar uma sequência', body: 'Até sábado ' + n + ' pra semana contar.' };
}

// ---------- live Dupla numbers (Strava webhook) ----------
// The app computes everything on the phone and publishes config/summary when opened.
// Between opens, a Strava webhook lets the server move only the simple parts forward:
// runs (treinos juntos), this week / streak and the month medals. Kept apart in
// config/live and merged in /partner only while the summary it started from is current.
const RUN_TYPES = ['Run', 'TrailRun', 'VirtualRun'];
async function configDoc(aid: number, id: string) {
  const { data } = await sb.from('docs').select('data, updated_at').eq('athlete_id', aid).eq('col', 'config').eq('id', id).maybeSingle();
  return data ?? null;
}
function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
function tierIdx(v: number, tiers: number[]): number { let t = -1; tiers.forEach((x, i) => { if (v >= x) t = i; }); return t; }
// Same rule as the app (tiersFrom, kmTiers, daysTiers): gold is the average of the 3 months before,
// at least 10 km / 8 days; bronze 60%, silver 80%, diamond 140%; days capped at the month minus one rest day a week.
function tiersFrom(b: number, cap?: number): number[] {
  const t = [Math.ceil(b * 0.6), Math.ceil(b * 0.8), Math.ceil(b), Math.ceil(b * 1.4)];
  for (let i = 1; i < t.length; i++) if (t[i] <= t[i - 1]) t[i] = t[i - 1] + 1;
  if (cap) for (let j = t.length - 1; j >= 0; j--) t[j] = Math.min(t[j], cap - (t.length - 1 - j));
  return t;
}
function prevMonth(m: string): string {
  const y = Number(m.slice(0, 4)), mo = Number(m.slice(5, 7));
  return mo === 1 ? (y - 1) + '-12' : y + '-' + String(mo - 1).padStart(2, '0');
}
/* After the month turns and before the app is opened: the medals of the new month, with the tiers
   the app would use (average of the 3 months before, the one that just closed included). Only when
   it is safe: the summary is from the month that just closed and carries the two months before it
   (sm.mon, published by the app since 10/11/2026). Otherwise null, and the board shows
   "aguardando abrir o app". */
// deno-lint-ignore no-explicit-any
function newMonthMedals(sm: any, month: string, kmBy: Record<string, number>, daysBy: Record<string, Set<string>>): any {
  if (sm.month !== prevMonth(month) || !Array.isArray(sm.actDays) || !sm.mon || typeof sm.mon !== 'object') return null;
  const p2 = prevMonth(sm.month), p3 = prevMonth(p2);
  const ok = (x: unknown) => Array.isArray(x) && x.length === 2 && x.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
  if (!ok(sm.mon[p2]) || !ok(sm.mon[p3])) return null;
  const kmAvg = ((kmBy[sm.month] ?? 0) + sm.mon[p2][0] + sm.mon[p3][0]) / 3;
  const dAvg = ((daysBy[sm.month]?.size ?? 0) + sm.mon[p2][1] + sm.mon[p3][1]) / 3;
  const dim = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const kmT = tiersFrom(Math.max(10, kmAvg)), dT = tiersFrom(Math.max(8, dAvg), dim - Math.floor(dim / 7));
  const km = kmBy[month] ?? 0, days = daysBy[month]?.size ?? 0;
  const kt = tierIdx(km, kmT), dt = tierIdx(days, dT);
  return { month, kmMonth: Math.round(km * 1000) / 1000, daysMonth: days, kmTier: kt, daysTier: dt, medals: (kt + 1) + (dt + 1), kmT, dT };
}
// deno-lint-ignore no-explicit-any
async function refreshLive(aid: number): Promise<any> {
  const doc = await configDoc(aid, 'summary');
  // deno-lint-ignore no-explicit-any
  const sm: any = doc?.data;
  if (!sm || !(sm.v >= 7) || !sm.at || !sm.week) return null;
  const pauses = await readPauses(aid);
  const after = Math.floor(sm.at / 1000) - 2 * 86400;
  // deno-lint-ignore no-explicit-any
  const acts: any[] = (await stravaGet(aid, '/athlete/activities?per_page=100&after=' + after)) as any[];
  // Runs added by hand in config/overrides.add (never reached Strava) count like any other.
  const ov = (await configDoc(aid, 'overrides'))?.data;
  if (Array.isArray(acts) && Array.isArray(ov?.add)) {
    // deno-lint-ignore no-explicit-any
    ov.add.forEach((x: any) => {
      if (!x?.start_local) return;
      acts.push({ sport_type: x.sport_type ?? 'Run', start_date_local: x.start_local, distance: Number(x.summary?.distance) || 0, moving_time: Number(x.summary?.moving_time) || 0 });
    });
  }
  const known = new Set<string>((sm.runs ?? []).map((r: string) => r.slice(0, 16)));
  const today = brNow().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const curWeek = weekKey(today);
  const runs: string[] = (sm.runs ?? []).slice();
  // Active days and km by month: what the summary already had for its month, plus what arrived since.
  const daysBy: Record<string, Set<string>> = {};
  const kmBy: Record<string, number> = {};
  const dset = (m: string) => (daysBy[m] ??= new Set<string>());
  (Array.isArray(sm.actDays) ? sm.actDays : []).forEach((d: string) => dset(String(d).slice(0, 7)).add(String(d)));
  if (typeof sm.month === 'string') kmBy[sm.month] = Number(sm.kmMonth) || 0;
  const weekAdd: Record<string, number> = {};
  // 2027 rule (summary v12): walks of 2 km or 20 min count in Constância and in the km of Medalhas.
  // W = with walks; walks the app already counted come in sm.walksW.
  const knownW = new Set<string>((Array.isArray(sm.walksW) ? sm.walksW : []).map((r: string) => String(r).slice(0, 16)));
  const weekAddW: Record<string, number> = {};
  const kmByW: Record<string, number> = {};
  if (typeof sm.month === 'string' && sm.kmMonthW != null) kmByW[sm.month] = Number(sm.kmMonthW) || 0;
  let newest = '';
  (Array.isArray(acts) ? acts : []).forEach((a) => {
    const t = a.sport_type || a.type;
    const start = String(a.start_date_local ?? '').replace(/Z$/, '').slice(0, 16);
    if (!start) return;
    const day = start.slice(0, 10);
    const isRun = RUN_TYPES.includes(t) && a.distance > 0;
    if (isRun || (a.moving_time ?? 0) >= 600) dset(day.slice(0, 7)).add(day);
    const isWalkQ = (t === 'Walk' || t === 'Hike') && (a.distance >= 2000 || (a.moving_time ?? 0) >= 1200);
    if (isWalkQ && !knownW.has(start)) {
      knownW.add(start);
      kmByW[day.slice(0, 7)] = (kmByW[day.slice(0, 7)] ?? 0) + a.distance / 1000;
      weekAddW[weekKey(day)] = (weekAddW[weekKey(day)] ?? 0) + 1;
    }
    if (!isRun || known.has(start)) return;
    known.add(start);
    // Same tag the app publishes (see runTag in the app): street start rounded to ~1 km, or "i"
    // with no GPS. The description isn't in this list, so names come only when the app opens.
    const ll = Array.isArray(a.start_latlng) && a.start_latlng.length === 2 ? a.start_latlng : null;
    const indoor = a.trainer === true || t === 'VirtualRun' || /esteira/i.test(String(a.name ?? '')) || !ll;
    runs.push(start + (indoor ? '|i' : '|' + Number(ll[0]).toFixed(2) + ',' + Number(ll[1]).toFixed(2)));
    if (start > newest) newest = start;
    kmBy[day.slice(0, 7)] = (kmBy[day.slice(0, 7)] ?? 0) + a.distance / 1000;
    kmByW[day.slice(0, 7)] = (kmByW[day.slice(0, 7)] ?? 0) + a.distance / 1000;
    if (a.distance >= 1000 || (a.moving_time ?? 0) >= 600) {
      const wk = weekKey(day);
      weekAdd[wk] = (weekAdd[wk] ?? 0) + 1;
    }
  });
  // Streak: start from the weeks completed before the summary's week, then walk forward.
  let streak = (Number(sm.streak) || 0) - ((Number(sm.thisWeek) || 0) >= 2 ? 1 : 0);
  let best = Number(sm.bestStreak) || 0;
  let thisWeek = 0;
  for (let wk = sm.week; wk <= curWeek; wk = addDays(wk, 7)) {
    const n = (wk === sm.week ? (Number(sm.thisWeek) || 0) : 0) + (weekAdd[wk] ?? 0) + (WEEK_WALKS() ? weekAddW[wk] ?? 0 : 0);
    if (wk === curWeek) { thisWeek = n; if (n >= 2) streak++; }
    else if (n >= 2) streak++;
    else if (!pauses[wk]) streak = 0;
    best = Math.max(best, streak);
  }
  // deno-lint-ignore no-explicit-any
  const live: any = { base: sm.at, at: Date.now(), runs: runs.sort().slice(-400), thisWeek, streak: Math.max(0, streak), bestStreak: best };
  // Board constância (v8): weeks with 2+ runs among the last 12, paused weeks skipped,
  // current week only once it has 2.
  if (sm.wkc && typeof sm.wkc === 'object') {
    const cnt: Record<string, number> = { ...sm.wkc };
    Object.keys(weekAdd).forEach((k) => { cnt[k] = (cnt[k] ?? 0) + weekAdd[k]; });
    let wk = curWeek, used = 0, act = 0;
    if ((cnt[wk] ?? 0) < 2) wk = addDays(wk, -7);
    for (let i = 0; i < 40 && used < 12; i++, wk = addDays(wk, -7)) {
      const n = cnt[wk] ?? 0;
      if (n < 2 && pauses[wk]) continue;
      used++; if (n >= 2) act++;
    }
    live.act12 = act;
  }
  if (sm.wkcW && typeof sm.wkcW === 'object') {
    const cnt: Record<string, number> = { ...sm.wkcW };
    Object.keys(weekAdd).forEach((k) => { cnt[k] = (cnt[k] ?? 0) + weekAdd[k]; });
    Object.keys(weekAddW).forEach((k) => { cnt[k] = (cnt[k] ?? 0) + weekAddW[k]; });
    let wk = curWeek, used = 0, act = 0;
    if ((cnt[wk] ?? 0) < 2) wk = addDays(wk, -7);
    for (let i = 0; i < 40 && used < 12; i++, wk = addDays(wk, -7)) {
      const n = cnt[wk] ?? 0;
      if (n < 2 && pauses[wk]) continue;
      used++; if (n >= 2) act++;
    }
    live.act12W = act;
  }
  if (sm.month === month && Array.isArray(sm.kmT) && Array.isArray(sm.dT)) {
    const km = kmBy[month] ?? 0, nDays = daysBy[month]?.size ?? 0;
    const kt = tierIdx(km, sm.kmT), dt = tierIdx(nDays, sm.dT);
    Object.assign(live, { kmMonth: Math.round(km * 1000) / 1000, daysMonth: nDays, kmTier: kt, daysTier: dt, medals: (kt + 1) + (dt + 1) });
    if (Array.isArray(sm.kmTW) && sm.kmMonthW != null) {
      const kmW = kmByW[month] ?? 0, ktW = tierIdx(kmW, sm.kmTW);
      Object.assign(live, { kmMonthW: Math.round(kmW * 1000) / 1000, kmTierW: ktW, medalsW: (ktW + 1) + (dt + 1) });
    }
  } else if (typeof sm.month === 'string' && sm.month < month) {
    // The month turned and the app wasn't opened yet. The summary's own month fields stay as they are
    // (they belong to the month that closed); the new month goes apart, in "nm".
    live.nm = newMonthMedals(sm, month, kmBy, daysBy) ?? { month, wait: 1 };
    // the same with walks (summary v12): monW and kmMonthW instead of mon and kmMonth
    if (live.nm && !live.nm.wait && sm.monW && sm.kmMonthW != null) {
      const w = newMonthMedals({ ...sm, mon: sm.monW }, month, kmByW, daysBy);
      if (w) Object.assign(live.nm, { kmMonthW: w.kmMonth, kmTierW: w.kmTier, medalsW: w.medals, kmTW: w.kmT });
    }
  }
  const prev = (await configDoc(aid, 'live'))?.data;
  // The time shown as "números de" only moves when the numbers do: equal to the summary, it is the
  // time the app published it; equal to the last check, it keeps that check's time.
  // deno-lint-ignore no-explicit-any
  const norm = (k: string, v: unknown) => JSON.stringify(k === 'runs' ? [...((v as string[]) ?? [])].sort().slice(-400)
    : k === 'kmMonth' ? Math.round(Number(v) * 1000) : v ?? null);
  // deno-lint-ignore no-explicit-any
  const same = (a: any) => a && LIVE_KEYS.every((k) => live[k] === undefined || norm(k, a[k]) === norm(k, live[k]));
  if (same(sm)) live.at = sm.at;
  else if (prev && prev.base === sm.at && same(prev)) live.at = prev.at;
  live.newest = newest || (prev && prev.base === sm.at ? prev.newest ?? '' : '');
  live.nudged = prev && prev.base === sm.at ? prev.nudged ?? '' : '';
  await sb.from('docs').upsert({ athlete_id: aid, col: 'config', id: 'live', data: live, updated_at: new Date().toISOString() });
  return live;
}
const LIVE_KEYS = ['runs', 'thisWeek', 'streak', 'bestStreak', 'kmMonth', 'daysMonth', 'kmTier', 'daysTier', 'medals', 'act12', 'nm', 'act12W', 'kmMonthW', 'kmTierW', 'medalsW'];
// deno-lint-ignore no-explicit-any
function mergeLive(summary: any, live: any) {
  if (!summary || !live || live.base !== summary.at) return { summary, live_at: null };
  const out = { ...summary };
  LIVE_KEYS.forEach((k) => {
    if (live[k] !== undefined) out[k] = live[k];
  });
  return { summary: out, live_at: new Date(live.at).toISOString() };
}

// Strava ids become 64-bit after 01/06/2027 (e-mail of 17/11/2026). JSON numbers above 2^53 lose
// digits, so the id is taken from id_str (same value as text) whenever Strava sends it.
// deno-lint-ignore no-explicit-any
function idOf(o: any): string { return o?.id_str != null && o.id_str !== '' ? String(o.id_str) : String(o?.id ?? ''); }

// Same shape the page already understood (id, sport_type, start_local, summary…).
// deno-lint-ignore no-explicit-any
function mapActivity(a: any) {
  const tags: string[] = [];
  const w = a.workout_type;
  if (w === 1 || w === 11) tags.push('Race');
  if (w === 2) tags.push('LongRun');
  if (w === 3 || w === 12) tags.push('Workout');
  return {
    id: idOf(a),
    name: a.name ?? '',
    sport_type: a.sport_type || a.type,
    start_local: String(a.start_date_local ?? '').replace(/Z$/, ''),
    is_trainer: a.trainer === true,
    activity_tags: tags,
    location_summary: '',
    latlng: Array.isArray(a.start_latlng) && a.start_latlng.length === 2
      ? [Math.round(a.start_latlng[0] * 100) / 100, Math.round(a.start_latlng[1] * 100) / 100] : null,
    summary: {
      distance: a.distance ?? 0,
      moving_time: a.moving_time ?? 0,
      elapsed_time: a.elapsed_time ?? 0,
      relative_effort: typeof a.suffer_score === 'number' ? Math.round(a.suffer_score) : null,
      avg_cadence: typeof a.average_cadence === 'number' ? a.average_cadence : null,
      avg_hr: typeof a.average_heartrate === 'number' ? Math.round(a.average_heartrate) : null,
    },
  };
}

async function listActivities(aid: number, after: number | null) {
  const out: unknown[] = [];
  let partial = false;
  for (let page = 1; page <= 15; page++) {
    const q = '/athlete/activities?per_page=200&page=' + page + (after ? '&after=' + after : '');
    let batch: unknown;
    try {
      batch = await stravaGet(aid, q);
    } catch (e) {
      if (page > 1 && e instanceof HttpError && e.code === 'rate_limited') { partial = true; break; }
      throw e;
    }
    if (!Array.isArray(batch)) throw new HttpError(502, 'shape');
    batch.forEach((a) => out.push(mapActivity(a)));
    if (batch.length < 200) break;
  }
  return { activities: out, has_next_page: false, partial };
}

// ---------- joining the group from the Conferência (08/12/2026) ----------
// Accounts that never show up as "Pessoas novas" (1 = test account made while building the app).
const NEVER_PENDING = [1];
// deno-lint-ignore no-explicit-any
function groupIdsOf(v: any): number[] {
  return (Array.isArray(v?.athlete_ids) ? v.athlete_ids : v?.athlete_id ? [v.athlete_id] : []).map(Number).filter((x: number) => x > 0);
}
// Connected accounts that are not in the owner's group and were not set aside with "Não é do grupo".
// deno-lint-ignore no-explicit-any
function pendingPeople(aths: any[], groupIds: number[], ignored: number[]) {
  return (aths ?? [])
    .filter((a) => !groupIds.includes(Number(a.athlete_id)) && !ignored.includes(Number(a.athlete_id)) && !NEVER_PENDING.includes(Number(a.athlete_id)))
    .map((a) => ({ id: Number(a.athlete_id), firstname: a.firstname ?? null, lastname: a.lastname ?? null, created_at: a.created_at ?? null }))
    .sort((a, b) => (String(a.created_at) < String(b.created_at) ? 1 : -1));
}
/* The config/partner of every member after someone joins: each one lists all the others, and all
   share the same "since" (entry dates), now with the new person's. Pure, so the tests check it. */
// deno-lint-ignore no-explicit-any
function groupAfterAdd(ownerId: number, ownerPartner: any, newId: number, since: string): Record<string, any> {
  const members = [ownerId, ...groupIdsOf(ownerPartner).filter((x) => x !== ownerId)];
  if (members.includes(newId)) throw new HttpError(409, 'already_in_group');
  if (members.length >= 10) throw new HttpError(400, 'group_full');
  const all = [...members, newId];
  const sinceAll = { ...(ownerPartner?.since && typeof ownerPartner.since === 'object' ? ownerPartner.since : {}), [String(newId)]: since };
  // deno-lint-ignore no-explicit-any
  const out: Record<string, any> = {};
  all.forEach((m) => { out[String(m)] = { since: sinceAll, athlete_ids: all.filter((x) => x !== m) }; });
  return out;
}
// "this month" counts from today; "next month" from its first day (Brazil time).
function sinceFor(when: string): string {
  const today = todayBR();
  if (when === 'now') return today;
  const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7));
  return m === 12 ? (y + 1) + '-01-01' : y + '-' + String(m + 1).padStart(2, '0') + '-01';
}

async function handle(req: Request, path: string, url: URL): Promise<Response> {
  if (path === '/auth' && req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const code = String(b.code ?? '');
    const scope = String(b.scope ?? '');
    if (!code) throw new HttpError(400, 'bad_request');
    if (!scope.includes('activity:read')) throw new HttpError(400, 'scope');
    if (!CLIENT_SECRET) throw new HttpError(500, 'not_configured');
    const { ok, t } = await stravaOAuth({ grant_type: 'authorization_code', code });
    if (!ok || !t.access_token || !t.athlete) throw new HttpError(400, 'auth_failed');
    const ath = t.athlete;
    // Athlete ids travel as numbers all over this server and the app. Today's accounts are far below
    // 2^53; a new account with a 64-bit id (after 01/06/2027) would get mixed up, so it is refused
    // with a clear code instead of saving it wrong.
    const athId = idOf(ath);
    if (!/^\d{1,15}$/.test(athId)) throw new HttpError(400, 'athlete_id_too_big');
    const before = await sb.from('athletes').select('athlete_id').eq('athlete_id', Number(athId)).maybeSingle();
    const { error } = await sb.from('athletes').upsert({
      athlete_id: Number(athId), firstname: ath.firstname ?? null, lastname: ath.lastname ?? null,
      profile: ath.profile_medium ?? ath.profile ?? null,
      access_token: t.access_token, refresh_token: t.refresh_token, expires_at: t.expires_at,
      scope, updated_at: new Date().toISOString(),
    });
    if (error) throw new HttpError(500, 'db_error', error.message);
    const session = newToken();
    const ins = await sb.from('sessions').insert({ token_hash: await sha256(session), athlete_id: Number(athId) });
    if (ins.error) throw new HttpError(500, 'db_error', ins.error.message);
    // Someone connected for the first time (08/12/2026): the owner gets a push, so he can add them
    // to the group without waiting to be told. Only on the very first connection, never for the owner.
    if (!before.error && !before.data && !ADMIN_IDS.includes(Number(athId))) {
      const who = String(ath.firstname ?? '').trim() || 'Uma pessoa nova';
      const note = Promise.all(ADMIN_IDS.map((adm) => sendPush(adm, { title: 'Nova pessoa no Recordes', body: who + ' conectou o Strava. Toque pra colocar no grupo.', tag: 'conta-nova', open: 'conferencia' })))
        .catch((e) => console.error('conta nova', e));
      // deno-lint-ignore no-explicit-any
      const er = (globalThis as any).EdgeRuntime;
      if (er?.waitUntil) er.waitUntil(note); else await note;
    }
    return json(req, { session, athlete: { id: Number(athId), firstname: ath.firstname, lastname: ath.lastname, profile: ath.profile_medium ?? null } });
  }

  if (path === '/webhook' && req.method === 'GET') {
    // Strava's subscription handshake.
    const sys = await systemDoc('webhook');
    if (url.searchParams.get('hub.mode') !== 'subscribe' || !sys?.verify || url.searchParams.get('hub.verify_token') !== sys.verify) {
      throw new HttpError(403, 'forbidden');
    }
    return json(req, { 'hub.challenge': url.searchParams.get('hub.challenge') ?? '' });
  }
  if (path === '/webhook' && req.method === 'POST') {
    const ev = await req.json().catch(() => null);
    const sys = await systemDoc('webhook');
    if (ev && sys?.id && Number(ev.subscription_id) === Number(sys.id) && ev.object_type === 'activity') {
      const aid = Number(ev.owner_id);
      const work = (async () => {
        const { data } = await sb.from('athletes').select('athlete_id').eq('athlete_id', aid).maybeSingle();
        if (data) await refreshLive(aid);
      })().catch((e) => console.error('webhook', e));
      // Strava wants an answer within 2 seconds; the work goes on in the background.
      // deno-lint-ignore no-explicit-any
      const er = (globalThis as any).EdgeRuntime;
      if (er?.waitUntil) er.waitUntil(work); else await work;
    }
    return json(req, { ok: true });
  }

  if (path.startsWith('/cron/') && req.method === 'POST') {
    // The token lives only in the database (Vault); here we compare its hash.
    const tok = req.headers.get('x-cron-secret') ?? '';
    const sys = await systemDoc('cron');
    if (tok.length < 32 || !sys?.hash || sys.hash !== await sha256(tok)) throw new HttpError(401, 'no_session');
  }
  if (path === '/cron/push' && req.method === 'POST') {
    const day = brNow().getUTCDay();
    if (day < 4) return json(req, { skipped: 'day' });
    const { data } = await sb.from('docs').select('athlete_id').eq('col', 'config').eq('id', 'push');
    let sent = 0, none = 0, fail = 0;
    await Promise.all((data ?? []).map(async (row) => {
      const aid = Number(row.athlete_id);
      try {
        const st = await weekStatus(aid);
        const msg = st.paused ? null : reminderText(day, st.thisWeek, st.streak);
        if (!msg) { none++; return; }
        const r = await sendPush(aid, { ...msg, tag: 'constancia' });
        sent += r.sent; fail += r.failed;
      } catch (_) { fail++; }
    }));
    return json(req, { sent, none, fail });
  }
  if (path === '/cron/webhook-setup' && req.method === 'POST') {
    // Creates (once) the Strava push subscription that feeds /webhook.
    const cur = await systemDoc('webhook');
    if (cur?.id) return json(req, { id: cur.id, existing: true });
    const verify = newToken();
    await sb.from('docs').upsert({ athlete_id: 0, col: 'system', id: 'webhook', data: { verify }, updated_at: new Date().toISOString() });
    const r = await fetch(STRAVA + '/push_subscriptions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, callback_url: FN_URL + '/webhook', verify_token: verify }),
    });
    const t = await r.json().catch(() => ({}));
    if (!r.ok || !t.id) return json(req, { ok: false, status: r.status, body: t }, 502);
    await sb.from('docs').upsert({ athlete_id: 0, col: 'system', id: 'webhook', data: { verify, id: t.id }, updated_at: new Date().toISOString() });
    return json(req, { ok: true, id: t.id });
  }
  if (path === '/cron/news' && req.method === 'POST') {
    // App updates (17/11/2026): system/news holds { ver, title, body, only?, force?, sent }. One push per
    // person per version, only to whoever still runs an older app (summary.app), between 8h and 21h.
    // Tapping it reloads the app on the new version.
    const h = brNow().getUTCHours();
    if (h < 8 || h > 21) return json(req, { skipped: 'hour' });
    // Two slots: "news" (the update of the day) and "news-next" (a notice prepared ahead with "from",
    // like the January 2027 rules), so preparing one never cancels the other.
    const { data } = await sb.from('docs').select('athlete_id, data').eq('col', 'config').eq('id', 'summary');
    const out: Record<string, unknown> = {};
    for (const slot of ['news', 'news-next']) {
      // deno-lint-ignore no-explicit-any
      const news: any = await systemDoc(slot);
      if (!news?.ver || !news?.body) { out[slot] = { skipped: 'none' }; continue; }
      // "from" (Brazil time, YYYY-MM-DDTHH:mm): a notice prepared ahead goes out only from then on.
      if (typeof news.from === 'string' && brNow().toISOString().slice(0, 16) < news.from) { out[slot] = { skipped: 'not_yet' }; continue; }
      const done: Record<string, string> = news.sent && typeof news.sent === 'object' ? { ...news.sent } : {};
      const only: number[] | null = Array.isArray(news.only) ? news.only.map(Number) : null;
      let sent = 0, upToDate = 0;
      for (const row of data ?? []) {
        const aid = Number(row.athlete_id);
        if ((only && !only.includes(aid)) || done[String(aid)]) continue;
        // deno-lint-ignore no-explicit-any
        const app = (row.data as any)?.app;
        if (!news.force && typeof app === 'string' && app >= news.ver) { upToDate++; continue; }
        const r = await sendPush(aid, { title: news.title || 'Recordes atualizado', body: news.body, tag: slot === 'news' ? 'novidade' : 'novidade-2', reload: true });
        if (r.sent) { done[String(aid)] = new Date().toISOString(); sent++; }
      }
      if (sent) await sb.from('docs').upsert({ athlete_id: 0, col: 'system', id: slot, data: { ...news, sent: done }, updated_at: new Date().toISOString() });
      out[slot] = { sent, upToDate };
    }
    return json(req, out);
  }
  if (path === '/cron/nudge' && req.method === 'POST') {
    // A run the app hasn't seen for a day: one push asking to open it, once per run.
    const { data } = await sb.from('docs').select('athlete_id, data').eq('col', 'config').eq('id', 'live');
    let sent = 0, fail = 0;
    const limit = new Date(brNow().getTime() - 20 * 3600 * 1000).toISOString().slice(0, 16);
    await Promise.all((data ?? []).map(async (row) => {
      try {
        const aid = Number(row.athlete_id);
        // deno-lint-ignore no-explicit-any
        const lv: any = row.data;
        const sm = (await configDoc(aid, 'summary'))?.data;
        if (!lv?.newest || !sm || lv.base !== sm.at || lv.nudged === lv.newest || lv.newest > limit) return;
        const d = lv.newest.slice(8, 10) + '/' + lv.newest.slice(5, 7);
        const r = await sendPush(aid, { title: 'Treino novo no Strava', body: 'Abre o Recordes pra contar o treino de ' + d + ' no placar.', tag: 'dupla' });
        sent += r.sent;
        await sb.from('docs').upsert({ athlete_id: aid, col: 'config', id: 'live', data: { ...lv, nudged: lv.newest }, updated_at: new Date().toISOString() });
      } catch (_) { fail++; }
    }));
    return json(req, { sent, fail });
  }
  if (path === '/cron/live' && req.method === 'POST') {
    // Moves every live summary forward (missed webhooks, hand-made adjustments).
    const { data } = await sb.from('docs').select('athlete_id').eq('col', 'config').eq('id', 'summary');
    let ok = 0, fail = 0;
    await Promise.all((data ?? []).map(async (row) => {
      try { await refreshLive(Number(row.athlete_id)); ok++; } catch (_) { fail++; }
    }));
    // Daily cleanup of sessions nobody used for 90 days (they no longer open anything anyway).
    const cut = new Date(Date.now() - SESSION_DAYS * 86400 * 1000).toISOString();
    const del = await sb.from('sessions').delete({ count: 'exact' }).lt('last_seen', cut);
    return json(req, { ok, fail, sessionsRemoved: del.count ?? 0 });
  }
  if (path === '/cron/close' && req.method === 'POST') {
    // The month's final score waits for everyone in the group to open the app (any day of the
    // next month). Remind whoever hasn't published last month's closing yet: days 1, 4, 7, 10,
    // 15, 20 and 25.
    const now = brNow(), dom = now.getUTCDate();
    if (![1, 4, 7, 10, 15, 20, 25].includes(dom)) return json(req, { skipped: 'day' });
    const pd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const pm = pd.toISOString().slice(0, 7);
    const MON = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
    const { data } = await sb.from('docs').select('athlete_id, data').eq('col', 'config').eq('id', 'partner');
    let sent = 0, done = 0, fail = 0;
    await Promise.all((data ?? []).map(async (row) => {
      try {
        const aid = Number(row.athlete_id);
        // deno-lint-ignore no-explicit-any
        const p: any = row.data;
        const ids = Array.isArray(p?.athlete_ids) ? p.athlete_ids : p?.athlete_id ? [p.athlete_id] : [];
        if (!ids.length) return;
        const sm = (await configDoc(aid, 'summary'))?.data;
        if (sm?.prev?.month === pm) { done++; return; }
        const r = await sendPush(aid, { title: 'Fechamento de ' + MON[pd.getUTCMonth()], body: 'Abre o Recordes pra fechar seu ' + MON[pd.getUTCMonth()] + ' e sair o resultado final do grupo.', tag: 'fechamento' });
        sent += r.sent;
      } catch (_) { fail++; }
    }));
    return json(req, { sent, done, fail });
  }
  if (path === '/cron/weights' && req.method === 'POST') {
    const { data } = await sb.from('athletes').select('athlete_id, scope').like('scope', '%profile:read_all%');
    let ok = 0, fail = 0;
    await Promise.all((data ?? []).map(async (row) => {
      try { await snapshotWeight(Number(row.athlete_id), String(row.scope ?? '')); ok++; } catch (_) { fail++; }
    }));
    return json(req, { ok, fail });
  }

  const aid = await athleteFromSession(req);

  if (path === '/push/key' && req.method === 'GET') {
    return json(req, { publicKey: (await vapid()).publicKey });
  }
  if (path === '/push/subscribe' && req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const sub = b?.subscription;
    if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
      throw new HttpError(400, 'bad_request');
    }
    const subs = (await readSubs(aid)).filter((x) => x.endpoint !== sub.endpoint);
    subs.push({ endpoint: sub.endpoint, keys: { p256dh: String(sub.keys.p256dh), auth: String(sub.keys.auth) }, at: new Date().toISOString() });
    await writeSubs(aid, subs.slice(-5));
    const r = await sendPush(aid, { title: 'Notificações ligadas', body: 'Vão chegar notificações quando faltar treino na semana, quando um treino novo não entrar no placar e no fechamento do mês.', tag: 'teste' });
    return json(req, { ok: true, ...r });
  }
  if (path === '/push/unsubscribe' && req.method === 'POST') {
    const b = await req.json().catch(() => ({}));
    const subs = (await readSubs(aid)).filter((x) => x.endpoint !== String(b?.endpoint ?? ''));
    await writeSubs(aid, subs);
    return json(req, { ok: true });
  }
  if (path === '/me' && req.method === 'GET') {
    const { data } = await sb.from('athletes').select('athlete_id, firstname, lastname, profile, scope').eq('athlete_id', aid).maybeSingle();
    if (!data) throw new HttpError(401, 'needs_reauth');
    return json(req, { athlete: { id: data.athlete_id, firstname: data.firstname, lastname: data.lastname, profile: data.profile, scope: data.scope ?? '' } });
  }
  if (path === '/weight' && req.method === 'GET') {
    const { data } = await sb.from('athletes').select('scope').eq('athlete_id', aid).maybeSingle();
    return json(req, await snapshotWeight(aid, String(data?.scope ?? '')));
  }
  if (path === '/activities' && req.method === 'GET') {
    const after = Number(url.searchParams.get('after')) || null;
    return json(req, await listActivities(aid, after));
  }
  if (path === '/streams' && req.method === 'GET') {
    const id = url.searchParams.get('id') ?? '';
    if (!/^\d{1,20}$/.test(id)) throw new HttpError(400, 'bad_request');
    // Treino do dia also asks for heart rate and speed; anything else falls back to time and distance.
    const ok = ['time', 'distance', 'heartrate', 'velocity_smooth'];
    const keys = (url.searchParams.get('keys') ?? '').split(',').filter((k) => ok.includes(k));
    return json(req, await stravaGet(aid, '/activities/' + id + '/streams?keys=' + (keys.length ? keys.join(',') : 'time,distance') + '&key_by_type=true'));
  }
  if (path === '/desc' && req.method === 'GET') {
    // Strava descriptions of up to 10 of the athlete's own activities (the list has none).
    const ids = (url.searchParams.get('ids') ?? '').split(',').filter((x) => /^\d{1,20}$/.test(x)).slice(0, 10);
    const descs: Record<string, string> = {};
    for (const id of ids) {
      try {
        // deno-lint-ignore no-explicit-any
        const a: any = await stravaGet(aid, '/activities/' + id);
        descs[id] = String(a?.description ?? '').slice(0, 300);
      } catch (e) {
        if (e instanceof HttpError && e.code === 'not_found') { descs[id] = ''; continue; }
        break;
      }
    }
    return json(req, { descs });
  }
  if (path === '/docs' && req.method === 'GET') {
    const { data, error } = await sb.from('docs').select('col, id, data').eq('athlete_id', aid);
    if (error) throw new HttpError(500, 'db_error', error.message);
    return json(req, { docs: data ?? [] });
  }
  if (path === '/docs' && req.method === 'PUT') {
    const b = await req.json().catch(() => null);
    const items = b && Array.isArray(b.items) ? b.items : b ? [b] : [];
    if (!items.length || items.length > 100) throw new HttpError(400, 'bad_request');
    const rows = items.map((it: { col?: string; id?: string; data?: unknown }) => {
      if (!COLS.includes(String(it.col)) || !/^[A-Za-z0-9_-]{1,40}$/.test(String(it.id)) || !it.data || typeof it.data !== 'object' ||
          (it.col === 'config' && PROTECTED_CONFIG.includes(String(it.id)))) {
        throw new HttpError(400, 'bad_request');
      }
      if (JSON.stringify(it.data).length > 60000) throw new HttpError(413, 'too_large');
      return { athlete_id: aid, col: it.col, id: it.id, data: it.data, updated_at: new Date().toISOString() };
    });
    const { error } = await sb.from('docs').upsert(rows);
    if (error) throw new HttpError(500, 'db_error', error.message);
    return json(req, { ok: true });
  }
  if (path === '/partner' && req.method === 'GET') {
    // config/partner (set by the owner, never by the app) holds athlete_id or athlete_ids.
    // Someone shows up only when both sides list each other. One person = Dupla, two or more = Grupo.
    // deno-lint-ignore no-explicit-any
    const idsOf = (v: any): number[] => (Array.isArray(v?.athlete_ids) ? v.athlete_ids : v?.athlete_id ? [v.athlete_id] : [])
      .map(Number).filter((x: number) => x > 0);
    const mine = await sb.from('docs').select('data').eq('athlete_id', aid).eq('col', 'config').eq('id', 'partner').maybeSingle();
    const want = idsOf(mine.data?.data).filter((x) => x !== aid).slice(0, 9);
    if (!want.length) return json(req, { partner: null, group: [] });
    const [theirs, sums, aths] = await Promise.all([
      sb.from('docs').select('athlete_id, data').in('athlete_id', want).eq('col', 'config').eq('id', 'partner'),
      sb.from('docs').select('athlete_id, data, updated_at').in('athlete_id', want).eq('col', 'config').eq('id', 'summary'),
      sb.from('athletes').select('athlete_id, firstname, lastname, profile').in('athlete_id', want),
    ]);
    const lives = await sb.from('docs').select('athlete_id, data').in('athlete_id', want).eq('col', 'config').eq('id', 'live');
    // Upcoming races straight from config/races, so a race added for someone shows up for the
    // group right away, without waiting for that person to open the app and publish a summary.
    const racesQ = await sb.from('docs').select('athlete_id, data').in('athlete_id', want).eq('col', 'config').eq('id', 'races');
    // Short name each person picked in the app (config/settings.nick, up to 5 letters) for the tight
    // spots of the board. Only the nick leaves settings: sex and birth date stay private.
    const setsQ = await sb.from('docs').select('athlete_id, data').in('athlete_id', want).eq('col', 'config').eq('id', 'settings');
    // deno-lint-ignore no-explicit-any
    const nickOf = (pid: number) => { const v: any = (setsQ.data ?? []).find((r) => Number(r.athlete_id) === pid)?.data; const n = String(v?.nick ?? '').trim().slice(0, 5); return n || null; };
    const today = todayBR();
    // deno-lint-ignore no-explicit-any
    const upcoming = (v: any) => (Array.isArray(v?.races) ? v.races : [])
      // deno-lint-ignore no-explicit-any
      .filter((r: any) => r && typeof r.date === 'string' && r.date >= today && Number(r.km) > 0)
      // deno-lint-ignore no-explicit-any
      .map((r: any) => ({ date: r.date, short: String(r.short || r.name || 'Prova'), km: Number(r.km), local: String(r.local ?? '').slice(0, 80) }))
      // deno-lint-ignore no-explicit-any
      .sort((a: any, b: any) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)).slice(0, 4);
    const mutual = want.filter((pid) => (theirs.data ?? []).some((r) => Number(r.athlete_id) === pid && idsOf(r.data).includes(aid)));
    const group = mutual.map((pid) => {
      const sm = (sums.data ?? []).find((r) => Number(r.athlete_id) === pid);
      const at = (aths.data ?? []).find((r) => Number(r.athlete_id) === pid);
      const lv = (lives.data ?? []).find((r) => Number(r.athlete_id) === pid);
      const m = mergeLive(sm?.data ?? null, lv?.data ?? null);
      const rc = (racesQ.data ?? []).find((r) => Number(r.athlete_id) === pid);
      // profile: the Strava photo, for the group's faces (visual 2026-12).
      return { id: pid, firstname: at?.firstname ?? null, lastname: at?.lastname ?? null, profile: at?.profile ?? null, nick: nickOf(pid), summary: m.summary, updated_at: sm?.updated_at ?? null, live_at: m.live_at,
        races: rc ? upcoming(rc.data) : null };
    });
    return json(req, { partner: group[0] ?? null, group });
  }
  if (path === '/admin' && req.method === 'GET') {
    // Conferência: read-only view for the app's owner of what is saved for each person in their
    // group. Leaves out weight, activities, locations and the reasons for paused weeks.
    if (!ADMIN_IDS.includes(aid)) throw new HttpError(403, 'forbidden');
    // deno-lint-ignore no-explicit-any
    const idsOf = (v: any): number[] => (Array.isArray(v?.athlete_ids) ? v.athlete_ids : v?.athlete_id ? [v.athlete_id] : [])
      .map(Number).filter((x: number) => x > 0);
    const mine = await configDoc(aid, 'partner');
    const ids = [aid, ...idsOf(mine?.data).filter((x) => x !== aid)].slice(0, 10);
    const [aths, docs] = await Promise.all([
      sb.from('athletes').select('athlete_id, firstname').in('athlete_id', ids),
      sb.from('docs').select('athlete_id, id, data, updated_at').in('athlete_id', ids).eq('col', 'config')
        .in('id', ['summary', 'live', 'races', 'metas', 'pauses', 'push', 'errors']),
    ]);
    // deno-lint-ignore no-explicit-any
    const doc = (pid: number, id: string): any => (docs.data ?? []).find((r) => Number(r.athlete_id) === pid && r.id === id)?.data ?? null;
    const people = ids.map((pid) => {
      const m = mergeLive(doc(pid, 'summary'), doc(pid, 'live'));
      const sm = m.summary ? { ...m.summary } : null;
      if (sm) { delete sm.runs; delete sm.runsAll; delete sm.actDays; }
      // deno-lint-ignore no-explicit-any
      const goals: Record<string, any> = {};
      // deno-lint-ignore no-explicit-any
      Object.entries(doc(pid, 'metas')?.goals ?? {}).forEach(([k, g]: [string, any]) => {
        goals[k] = { hi: g?.hi ?? null, lo: g?.lo ?? null, baseT: g?.baseT ?? null, baseDate: g?.baseDate ?? null, baseKind: g?.baseKind ?? null };
      });
      // deno-lint-ignore no-explicit-any
      const races = (doc(pid, 'races')?.races ?? []).map((r: any) => ({
        date: r?.date, name: r?.name, short: r?.short, km: r?.km, time: r?.time ?? '', local: r?.local ?? '', bib: r?.bib ?? '', chip: r?.chip ?? 0,
      }));
      return {
        id: pid,
        firstname: (aths.data ?? []).find((r) => Number(r.athlete_id) === pid)?.firstname ?? null,
        summary: sm, live_at: m.live_at, races, goals,
        pauses: Object.keys(doc(pid, 'pauses')?.weeks ?? {}),
        push: Array.isArray(doc(pid, 'push')?.subs) ? doc(pid, 'push').subs.length : 0,
        // deno-lint-ignore no-explicit-any
        errors: (Array.isArray(doc(pid, 'errors')?.items) ? doc(pid, 'errors').items : []).map((x: any) => ({ msg: x.msg, page: x.page, src: x.src, line: x.line, ver: x.ver, n: x.n, last: x.last })),
      };
    });
    // People who connected and are not in the group yet ("Pessoas novas").
    const [allAths, adm] = await Promise.all([
      sb.from('athletes').select('athlete_id, firstname, lastname, created_at'),
      systemDoc('admin'),
    ]);
    const ignored = Array.isArray(adm?.ignored) ? adm.ignored.map(Number) : [];
    return json(req, { people, pending: pendingPeople(allAths.data ?? [], ids, ignored) });
  }
  if (path === '/admin/add' && req.method === 'POST') {
    // "Colocar no grupo": writes config/partner of every member at once (the app can't write it).
    if (!ADMIN_IDS.includes(aid)) throw new HttpError(403, 'forbidden');
    const b = await req.json().catch(() => ({}));
    const newId = Number(b?.id);
    const when = b?.when === 'now' ? 'now' : 'next';
    if (!(newId > 0) || NEVER_PENDING.includes(newId) || newId === aid) throw new HttpError(400, 'bad_request');
    const who = await sb.from('athletes').select('athlete_id, firstname').eq('athlete_id', newId).maybeSingle();
    if (who.error) throw new HttpError(500, 'db_error', who.error.message);
    if (!who.data) throw new HttpError(404, 'not_found');
    const since = sinceFor(when);
    const docs = groupAfterAdd(aid, (await configDoc(aid, 'partner'))?.data ?? null, newId, since);
    const at = new Date().toISOString();
    const { error } = await sb.from('docs').upsert(Object.keys(docs).map((m) => ({ athlete_id: Number(m), col: 'config', id: 'partner', data: docs[m], updated_at: at })));
    if (error) throw new HttpError(500, 'db_error', error.message);
    return json(req, { ok: true, id: newId, since, members: Object.keys(docs).map(Number) });
  }
  if (path === '/admin/ignore' && req.method === 'POST') {
    // "Não é do grupo": the person stops showing up in "Pessoas novas". Nothing else changes.
    if (!ADMIN_IDS.includes(aid)) throw new HttpError(403, 'forbidden');
    const b = await req.json().catch(() => ({}));
    const id = Number(b?.id);
    if (!(id > 0)) throw new HttpError(400, 'bad_request');
    const adm = (await systemDoc('admin')) ?? {};
    const ignored = Array.isArray(adm.ignored) ? adm.ignored.map(Number) : [];
    if (!ignored.includes(id)) ignored.push(id);
    await sb.from('docs').upsert({ athlete_id: 0, col: 'system', id: 'admin', data: { ...adm, ignored }, updated_at: new Date().toISOString() });
    return json(req, { ok: true });
  }
  if (path === '/log' && req.method === 'POST') {
    // Errors the app hit on this person's phone (window.onerror / unhandled promise). Kept in
    // config/errors, grouped by message and place, last 30 kinds; read only by the Conferência.
    const b = await req.json().catch(() => ({}));
    const cut = (v: unknown, n: number) => String(v ?? '').replace(/[\u0000-\u001f]+/g, ' ').slice(0, n);
    const msg = cut(b?.msg, 300);
    if (!msg) throw new HttpError(400, 'bad_request');
    const e = { msg, src: cut(b?.src, 80), line: Number(b?.line) || 0, page: cut(b?.page, 20), ver: cut(b?.ver, 20), stack: cut(b?.stack, 600) };
    const k = e.page + '|' + e.src + '|' + e.line + '|' + e.msg;
    const now = new Date().toISOString();
    const cur = (await configDoc(aid, 'errors'))?.data;
    // deno-lint-ignore no-explicit-any
    const items: any[] = Array.isArray(cur?.items) ? cur.items : [];
    const hit = items.find((x) => x?.k === k);
    if (hit) { hit.n = (Number(hit.n) || 1) + 1; hit.last = now; hit.ver = e.ver; hit.stack = e.stack; }
    else items.push({ k, ...e, n: 1, first: now, last: now });
    items.sort((x, y) => (x.last < y.last ? 1 : -1));
    await sb.from('docs').upsert({ athlete_id: aid, col: 'config', id: 'errors', data: { items: items.slice(0, 30) }, updated_at: now });
    return json(req, { ok: true });
  }
  if (path === '/logout' && req.method === 'POST') {
    const tok = req.headers.get('x-session') ?? '';
    await sb.from('sessions').delete().eq('token_hash', await sha256(tok));
    return json(req, { ok: true });
  }
  throw new HttpError(404, 'no_route');
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  const url = new URL(req.url);
  const path = url.pathname.replace(/^.*?\/api(?=\/|$)/, '') || '/';
  try {
    return await handle(req, path, url);
  } catch (e) {
    if (e instanceof HttpError) {
      return json(req, { error: { code: e.code, message: e.message === e.code ? '' : e.message, retryable: e.status === 429 || e.status >= 500, ...e.extra } }, e.status);
    }
    console.error(e);
    return json(req, { error: { code: 'server_error', message: String((e as Error)?.message ?? e), retryable: true } }, 500);
  }
});
