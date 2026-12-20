const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const html = readFileSync('ranglisten/index.html', 'utf8');
for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) new vm.Script(match[1]);
const source = html.slice(html.indexOf('        async function loadSeasonTournamentBundle('), html.indexOf('        async function loadSingleTournament('));
(async () => {
  let request;
  let response = { data: { events: [{ date: '2026-01-01' }, { date: '2027-01-01' }], failedDisciplines: [{ message: 'Quelle offline' }] } };
  const context = {
    supabaseClient: { functions: { invoke: async (name, args) => { request = { name, ...args }; return response; } } },
    getFunctionErrorMessage: async () => 'Keine Berechtigung',
    loadTournamentBatch: async events => ({ tournaments: events, failed: [] }),
  };
  vm.createContext(context);
  vm.runInContext(source, context);
  const bundle = await context.loadSeasonTournamentBundle('2026/2027', '8', 'Freie Partie', '2026-12-20');
  assert.equal(request.name, 'get-nbv-calendar');
  assert.equal(request.body.refresh, true);
  assert.equal(request.body.season, '2026/2027');
  assert.equal(bundle.tournaments.length, 1);
  assert.match(bundle.failed[0], /Quelle offline/);
  response = { error: new Error('HTTP error') };
  await assert.rejects(() => context.loadSeasonTournamentBundle('2026/2027', '8', 'Freie Partie', '2026-12-20'), /Keine Berechtigung/);
  console.log('PASS: ranking refresh requests fresh calendar data, filters future events, and reports calendar failures; browser scripts parse.');
})().catch(error => { console.error(error); process.exitCode = 1; });
