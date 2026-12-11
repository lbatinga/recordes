// Grupo, Provas juntos (12/2026): same race = same day, about the same distance and, with GPS, the same place.
const test = require('node:test');
const assert = require('node:assert');
const { loadApp } = require('./harness');

const P = [
  { id: 1, name: 'Lucas', nick: '', mine: true, pic: null, s: { runs: ['2026-12-06T05:48|-9.53,-35.77', '2026-11-21T20:03|-9.67,-35.73'],
    pastRaces: [{ date: '2026-12-06', short: 'Engenharq 2026', km: 5, t: 2625.4, off: true }, { date: '2026-11-21', short: 'Night Run 2026', km: 5, t: 2782, off: true }, { date: '2026-08-30', short: 'One Love 2026', km: 4, t: 3079, off: false }] } },
  { id: 2, name: 'Lidiane', nick: 'Lidi', pic: null, s: { runs: ['2026-12-06T05:47|-9.53,-35.77', '2026-11-21T20:03|-9.67,-35.73'],
    pastRaces: [{ date: '2026-12-06', short: 'Engenharq', km: 5.02, t: 2669.3, off: true }, { date: '2026-11-21', short: 'Night Run', km: 5, t: 2623, off: true }, { date: '2026-08-30', short: 'One Love', km: 4, t: 3076, off: false }] } },
  { id: 3, name: 'Luiz', nick: '', pic: null, s: { runs: ['2026-12-06T05:30|-9.68,-35.72', '2026-11-21T20:03|-9.67,-35.73'],
    pastRaces: [{ date: '2026-12-06', short: 'Bancários', km: 5, t: 2500, off: true }, { date: '2026-11-21', short: 'Night', km: 5, t: 2405, off: true }] } },
];
const COL = { 1: '#f90', 2: '#a6f', 3: '#2a6' };
function html(){ const a = loadApp('2026-12-11T10:00:00'); return a.ev('racesTogether(' + JSON.stringify(P) + ', ' + JSON.stringify(COL) + ')'); }
const races = (h) => h.split('<div class="pj-r">').slice(1).map((b) => ({
  name: (b.match(/<b>([^<]*)<\/b>/) || [])[1],
  who: [...b.matchAll(/class="pj-n">([^<]*)</g)].map((m) => m[1]),
  gaps: [...b.matchAll(/class="pj-g">([^<]*)</g)].map((m) => m[1].replace('relógio · ', '')),
}));

test('mais recente primeiro, nome da prova como você cadastrou, mais rápido primeiro com a diferença', () => {
  const r = races(html());
  assert.deepStrictEqual(r.map((x) => x.name), ['Engenharq 2026', 'Night Run 2026', 'One Love 2026']);
  assert.deepStrictEqual(r[1].who, ['Luiz', 'Lidi', 'Lucas']);
  assert.deepStrictEqual(r[1].gaps, ['primeiro', '+3min38s', '+6min17s']);
});

test('mesmo dia e distância em outro lugar não entra (Luiz nos Bancários)', () => {
  const r = races(html());
  assert.deepStrictEqual(r[0].who, ['Lucas', 'Lidi']);
});

test('sem tempo oficial aparece "relógio"; com oficial, não', () => {
  const h = html();
  const one = h.split('<div class="pj-r">')[3];
  assert.match(one, /relógio · /);
  assert.ok(!/relógio/.test(h.split('<div class="pj-r">')[1]));
});
