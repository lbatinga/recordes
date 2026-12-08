// Placar a partir de janeiro de 2027 (decidido em 08/12/2026): pesos novos e caminhada de 2 km ou
// 20 min contando em Constância, no km das Medalhas do placar e em Dias com recorde. Igual pra todos.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, loadServer, act, stravaAct } = require('./harness');

const walk = (o) => act(Object.assign({ type: 'Walk', name: 'Caminhada' }, o));

test('caminhada vale com 2 km ou 20 min; menos que isso não', () => {
  const app = loadApp('2027-01-20T10:00:00');
  app.setActivities([
    walk({ id: 'w1', start: '2027-01-05T18:00:00', km: 1.9, time: 1190 }),   // fora: 1,9 km e 19min50s
    walk({ id: 'w2', start: '2027-01-06T18:00:00', km: 2.0, time: 1500 }),   // vale: 2 km
    walk({ id: 'w3', start: '2027-01-07T18:00:00', km: 1.5, time: 1260 }),   // vale: 21 min
  ]);
  const ids = app.json('groupWalks().map(function(w){ return w.id; })');
  assert.deepEqual(ids.sort(), ['w2', 'w3']);
});

test('pesos de 2027 só a partir de janeiro; dezembro de 2026 fica como era', () => {
  const app = loadApp('2027-01-20T10:00:00');
  const w = (ref) => app.json(`linesFor("${ref}").map(function(L){ return L.id + ':' + L.w; })`);
  assert.deepEqual(w('2027-01'), ['rec:3', 'ag:2', 'trot:2', 'beats:2', 'act:3', 'medals:3', 'recDays:1']);
  assert.deepEqual(w('2026-12'), ['rec:4', 'ag:3', 'trot:3', 'beats:2', 'act:1', 'medals:1', 'recDays:1']);
});

test('resumo v12: constância e km do placar com caminhada; Conquistas continua só corrida', () => {
  const app = loadApp('2027-01-20T10:00:00');
  const acts = [];
  // 4 semanas de dezembro/janeiro com 1 corrida + 1 caminhada cada
  ['2026-12-27', '2027-01-03', '2027-01-10', '2027-01-17'].forEach((d, i) => {
    acts.push(act({ id: 'r' + i, start: d + 'T06:00:00', km: 3 }));
    acts.push(walk({ id: 'w' + i, start: d.slice(0, 8) + String(+d.slice(8) + 1).padStart(2, '0') + 'T18:00:00', km: 2.5, time: 1900 }));
  });
  app.setActivities(acts);
  const s = app.json('buildSummaryCore()');
  assert.equal(s.v, 12);
  assert.equal(s.act12, 0, 'só corrida: nenhuma semana com 2');
  assert.equal(s.act12W, 4, 'com caminhada: as 4 semanas têm 2 treinos (a atual já chegou a 2)');
  assert.equal(s.kmMonth, 9, 'km de corrida em janeiro');
  assert.equal(s.kmMonthW, 16.5, 'corrida + caminhada em janeiro');
  assert.ok(s.medalsW >= s.medals);
  assert.ok(Array.isArray(s.walksW) && s.walksW.length === 4);
});

test('recorde de caminhada: a primeira não conta; uma mais rápida no mês conta o dia', () => {
  const app = loadApp('2027-01-20T10:00:00');
  app.setActivities([
    walk({ id: 'a', start: '2026-12-10T18:00:00', km: 3, time: 2400 }), // 13min20s por km
    walk({ id: 'b', start: '2027-01-12T18:00:00', km: 3, time: 2280 }), // mais rápida: recorde em 1, 2 e 3 km
    walk({ id: 'c', start: '2027-01-14T18:00:00', km: 2, time: 1700 }), // mais lenta: nada
  ]);
  const s = app.json('buildSummaryCore()');
  assert.equal(s.recDaysW, 1);
  assert.equal(s.recDaysE, 0, 'sem corrida, os recordes de corrida não mudam');
});

test('placar de janeiro: caminhante pontua em Constância, Medalhas e Recordes; nas de corrida conta como último', () => {
  const app = loadApp('2027-01-25T10:00:00');
  app.setActivities([act({ id: 'r', start: '2027-01-05', km: 5 })], { group: [
    { id: 2, firstname: 'Jheffeson', nick: 'Jheff', summary: { v: 12, month: '2027-01', act12W: 6, medalsW: 8, recDaysW: 5, ag: null, rec: null, trot90: null, beatsM: 0, kmMonthW: 39, daysMonth: 13 } }] });
  const pts = app.json('scoreBoard([{ id: 1, s: buildSummary() }, { id: 2, s: group[0].summary }], "2027-01")');
  assert.ok(pts[2] >= 3 + 3, 'Jheff ganha pelo menos Constância e Medalhas');
});

// O servidor, entre uma abertura e outra, também tem que somar a caminhada.
test('servidor: caminhada nova entra no km e na constância do placar de 2027', async () => {
  const app = loadApp('2027-01-10T08:00:00');
  const base = [act({ id: 'r1', start: '2027-01-03T06:00:00', km: 3 }), act({ id: 'r2', start: '2027-01-05T06:00:00', km: 3 })];
  app.setActivities(base);
  const sm = app.json('buildSummary()');
  const srv = loadServer('2027-01-12T20:00:00-03:00');
  srv.world.docs['7|config|summary'] = sm;
  const nova = walk({ id: 'w9', start: '2027-01-11T18:00:00', km: 2.4, time: 1800 });
  srv.world.strava[7] = base.map((a) => stravaAct({ id: a.id, start: a.start_local, km: a.summary.distance / 1000 })).concat([stravaAct({ id: 'w9', start: '2027-01-11T18:00:00', km: 2.4, time: 1800, type: 'Walk' })]);
  const live = await srv.refreshLive(7);
  assert.equal(live.kmMonthW, Math.round((sm.kmMonthW + 2.4) * 1000) / 1000);
  assert.equal(live.kmMonth, sm.kmMonth, 'km de corrida não muda');
  void nova;
});
