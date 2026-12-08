// Colocar alguém no grupo pela Conferência (08/12/2026), sem precisar do Claude.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadApp, loadServer } = require('./harness');

const L = 3938024, D = 198345941, F = 2042337709, J = 555;
const PARTNER_L = { since: { [F]: '2026-10-31' }, athlete_ids: [D, F] };

async function call(srv, aid, path, body) {
  srv.ev(`globalThis.__req = { method: 'POST', headers: { get: () => '' }, json: () => Promise.resolve(${JSON.stringify(body)}) }`);
  return srv.ev(`(async () => { athleteFromSession = async () => ${aid}; try { const r = await handle(globalThis.__req, ${JSON.stringify(path)}, new URL('http://x/api' + ${JSON.stringify(path)})); return { ok: true, body: JSON.parse(r.body) }; } catch (e) { return { ok: false, status: e.status, code: e.code }; } })()`);
}

test('servidor: grupo depois de entrar alguém, todos se listam e compartilham as datas de entrada', () => {
  const srv = loadServer('2026-12-08T18:30:00-03:00');
  const out = JSON.parse(JSON.stringify(srv.ev(`groupAfterAdd(${L}, ${JSON.stringify(PARTNER_L)}, ${J}, '2027-01-01')`)));
  assert.deepEqual(Object.keys(out).map(Number).sort(), [J, L, D, F].sort());
  assert.deepEqual(out[L].athlete_ids, [D, F, J]);
  assert.deepEqual(out[D].athlete_ids.sort(), [L, F, J].sort());
  assert.deepEqual(out[J].athlete_ids, [L, D, F]);
  for (const k of Object.keys(out)) assert.deepEqual(out[k].since, { [F]: '2026-10-31', [J]: '2027-01-01' });
  assert.throws(() => srv.ev(`groupAfterAdd(${L}, ${JSON.stringify(PARTNER_L)}, ${D}, '2027-01-01')`), /already_in_group/);
});

test('servidor: "este mês" conta de hoje; "mês que vem" do dia 1º (dezembro vira janeiro do ano seguinte)', () => {
  const srv = loadServer('2026-12-08T18:30:00-03:00');
  assert.equal(srv.ev(`sinceFor('now')`), '2026-12-08');
  assert.equal(srv.ev(`sinceFor('next')`), '2027-01-01');
  srv.setNow('2027-03-31T23:00:00-03:00');
  assert.equal(srv.ev(`sinceFor('next')`), '2027-04-01');
});

test('servidor: pessoas novas deixam de fora o grupo, quem foi marcado "não é do grupo" e a conta de teste', () => {
  const srv = loadServer('2026-12-08T18:30:00-03:00');
  const aths = [{ athlete_id: L, firstname: 'Lucas' }, { athlete_id: D, firstname: 'Lidiane' }, { athlete_id: F, firstname: 'Luiz' },
    { athlete_id: 1, firstname: 'Teste' }, { athlete_id: J, firstname: 'Jheffeson', created_at: '2026-12-08T21:40:00Z' }, { athlete_id: 777, firstname: 'Fulano' }];
  const p = JSON.parse(JSON.stringify(srv.ev(`pendingPeople(${JSON.stringify(aths)}, [${L}, ${D}, ${F}], [777])`)));
  assert.deepEqual(p.map((x) => x.id), [J]);
  assert.equal(p[0].firstname, 'Jheffeson');
});

test('servidor: /admin/add grava o grupo de todo mundo; só o dono pode; /admin/ignore guarda a pessoa', async () => {
  const srv = loadServer('2026-12-08T18:30:00-03:00');
  srv.world.docs[`${L}|config|partner`] = PARTNER_L;
  const no = await call(srv, D, '/admin/add', { id: J, when: 'next' });
  assert.equal(no.ok, false); assert.equal(no.status, 403);
  const r = await call(srv, L, '/admin/add', { id: J, when: 'next' });
  assert.equal(r.ok, true); assert.equal(r.body.since, '2027-01-01');
  assert.deepEqual(srv.world.docs[`${J}|config|partner`].athlete_ids, [L, D, F]);
  assert.deepEqual(srv.world.docs[`${F}|config|partner`].athlete_ids.sort(), [L, D, J].sort());
  assert.equal(srv.world.docs[`${D}|config|partner`].since[J], '2027-01-01');
  const bad = await call(srv, L, '/admin/add', { id: 1, when: 'now' });
  assert.equal(bad.status, 400, 'conta de teste não entra');
  await call(srv, L, '/admin/ignore', { id: 777 });
  await call(srv, L, '/admin/ignore', { id: 777 });
  assert.deepEqual(srv.world.docs['0|system|admin'].ignored, [777]);
});

function grupo(now, since) {
  const app = loadApp(now);
  app.setActivities([], { me: { id: L, firstname: 'Lucas' }, group: [
    { id: D, firstname: 'Lidiane', summary: { v: 12, month: now.slice(0, 7), ag: 29.6 } },
    { id: F, firstname: 'Luiz', summary: { v: 12, month: now.slice(0, 7), ag: 28.8 } },
    { id: J, firstname: 'Jheffeson', summary: { v: 12, month: now.slice(0, 7), ag: 20 } }] });
  app.ev(`groupHist={}; groupOrder={}; groupTies={}; groupClosed={}; duoHist={}; GROUP_SINCE=${JSON.stringify({ [F]: '2026-10-31', [J]: since })};`);
  const h = app.ev('grupoTab()');
  const sec = (cls) => (h.match(new RegExp('<article class="bib ' + cls + '[\\s\\S]*?</article>')) || [''])[0];
  return { app, board: sec('duo-score'), matrix: sec('mxb') };
}

