// Run with @electric-sql/pglite installed (NODE_PATH may point to a temporary install).
// Uses an isolated database, real migration functions and synthetic tournament data.
const {PGlite}=require('@electric-sql/pglite');
const fs=require('node:fs'),assert=require('node:assert/strict');
const modes=require('../js/result_modes.js'),stats=require('../js/result_statistics.js'),csv=require('../js/t15_csv_export.js');
(async()=>{
const db=new PGlite();
await db.exec(`create role anon;create role authenticated;create schema auth;
create table auth.users(id uuid primary key,email text);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create function public.is_admin(uuid) returns boolean language sql as $$select false$$;
create function public.has_calendar_admin_access(uuid) returns boolean language sql as $$select true$$;
create table public.tournament_operation_tables(event_id uuid);
create table public.tournament_live_games(event_id uuid,version integer);
`);
const initial=fs.readFileSync('supabase/migrations/20261021100000_private_t15_results.sql','utf8');
await db.exec(initial.slice(initial.indexOf('create table public.result_events'),initial.indexOf('create function public.result_can_manage')));
await db.exec('alter table public.result_events add column archived_ranking jsonb;');
const definitions=new Map();
for(const file of fs.readdirSync('supabase/migrations').filter(x=>x.endsWith('.sql') && x<'20261202100000_t21_result_entry.sql').sort()) {
 const source=fs.readFileSync('supabase/migrations/'+file,'utf8');
 for(const match of source.matchAll(/create (?:or replace )?function public\.(\w+)\([\s\S]*?\$\$[\s\S]*?\$\$;/gi))definitions.set(match[1],match[0]);
}
const names=['result_mode','result_group_pairs','result_group_stats','result_validate_snapshot','result_can_manage','result_can_access','result_create_internal','create_t15_result_event','save_t15_result','set_t15_status','t15_schedule','t15_group_pairs','t15_group_stats','t16b_position_ranking','t16b_result_schedule','result_schedule'];
for(const name of names){assert(definitions.has(name),name);await db.exec(definitions.get(name));}
// Also execute the complete new migration, including permission declarations.
await db.exec(fs.readFileSync('supabase/migrations/20261202100000_t21_result_entry.sql','utf8'));
await db.exec(fs.readFileSync('supabase/migrations/20261202110000_vorgabepokal_result_scoring.sql','utf8'));
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
const owner='f3210000-0000-4000-8000-000000000001';
await db.query('insert into auth.users values($1,$2)',[owner,'t21@example.invalid']);
await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
assert(modes.supports('T21'));assert.deepEqual(modes.get('T21').groups,['A','B','C']);
const inv={sourceUrl:'https://example.invalid/t21',title:'T21 Test',date:'2026-12-13',selectedModeCode:'T21',playingTargetPoints:'100',playingTargetInnings:'30',participants:Array.from({length:11},(_,i)=>({number:String(i+1),name:'Spieler '+(i+1),passNo:String(i+1)}))};
await assert.rejects(scalar('select public.create_t15_result_event($1::jsonb)',[{...inv,participants:inv.participants.slice(1)}]),/11 Teilnehmer/);
const id=await scalar('select public.create_t15_result_event($1::jsonb)',[inv]);let version=1;
const state=()=>scalar(`select to_jsonb(e)||jsonb_build_object('schedule',public.result_schedule(e.snapshot,e.results,e.group_order),'standings',jsonb_build_object('A',public.result_group_stats(e.snapshot,e.results,'A'),'B',public.result_group_stats(e.snapshot,e.results,'B'),'C',public.result_group_stats(e.snapshot,e.results,'C'))) from public.result_events e where id=$1`,[id]);
const save=async(key,result,reset=false)=>version=await scalar('select public.save_t15_result($1,$2,$3::jsonb,$4,$5)',[id,key,result,version,reset]);
let event=await state();
assert.deepEqual(['A','B','C'].map(g=>event.standings[g].map(p=>p.seed)),[[1,4,7],[2,5,8,11],[3,6,9,10]]);
assert.equal(event.schedule.length,22);
assert.equal(event.schedule.filter(g=>g.stage!=='final').length,15);
assert(event.schedule.filter(g=>g.stage==='final').every(g=>!g.ready));
assert.deepEqual(event.schedule.slice(0,4).map(g=>[g.seed1,g.seed2]),[[1,7],[3,10],[2,11],[6,9]]);
assert.deepEqual(event.schedule.slice(4,8).map(g=>[g.seed1,g.seed2]),[[6,10],[5,8],[4,7],[3,9]]);
assert.deepEqual(event.schedule.slice(8,12).map(g=>[g.seed1,g.seed2]),[[2,8],[1,4],[5,11],[3,6]]);
assert.deepEqual(event.schedule.slice(12,15).map(g=>[g.seed1,g.seed2]),[[8,11],[2,5],[9,10]]);
await assert.rejects(save('HF1',{score1:100,score2:50,innings1:10,innings2:10,high1:10,high2:10}),/Paarung/);
for(const g of event.schedule.filter(g=>g.stage!=='final')) {
 const win=g.seed1<g.seed2;
 await save(g.key,{score1:win?100:g.seed1*3,score2:win?g.seed2*3:100,innings1:g.seed1+3,innings2:g.seed2+3,high1:g.seed1,high2:g.seed2});
}
event=await state();
assert.deepEqual(['A','B','C'].map(g=>event.standings[g].map(p=>p.played)),[[2,2,2],[3,3,3,3],[3,3,3,3]]);
const find=key=>event.schedule.find(g=>g.key===key);
for(const [key,pair] of Object.entries({HF1:[5,2],HF2:[3,1],P9:[11,7],P7:[8,9],P5:[6,4]})) {assert(find(key).ready,key);assert.deepEqual([find(key).seed1,find(key).seed2],pair,key);}
assert(!find('F').ready);assert(!find('P3').ready);
assert.deepEqual(stats.finalStandings(event).ranks,[{rank:11,seed:10}]);
// Complete all finals, including a drawn semifinal decided separately.
const result={score1:100,score2:50,innings1:10,innings2:10,high1:10,high2:10};
await assert.rejects(save('HF1',{...result,score2:100}),/Sieger/);
await save('HF1',{...result,score2:100,winner:2});await save('HF2',result);
event=await state();assert.deepEqual([find('F').seed1,find('F').seed2],[2,3]);assert.deepEqual([find('P3').seed1,find('P3').seed2],[5,1]);
await assert.rejects(scalar("select public.set_t15_status($1,'completed',$2)",[id,version]),/fehlen/);
for(const key of ['P9','P7','P5','P3','F'])await save(key,result);
event=await state();const ranking=stats.finalStandings(event).ranks;
assert.equal(ranking.length,11);assert.equal(new Set(ranking.map(p=>p.seed)).size,11);assert.deepEqual(ranking.map(p=>p.rank),Array.from({length:11},(_,i)=>i+1));
assert.equal(csv.build(event).trim().split('\r\n').length,22);assert(csv.build(event).includes('Gruppe C;'));
// Exercise the actual standings renderer with the completed database event.
const vm=require('node:vm');
const uiSource=fs.readFileSync('js/turnier_ergebnisse.js','utf8');
const ui=Object.fromEntries(['finalRoundPanel','finalStandingsHeading','groupStandings','finalRoundStandings','finalStandings'].map(id=>[id,{}]));
const renderCode=uiSource.slice(uiSource.indexOf('    function statsTable('),uiSource.indexOf('    function renderMembers('));
const uiContext={event,ResultStatistics:stats,$:id=>ui[id],roundRobin:()=>false,groups:()=>['A','B','C'],esc:String,name:seed=>'Spieler '+seed,gd:(balls,innings)=>innings?balls/innings:0,bed:()=> '—'};
vm.runInNewContext(renderCode+'\nrenderStandings();',uiContext);
assert.match(ui.groupStandings.innerHTML,/Gruppe C/);
for(const label of ['Gruppenersten','Gruppenzweiten','Gruppendritten','Gruppenvierten'])assert(ui.groupStandings.innerHTML.includes('Vergleich der '+label));
assert.match(ui.finalStandings.innerHTML,/<td>11<\/td><td>Spieler 10<\/td>/);
assert(!ui.finalRoundStandings.innerHTML.includes('Spieler 10<'));

version=await scalar("select public.set_t15_status($1,'completed',$2)",[id,version]);
await assert.rejects(save('P9',null),/abgeschlossen/);
version=await scalar("select public.set_t15_status($1,'open',$2)",[id,version]);
await assert.rejects(save('C1',null),/DEPENDENTS_EXIST/);
await save('C1',null,true);event=await state();
assert(event.schedule.filter(g=>g.stage==='final').every(g=>!g.ready && !event.results[g.key]));
assert.equal(stats.finalStandings(event).ranks.length,0);
// Identical fourth-place PP/GD/HS must block the placement phase, never choose by seed.
let tied=structuredClone(event.results);tied.C1={score1:100,score2:0,innings1:6,innings2:10,high1:3,high2:0};
for(const g of event.schedule.filter(g=>g.stage!=='final'))if([10,11].includes(g.seed1)||[10,11].includes(g.seed2)) {
 const r=tied[g.key];for(const side of [1,2])if([10,11].includes(g['seed'+side]))Object.assign(r,{['score'+side]:10,['innings'+side]:10,['high'+side]:5});
}
const blocked=await scalar('select public.result_schedule($1::jsonb,$2::jsonb)',[event.snapshot,tied]);
assert(blocked.filter(g=>g.stage==='final').every(g=>!g.ready));
// Existing modes retain their counts and group schedules.
for(const code of ['T3','T4','T5','T7','T8','T10','T11','T12','T13','T15','T16','T16b','T18','T19']) {
 const cfg=await scalar('select public.result_mode($1)',[code]);assert.equal(cfg.count,modes.get(code).count,code);
 const plan=await scalar('select public.result_schedule($1::jsonb,$2::jsonb)',[{...inv,selectedModeCode:code},{}]);assert(plan.length>0,code);
}
await db.close();console.log('PASS: T21 database creation, exact STO rounds, 15 group games + 7 finals, rankings/11th, KO decisions, CSV, completion/reopen, dependency reset, ties and existing modes');
})().catch(error=>{console.error(error);process.exitCode=1;});
