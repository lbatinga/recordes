// Erros do app no celular: o app manda (/log), o servidor agrupa em config/errors e a Conferência mostra.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, loadServer } = require('./harness');

// Chama a rota /log como o atleta 7, sem passar pela sessão.
async function log(srv, body) {
  srv.ev(`globalThis.__req = { method: 'POST', headers: { get: () => '' }, json: () => Promise.resolve(${JSON.stringify(body)}) }`);
  await srv.ev(`(async () => { athleteFromSession = async () => 7; return handle(globalThis.__req, '/log', new URL('http://x/api/log')); })()`);
}

test('servidor: o mesmo erro vira um item com contagem; o app não pode sobrescrever config/errors', async () => {
  const srv = loadServer('2026-11-30T10:00:00-03:00');
  const send = (b) => log(srv, b);
  await send({ msg: 'x is not defined', src: '/', line: 10, page: 'app', ver: 'v1' });
  await send({ msg: 'x is not defined', src: '/', line: 10, page: 'app', ver: 'v2' });
  await send({ msg: 'outro', src: '/treino.html', line: 3, page: 'treino', ver: 'v2' });
  const items = srv.world.docs['7|config|errors'].items;
  assert.equal(items.length, 2);
  const x = items.find((i) => i.msg === 'x is not defined');
  assert.equal(x.n, 2); assert.equal(x.ver, 'v2');
  assert.ok(srv.ev('PROTECTED_CONFIG.includes("errors")'));
});

test('app: erro do próprio código é enviado uma vez; erro de rede e de outro site não', () => {
  const app = loadApp('2026-11-30T10:00:00');
  app.ev(`session = 's'; globalThis.__logs = []; apiFetch = function(p, o){ globalThis.__logs.push(o.body); return Promise.resolve({}); };`);
  app.ev(`reportError('app', 'boom', location.origin + '/index.html?x=1', 12, '')`);
  app.ev(`reportError('app', 'boom', location.origin + '/index.html', 12, '')`);
  app.ev(`reportError('app', 'ext', 'chrome-extension://abc/x.js', 1, '')`);
  app.ev(`reportError('app', 'Script error.', '', 0, '')`);
  const logs = app.json('__logs');
  assert.equal(logs.length, 1);
  assert.equal(logs[0].src, '/index.html'); assert.equal(logs[0].page, 'app');
  for (let i = 0; i < 10; i++) app.ev(`reportError('app', 'e${i}', location.origin + '/', ${i}, '')`);
  assert.equal(app.json('__logs').length, 5, 'no máximo 5 por abertura');
});

test('Conferência: erro recente aparece no aviso e na lista do fim', () => {
  const app = loadApp('2026-11-30T10:00:00');
  app.ev(`me = { id: 1, firstname: 'Lucas' }`);
  const now = new Date('2026-11-30T09:00:00-03:00').toISOString(), velho = new Date('2026-11-01T09:00:00-03:00').toISOString();
  const all = [
    { id: 1, firstname: 'Lucas', summary: { at: Date.now(), app: 'x' }, races: [], errors: [] },
    { id: 2, firstname: 'Lidiane', summary: { at: Date.now(), app: 'x' }, races: [], errors: [{ msg: '<b>quebrou</b>', page: 'treino', line: 4, ver: 'v', n: 3, last: now }, { msg: 'antigo', page: 'app', n: 1, last: velho }] },
  ];
  const h = app.ev('adminHtml(' + JSON.stringify(all) + ')');
  assert.match(h, /<b>Lidiane<\/b>.*<li>1 erro no app nos últimos 14 dias/);
  assert.match(h, /&lt;b&gt;quebrou&lt;\/b&gt;/);
  assert.match(h, /Treino do dia · linha 4 · versão v · 3 vezes/);
  assert.doesNotMatch(h, /antigo/);
});