test('placar: quem entra valendo a partir de janeiro aparece em dezembro, mas fora da pontuação', () => {
  const { app, board, matrix } = grupo('2026-12-10T10:00:00', '2027-01-01');
  assert.doesNotMatch(board.replace(/<p class="g-wait">.*?<\/p>/, ''), /Jheffeson/);
  assert.match(board, /Jheffeson entra no placar em janeiro\./);
  assert.doesNotMatch(matrix, /Jheff/);
  assert.equal(app.ev(`groupHist['2026-12']['${J}']`), undefined, 'dezembro guardado sem ele');
});

test('placar: em janeiro ele já pontua; e quem entra "este mês" pontua desde já', () => {
  let g = grupo('2027-01-05T10:00:00', '2027-01-01');
  assert.match(g.board, /Jheffeson/); assert.doesNotMatch(g.board, /entra no placar/);
  g = grupo('2026-12-10T10:00:00', '2026-12-10');
  assert.match(g.board, /Jheffeson/); assert.doesNotMatch(g.board, /entra no placar/);
});

test('Conferência: pessoa nova aparece no topo; confirmar mostra os dois meses, com janeiro marcado', () => {
  const app = loadApp('2026-12-08T18:45:00');
  app.ev(`me = { id: ${L}, firstname: 'Lucas' }; admPending = [{ id: ${J}, firstname: 'Jheffeson', created_at: '2026-12-08T21:40:00Z' }];`);
  const all = [{ id: L, firstname: 'Lucas', summary: { at: Date.now(), app: 'x' }, races: [], errors: [] }];
  let h = app.ev('adminHtml(' + JSON.stringify(all) + ')');
  assert.match(h, /Pessoas novas/);
  assert.match(h, /Conectou o Strava hoje, 18h40/);
  assert.ok(h.indexOf('Pessoas novas') < h.indexOf('Pra resolver'));
  app.ev(`admNp = { id: ${J}, step: 'confirm', when: 'next' }`);
  h = app.ev('adminHtml(' + JSON.stringify(all) + ')');
  assert.match(h, /Colocar Jheffeson no grupo\?/);
  assert.match(h, /data-np-when="now" aria-pressed="false">Dezembro<small>este mês, só corrida/);
  assert.match(h, /data-np-when="next" aria-pressed="true">Janeiro<small>já com caminhada/);
  app.ev(`admPending = []; admNp = { id: ${J}, step: 'done', when: 'next', name: 'Jheffeson' }`);
  h = app.ev('adminHtml(' + JSON.stringify(all) + ')');
  assert.match(h, /Jheffeson entrou no grupo\.<\/strong> Conta no placar a partir de janeiro/);
  app.ev(`admNp = null`);
  assert.doesNotMatch(app.ev('adminHtml(' + JSON.stringify(all) + ')'), /Pessoas novas/, 'sem ninguém novo, a seção some');
});

test('Conferência enxuta: só o que precisa de atenção, por pessoa; o resto vira "tudo certo"', () => {
  const app = loadApp('2027-01-14T10:00:00');
  app.ev(`me = { id: ${L}, firstname: 'Lucas' }`);
  const now = app.ev('Date.now()');
  const ok = { at: now - 3600e3, app: app.ev('APP_VER') };
  const ativa = (time, bib) => ({ date: '2027-01-16', short: 'Ativa Run 2027', km: 5, time, bib, chip: 0 });
  const all = [
    { id: L, firstname: 'Lucas', summary: ok, push: 2, races: [ativa('16:00', '12')], errors: [] },
    { id: D, firstname: 'Lidiane', summary: ok, push: 1, races: [ativa('16:30', '')], errors: [] },
    { id: F, firstname: 'Luiz', summary: ok, push: 1, races: [], errors: [] },
    { id: J, firstname: 'Jheffeson', summary: { at: now - 8 * 86400e3, app: 'velha' }, push: 0, races: [], errors: [] },
  ];
  const h = app.ev('adminHtml(' + JSON.stringify(all) + ')');
  assert.match(h, /<b>Lidiane<\/b><ul class="hq-li"><li>Ativa Run 2027 \(16\/01\): falta o número de peito<\/li><\/ul>/);
  assert.match(h, /<b>Jheffeson<\/b><ul class="hq-li"><li>não abre o app desde 06\/01 \(8 dias\)<\/li><li>notificações desligadas<\/li>/);
  assert.doesNotMatch(h, /versão antiga/, 'quem não abre há dias não repete a versão');
  assert.match(h, /Ativa Run 2027 \(16\/01\): largada diferente\. Lucas 16h00, Lidiane 16h30/);
  assert.match(h, /Tudo certo com Lucas e Luiz\./);
  assert.doesNotMatch(h, /Situação|Metas|<table/, 'sem as tabelas completas');
  const limpo = app.ev('adminHtml(' + JSON.stringify(all.slice(0, 3).map((p) => ({ ...p, races: [] }))) + ')');
  assert.match(limpo, /Nada pra resolver\. Tudo em dia com todo mundo\./);
});
