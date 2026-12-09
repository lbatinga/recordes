// Janeiro de 2027 sem depender do Claude (08/12/2026): a semana passa a contar caminhada (bolinhas,
// sequência, lembrete), o app mostra as regras novas uma vez e a notificação de janeiro já fica pronta.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { loadApp, loadServer, act, stravaAct } = require('./harness');

const AID = 555;
const walk = (start, km, time) => stravaAct({ start, type: 'Walk', km, time });

test('servidor: lembrete conta caminhada de 2 km ou 20 min só a partir de janeiro de 2027', async () => {
  // Quinta 31/12/2026: semana de 27/12 com uma corrida e duas caminhadas (uma curta demais).
  const acts = [stravaAct({ start: '2026-12-28' }), walk('2026-12-29', 2.1, 1500), walk('2026-12-30', 1.2, 900)];
  const dez = loadServer('2026-12-31T17:00:00-03:00', { strava: { [AID]: acts } });
  assert.equal((await dez.weekStatus(AID)).thisWeek, 1, 'em dezembro, só corrida');
  const jan = loadServer('2027-01-02T17:00:00-03:00', { strava: { [AID]: acts.concat([walk('2027-01-01', 0.8, 1300)]) } });
  assert.equal((await jan.weekStatus(AID)).thisWeek, 3, 'em janeiro: corrida + caminhada de 2,1 km + caminhada de 21 min');
});

test('servidor: aviso preparado com "from" só sai a partir da data e hora marcadas', async () => {
  const tok = 'x'.repeat(40);
  const hash = crypto.createHash('sha256').update(tok).digest('hex');
  const mk = (now) => {
    const srv = loadServer(now, { docs: {
      '0|system|cron': { hash },
      '0|system|news-next': { ver: '2027-01-01', from: '2027-01-01T09:00', force: true, title: 'Regras novas no Grupo', body: 'b', sent: {} },
    } });
    srv.ev(`sb.from = (function(orig){ return function(t){ var q = orig(t); if (t === 'docs') { var th = q.then; q.then = function(res){ return Promise.resolve({ data: [{ athlete_id: 7, data: { app: '2027-02-01a' } }], error: null }).then(res); }; } return q; }; })(sb.from)`);
    srv.ev(`globalThis.__push = []; sendPush = async function(aid, m){ __push.push(aid); return { sent: 1, failed: 0 }; }`);
    return srv;
  };
  const call = (srv) => srv.ev(`(async () => { const r = await handle({ method: 'POST', headers: { get: (k) => k === 'x-cron-secret' ? '${tok}' : '' } }, '/cron/news', new URL('http://x/api/cron/news')); return JSON.parse(r.body); })()`);
  let srv = mk('2026-12-31T10:00:00-03:00');
  assert.equal((await call(srv))['news-next'].skipped, 'not_yet');
  srv = mk('2027-01-01T08:30:00-03:00');
  assert.equal((await call(srv))['news-next'].skipped, 'not_yet');
  srv = mk('2027-01-01T09:15:00-03:00');
  assert.equal((await call(srv))['news-next'].sent, 1, 'force: vai mesmo pra quem já tem app novo');
});

function app(now, extra) {
  const a = loadApp(now);
  const acts = [act({ start: '2026-12-28' }), act({ start: '2026-12-29T07:00:00', type: 'Walk', name: 'Caminhada', km: 2.3, time: 1700 })].concat(extra || []);
  a.setActivities(acts, { me: { id: 1, firstname: 'Lucas' }, group: [{ id: 2, firstname: 'Lidiane', summary: { v: 12 } }] });
  return a;
}

test('app: bolinhas e sequência contam caminhada só a partir de janeiro; o resumo leva o mesmo número', () => {
  let a = app('2026-12-31T10:00:00');
  assert.equal(a.ev('buildSummary().thisWeek'), 1);
  a = app('2027-01-01T10:00:00');
  assert.equal(a.ev('buildSummary().thisWeek'), 2);
  assert.equal(a.ev('streakInfo(withWeekWalks(state.sessions)).thisWeek'), 2);
});

test('app: aviso das regras novas aparece uma vez, só em janeiro e só pra quem está num grupo', () => {
  const a = app('2026-12-31T10:00:00');
  a.ev(`db = true; SETTINGS = {}; globalThis.__put = []; putDoc = function(c, i, d){ __put.push([c, i, JSON.stringify(d)]); }; flushDocs = function(){};`);
  assert.equal(a.ev('rules27Due()'), false, 'dezembro: nada');
  a.setNow('2027-01-01T10:00:00');
  a.ev(`db = true; SETTINGS = {};`);
  assert.equal(a.ev('rules27Due()'), true);
  a.ev('showRules27()');
  assert.equal(a.ev('rules27Due()'), false, 'uma vez por abertura');
  assert.deepEqual(a.json('__put[0].slice(0, 2)'), ['config', 'settings']);
  assert.match(a.ev('__put[0][2]'), /"rules27":1/);
  assert.match(a.ev('rules27Html()'), /Caminhada conta/);
  const b = app('2027-01-01T10:00:00');
  b.ev(`db = true; SETTINGS = { rules27: 1 };`);
  assert.equal(b.ev('rules27Due()'), false, 'quem já viu não vê de novo');
  const c = app('2027-01-01T10:00:00');
  c.ev(`db = true; SETTINGS = {}; group = [];`);
  assert.equal(c.ev('rules27Due()'), false, 'sem grupo, sem aviso');
});

test('quem só caminha: Início e Conquistas com caminhada já em dezembro; Recordes explica que é das corridas', () => {
  const a = loadApp('2026-12-10T10:00:00');
  a.setActivities([act({ start: '2026-12-07T07:00:00', type: 'Walk', name: 'Caminhada', km: 3, time: 2250 }),
    act({ start: '2026-12-09T07:00:00', type: 'Walk', name: 'Caminhada', km: 2.4, time: 1900 })], { me: { id: 555, firstname: 'Jheffeson' } });
  a.ev('view = "inicio"'); let h = a.ev('body()');
  assert.match(h, /Última caminhada/);
  assert.doesNotMatch(h, /passa a contar na semana e na Constância do Grupo em janeiro de 2027/, 'o aviso de dezembro fica só junto da semana');
  assert.match(h, /2 caminhadas fora da conta: caminhada passa a contar em janeiro/);
  a.ev('view = "conquistas"'); h = a.ev('body()');
  assert.match(h, /aria-label="Constância"/); assert.doesNotMatch(h, /Nenhum treino ainda/);
  a.ev('view = "recordes"'); h = a.ev('body()');
  assert.match(h, /Nenhuma corrida ainda/);
  a.setNow('2027-01-08T10:00:00');
  a.ev('view = "inicio"'); h = a.ev('body()');
  assert.match(h, /Conta na semana e na Constância do Grupo\./);
});
