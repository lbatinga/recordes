// Virada de 2026 para 2027 no card do ano do Grupo e nas faixas de medalha de janeiro.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp } = require('./harness');

const L = '3938024', D = '198345941', F = '2042337709';
const HIST = { '2026-06': { [L]: 5, [D]: 2 }, '2026-07': { [L]: 5, [D]: 5 }, '2026-08': { [L]: 9, [D]: 5 }, '2026-09': { [L]: 7, [D]: 8 },
  '2026-10': { [L]: 17, [D]: 18, [F]: 9 }, '2026-11': { [L]: 16, [D]: 13, [F]: 9 }, '2026-12': { [L]: 12, [D]: 15, [F]: 6 } };
const ORD = { '2026-06': [L, D], '2026-07': [D, L], '2026-08': [L, D], '2026-09': [D, L], '2026-10': [D, L, F], '2026-11': [L, D, F], '2026-12': [D, L, F] };

function card(now, extraHist, extraOrd) {
  const app = loadApp(now);
  app.setActivities([], { me: { id: 3938024, firstname: 'Lucas' }, group: [
    { id: 198345941, firstname: 'Lidiane', summary: { v: 11, month: now.slice(0, 7), ag: 29.6 } },
    { id: 2042337709, firstname: 'Luiz', summary: { v: 11, month: now.slice(0, 7), ag: 28.8 } }] });
  app.ev(`groupHist=${JSON.stringify(Object.assign({}, HIST, extraHist))}; groupOrder=${JSON.stringify(Object.assign({}, ORD, extraOrd))};
    groupTies={}; groupClosed={}; GROUP_SINCE={"2042337709":"2026-10-04"};`);
  const h = app.ev('grupoTab()');
  return { app, txt: (h.match(/<article class="bib yr">[\s\S]*?<\/article>/) || [''])[0].replace(/<span class="av[^"]*"[^>]*>.*?<\/span>/g, '').replace(/<span class="fz">.*?<\/span>/g, '').replace(/<span class="cr"[^>]*>[\s\S]*?<\/span>/g, '🏆').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
}

test('janeiro de 2027, antes de fechar um mês: o card mostra 2026 final, com dezembro contado e o "entrou em outubro"', () => {
  for (const now of ['2027-01-01T00:30:00', '2027-01-20T10:00:00']) {
    const { txt } = card(now);
    assert.match(txt, /2026 final/);
    assert.match(txt, /🏆 Lidiane 4 meses vencidos/);
    assert.match(txt, /Luiz 0 meses · entrou em outubro/);
    assert.doesNotMatch(txt, /\?/, 'sem mês em andamento no ano fechado');
  }
});

test('fevereiro de 2027, com janeiro fechado: o card passa pra 2027 e o "entrou em" some', () => {
  const { txt } = card('2027-02-03T10:00:00', { '2027-01': { [L]: 10, [D]: 9, [F]: 4 } }, { '2027-01': [L, D, F] });
  assert.match(txt, /2027 até agora/);
  assert.match(txt, /🏆 Lucas 1 mês vencido/);
  assert.doesNotMatch(txt, /entrou em/);
});

test('faixas de janeiro usam outubro, novembro e dezembro do ano anterior', () => {
  const { app } = card('2027-01-05T10:00:00');
  assert.deepEqual(app.json('kmTiers({km:{"2026-10":30,"2026-11":60,"2026-12":45}}, "2027-01")'), [27, 36, 45, 63]);
  assert.deepEqual(app.json('daysTiers({days:{"2026-10":10,"2026-11":15,"2026-12":12}}, "2027-01")'), [8, 10, 13, 18]);
});
