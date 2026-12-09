// Provas (12/2026): who went with you is found by day + distance, never by the race name.
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');

const G = [
  { id: 1, firstname: 'Lidiane', nick: 'Lidi', profile: 'https://x.test/d.jpg',
    races: [{ date: '2027-03-14', short: 'Meia de Maceió', km: 21.0975 }],
    summary: { pastRaces: [{ date: '2026-11-21', short: 'Santander Night Run', km: 5.02, t: 2623, off: true }] } },
  { id: 2, firstname: 'Luiz', nick: null, profile: null,
    races: [{ date: '2027-03-14', short: 'Meia 2027', km: 10 }],
    summary: { pastRaces: [{ date: '2026-11-21', short: 'Night', km: 10, t: 3300, off: true }] } },
];
function app(){ const a = loadApp('2026-12-09T15:00:00'); a.ev('group = ' + JSON.stringify(G)); return a; }

test('futura: nome diferente e 21,1 x 21,0975 é a mesma prova; outra distância vai pra "No mesmo dia"', () => {
  const h = app().ev('goingWith("2027-03-14", 21.1)');
  assert.match(h, /Com Lidi</);
  assert.match(h, /No mesmo dia: Luiz nos 10 km/);
  assert.ok(!/Com Luiz/.test(h));
});

test('passada: 5 e 5,02 é a mesma prova, com o tempo; 10 km no mesmo dia aparece à parte', () => {
  const h = app().ev('ranWith("2026-11-21", 5)');
  assert.match(h, /Correu junto<\/p><p class="rw-p">.*Lidi<\/span>/);
  assert.match(h, /No mesmo dia<\/p><p class="rw-p">.*Luiz<small class="rw-k"> nos 10 km<\/small>/);
});

test('dia sem ninguém do grupo não mostra nada', () => {
  const a = app();
  assert.strictEqual(a.ev('goingWith("2027-05-01", 5)'), '');
  assert.strictEqual(a.ev('ranWith("2026-10-01", 5)'), '');
});
