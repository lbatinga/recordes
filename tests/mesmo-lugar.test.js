// Provas (12/2026): same day, time and distance but in another place is not "together".
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');

const LIDI = { id: 1, firstname: 'Lidiane', nick: 'Lidi', profile: null,
  races: [{ date: '2026-12-06', km: 5, local: 'Cidade Universitaria, Maceio - AL' }],
  summary: { pastRaces: [{ date: '2026-12-06', km: 5, t: 2669, off: true }], runs: ['2026-12-06T05:31|-9.55,-35.77'] } };
const FELIPE = { id: 2, firstname: 'Luiz', nick: null, profile: null,
  races: [{ date: '2026-12-06', km: 5, local: 'Jaraguá, Maceió - AL' }],
  summary: { pastRaces: [{ date: '2026-12-06', km: 5, t: 2500, off: true }], runs: ['2026-12-06T05:30|-9.68,-35.72'] } };
function app(g){ const a = loadApp('2026-12-09T15:00:00'); a.ev('group = ' + JSON.stringify(g)); return a; }
const ENG = [-9.55, -35.77];

test('futura: bairro diferente vai pra "No mesmo dia, em outra prova"; acento e maiúscula não contam', () => {
  const h = app([LIDI, FELIPE]).ev('goingWith("2026-12-06", 5, "Cidade Universitária, Maceió - AL")');
  assert.match(h, /Com Lidi</);
  assert.match(h, /No mesmo dia: Luiz em outra prova/);
});

test('futura: local vazio ou "A confirmar" decide só por dia e distância', () => {
  const a = app([LIDI, FELIPE]);
  assert.match(a.ev('goingWith("2026-12-06", 5, "A confirmar")'), /Com Lidi e Luiz</);
  assert.match(a.ev('goingWith("2026-12-06", 5, "")'), /Com Lidi e Luiz</);
});

test('passada: largada a 15 km de distância é outra prova; a 1 km é a mesma', () => {
  const h = app([LIDI, FELIPE]).ev('ranWith("2026-12-06", 5, ' + JSON.stringify(ENG) + ')');
  assert.match(h, /Correu junto<\/p><p class="rw-p">.*Lidi<\/span>/);
  assert.ok(!/Correu junto<\/p>.*Luiz<\/span><span class="rw-t">.*No mesmo dia/.test(h));
  assert.match(h, /No mesmo dia<\/p><p class="rw-p">.*Luiz<small class="rw-k"> em outra prova<\/small>/);
});

test('passada: sem GPS (esteira, ou ninguém com largada na rua) decide por dia e distância', () => {
  const a = app([LIDI, Object.assign({}, FELIPE, { summary: { pastRaces: FELIPE.summary.pastRaces, runs: ['2026-12-06T05:30|i'] } })]);
  assert.match(a.ev('ranWith("2026-12-06", 5, null)'), /Correu junto<\/p>.*Luiz.*Lidi/);
  assert.match(a.ev('ranWith("2026-12-06", 5, ' + JSON.stringify(ENG) + ')'), /Correu junto<\/p>.*Luiz.*Lidi/);
});
