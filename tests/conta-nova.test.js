// Primeira conexão de alguém (08/12/2026): o dono do app recebe uma notificação pra colocar a pessoa no grupo.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadServer } = require('./harness');

async function entrar(srv, id, nome, jaExiste) {
  srv.ev(`globalThis.__known = ${jaExiste}`);
  srv.ev(`stravaOAuth = async function(){ return { ok: true, status: 200, t: { access_token: 'a', refresh_token: 'r', expires_at: 1, athlete: { id: ${id}, firstname: ${JSON.stringify(nome)} } } }; }`);
  const req = { method: 'POST', headers: { get: () => '' }, json: () => Promise.resolve({ code: 'c', scope: 'read,activity:read_all' }) };
  return srv.ev('handle')(req, '/auth', new URL('http://x/api/auth'));
}
function preparar() {
  const srv = loadServer('2026-12-08T17:30:00-03:00');
  srv.ev(`(function(){ var orig = sb.from; sb.from = function(t){ var q = orig(t); if (t === 'athletes') q.maybeSingle = function(){ return Promise.resolve({ data: globalThis.__known ? { athlete_id: 1 } : null, error: null }); }; return q; }; })()`);
  srv.ev(`globalThis.__push = []; sendPush = async function(aid, m){ __push.push({ aid: aid, title: m.title, body: m.body }); return { sent: 1, failed: 0 }; }`);
  return srv;
}

test('primeira conexão: notificação só pro dono, com o nome da pessoa', async () => {
  const srv = preparar();
  await entrar(srv, 555, 'Jheffeson', false);
  const p = JSON.parse(JSON.stringify(srv.ev('__push')));
  assert.deepEqual(p, [{ aid: 3938024, title: 'Nova pessoa no Recordes', body: 'Jheffeson conectou o Strava. Fale com o Claude pra colocar no grupo.' }]);
});

test('quem já tinha conta (entrar de novo, outro celular) não gera notificação; nem o próprio dono', async () => {
  const srv = preparar();
  await entrar(srv, 198345941, 'Lidiane', true);
  await entrar(srv, 3938024, 'Lucas', false);
  assert.equal(srv.ev('__push.length'), 0);
});
