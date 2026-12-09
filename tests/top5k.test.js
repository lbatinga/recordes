// Top 5K do Grupo: os 10 melhores tempos oficiais de 5 km, de qualquer um, com o melhor de cada um em cor.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./harness');

const pr = (date, short, t, km = 5, off = true) => ({ date, short, t, km, off });
const LID = [pr('2026-11-29', 'Sest Senat', 2595), pr('2026-11-21', 'Night Run', 2623), pr('2026-10-31', 'BB', 2845.859), pr('2026-10-17', 'Movimento Rosa', 3138.128), pr('2026-09-20', 'Coop', 4017, 6), pr('2026-08-30', 'One Love', 3076, 4, false)];
const LUIZ = [pr('2026-11-21', 'Night Run', 2405), pr('2026-10-31', 'BB', 2672.412)];
const LUC = [pr('2026-11-29', 'Sest Senat', 2580), pr('2026-11-21', 'Night Run', 2782), pr('2026-10-31', 'BB', 2842.906), pr('2026-12-06', 'Extra', 2500, 5, false)];

function rows(extraLuc = []) {
  const app = loadApp('2026-12-02T18:00:00');
  const people = [
    { id: 3938024, name: 'Lucas', s: { pastRaces: LUC.concat(extraLuc) } },
    { id: 198345941, name: 'Lidiane', s: { pastRaces: LID } },
    { id: 2042337709, name: 'Luiz', s: { pastRaces: LUIZ } }];
  const h = app.ev('top5k(' + JSON.stringify(people) + ', personColors(' + JSON.stringify(people) + '))');
  return [...h.matchAll(/<li( class="pb")? style="[^"]*">(.*?)<\/li>/g)].map((m) => ({ pb: !!m[1], txt: m[2].replace(/<span class="av[^"]*"[^>]*>.*?<\/span>/g, "").replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }));
}

test('só provas oficiais de 5 km, do mais rápido ao mais lento, com ano no nome', () => {
  const r = rows();
  assert.equal(r.length, 9);
  assert.match(r[0].txt, /^1º Luiz Night Run 2026 · 21\/11 40min05s$/);
  assert.match(r[1].txt, /^2º Lucas Sest Senat 2026/);
  assert.match(r[8].txt, /^9º Lidiane Movimento Rosa 2026 · 17\/10 52min18,1s$/);
  assert.ok(!r.some((x) => /Coop|One Love|Extra/.test(x.txt)), 'fora: 6 km, 4 km e sem tempo oficial');
});

test('o melhor de cada um fica em cor (um por pessoa)', () => {
  const r = rows();
  assert.deepEqual(r.map((x, i) => x.pb ? i + 1 : 0).filter(Boolean), [1, 2, 3]);
});

test('contagem no rodapé: quantas vezes cada um aparece, de quem tem mais pra quem tem menos', () => {
  const app = loadApp('2026-12-02T18:00:00');
  const people = [
    { id: 3938024, name: 'Lucas', s: { pastRaces: LUC } },
    { id: 198345941, name: 'Lidiane', s: { pastRaces: LID } },
    { id: 2042337709, name: 'Luiz', s: { pastRaces: LUIZ } }];
  const h = app.ev('top5k(' + JSON.stringify(people) + ', personColors(' + JSON.stringify(people) + '))');
  const c = (h.match(/<p class="t5-cnt">(.*?)<\/p>/) || [])[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.equal(c, 'Lidiane 4 Lucas 3 Luiz 2');
});

test('passa de 10: o mais lento sai', () => {
  const r = rows([pr('2026-12-06', 'Corrida A', 2550), pr('2026-12-07', 'Corrida B', 2560)]);
  assert.equal(r.length, 10);
  assert.ok(!r.some((x) => /Movimento Rosa/.test(x.txt)));
  assert.match(r[1].txt, /Lucas Corrida A/); assert.ok(r[1].pb);
});

test('nome que já traz o ano não repete (era "Night Run 2026 2026")', () => {
  const r = rows([pr('2026-12-06', 'Night Run 2026', 2400)]);
  assert.match(r[0].txt, /^1º Lucas Night Run 2026 · 06\/12 /);
  assert.ok(!r.some((x) => /2026 2026/.test(x.txt)));
});

test('foto de cada um ao lado do nome', () => {
  const app = loadApp('2026-12-02T18:00:00');
  const people = [{ id: 3938024, name: 'Lucas', pic: 'https://x.test/l.jpg', s: { pastRaces: LUC } }];
  const h = app.ev('top5k(' + JSON.stringify(people) + ', personColors(' + JSON.stringify(people) + '))');
  assert.match(h, /<span class="av av-t"[^>]*><img src="https:\/\/x.test\/l.jpg"/);
});
