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
create function public.is_admin(uuid) returns boolean language sql as $$select true$$;
create function public.has_calendar_admin_access(uuid) returns boolean language sql as $$select true$$;
create table public.table_free_games(table_id text,state jsonb,version integer,history jsonb);
create table public.tournament_operation_tables(id text primary key,event_id uuid,assignment jsonb,paused boolean default false);
create table public.tournament_live_games(event_id uuid,game_key text,state jsonb,version integer default 0,history jsonb default '[]',updated_at timestamptz default now(),primary key(event_id,game_key));
`);
const initial=fs.readFileSync('supabase/migrations/20261021100000_private_t15_results.sql','utf8');
await db.exec(initial.slice(initial.indexOf('create table public.result_events'),initial.indexOf('create function public.result_can_manage')));
await db.exec('alter table public.result_events add column archived_ranking jsonb;');
const definitions=new Map();
for(const file of fs.readdirSync('supabase/migrations').filter(x=>x.endsWith('.sql') && x<'20261202100000_t21_result_entry.sql').sort()) {
 const source=fs.readFileSync('supabase/migrations/'+file,'utf8');
 for(const match of source.matchAll(/create (?:or replace )?function public\.(\w+)\([\s\S]*?\$\$[\s\S]*?\$\$;/gi))definitions.set(match[1],match[0]);
}
const names=['result_mode','result_group_pairs','result_group_stats','result_validate_snapshot','result_can_manage','result_can_access','result_create_internal','create_t15_result_event','save_t15_result','set_t15_status','t15_schedule','t15_group_pairs','t15_group_stats','t16b_position_ranking','t16b_result_schedule','result_schedule','tournament_initial_score','tournament_ordered_result','tournament_table_state'];
for(const name of names){assert(definitions.has(name),name);await db.exec(definitions.get(name));}
// Minimal dispatch stub keeps the test on the assigned game; auto-save is invoked explicitly.
await db.exec("create function public.tournament_dispatch_event(uuid) returns void language plpgsql as $$begin return;end$$;");
// Execute both migrations in order, including their permission declarations.
await db.exec(fs.readFileSync('supabase/migrations/20261202100000_t21_result_entry.sql','utf8'));
await db.exec(fs.readFileSync('supabase/migrations/20261202110000_vorgabepokal_result_scoring.sql','utf8'));
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
const scoring=require('../js/result_scoring.js'),vm=require('node:vm');
const owner='f3220000-0000-4000-8000-000000000001';
await db.query('insert into auth.users values($1,$2)',[owner,'vorgabe@example.invalid']);
await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
const invitation=(code,count,title='Vorgabepokal')=>({sourceUrl:'https://example.invalid/'+code+'-'+title,title,selectedModeCode:code,playingTargetPoints:'siehe Spalte pro Spieler "Ballzahl"',playingTargetInnings:'20',participants:Array.from({length:count},(_,i)=>({number:String(i+1),name:'Spieler '+(i+1),passNo:String(i+1),ballCount:String(50*(i+1))}))});
const inv=invitation('T3',4);
for(const bad of ['',0,-1,'abc',1.5,1000001])await assert.rejects(scalar('select public.result_validate_snapshot($1::jsonb)',[{...inv,participants:inv.participants.map((p,i)=>i===0?{...p,ballCount:bad}:p)}]),/Ballzahl/);
const standard={...inv,title:'NDM',playingTargetPoints:'100'};
assert.equal(scoring.isVorgabepokal(standard),false);
assert.equal(scoring.isVorgabepokal({...standard,tournamentType:'Vorgabe-Pokal'}),true);
await assert.rejects(scalar('select public.result_validate_snapshot($1::jsonb)',[{...standard,playingTargetPoints:'Kommentar'}]),/Punkte/);
const id=await scalar('select public.create_t15_result_event($1::jsonb)',[inv]);let version=1;
const state=()=>scalar(`select to_jsonb(e)||jsonb_build_object('schedule',public.result_schedule(e.snapshot,e.results,e.group_order),'standings',jsonb_build_object('A',public.result_group_stats(e.snapshot,e.results,'A'),'B',public.result_group_stats(e.snapshot,e.results,'B'),'C',public.result_group_stats(e.snapshot,e.results,'C'))) from public.result_events e where id=$1`,[id]);
const save=async(key,result)=>version=await scalar('select public.save_t15_result($1,$2,$3::jsonb,$4)',[id,key,result,version]);
const result=(s1,s2)=>({score1:s1,score2:s2,innings1:20,innings2:20,high1:Math.min(10,s1),high2:Math.min(10,s2)});
let event=await state();
const match={seed1:1,seed2:2,stage:'A'};
for(const [r,winner] of [[result(40,60),1],[result(30,60),0],[result(20,60),2],[result(50,100),0],[result(50,99),1]]) {
 assert.equal(scoring.compare(inv,match,r),winner);
 assert.equal(await scalar('select public.result_match_winner($1::jsonb,$2::jsonb,$3::jsonb)',[inv,match,r]),winner);
}
assert.equal(scoring.compare(standard,match,result(40,60)),2);
assert.equal(await scalar('select public.result_match_winner($1::jsonb,$2::jsonb,$3::jsonb)',[standard,match,result(40,60)]),2);
// Very close ratios display alike, but exact fractions still decide the game.
const close={...inv,participants:[{number:1,ballCount:999999},{number:2,ballCount:1000000}]};
assert.equal(scoring.compare(close,match,result(999998,999999)),2);
assert.equal(await scalar('select public.result_match_winner($1::jsonb,$2::jsonb,$3::jsonb)',[close,match,result(999998,999999)]),2);
const game=event.schedule.find(g=>g.seed1===1&&g.seed2===2);assert(game);
await save(game.key,result(40,60));event=await state();
assert.equal(event.standings.A.find(p=>p.seed===1).points,2);assert.equal(event.standings.A.find(p=>p.seed===2).points,0);
let totals=stats.finalStandings(event).totals;assert.equal(totals.get(1).points,2);assert.equal(totals.get(2).points,0);
assert.equal(stats.bestIndividualAverage(event.schedule,event.results,1,'A',event.snapshot),2);
assert.equal(stats.bestIndividualAverage(event.schedule,event.results,2,'A',event.snapshot),null);
await save(game.key,result(30,60));event=await state();assert.equal(event.standings.A.find(p=>p.seed===1).points,1);assert.equal(event.standings.A.find(p=>p.seed===2).points,1);
// Manual form: equal percentages need a KO decision even with different raw scores.
const uiSource=fs.readFileSync('js/turnier_ergebnisse.js','utf8');
const uiCode=uiSource.slice(uiSource.indexOf('    function updateWinnerSelection('),uiSource.indexOf('    async function saveResult('));
const fields={resultForm:{hidden:false},score1:{value:'30'},score2:{value:'60'},winnerField:{},winnerSelect:{}};
vm.runInNewContext(uiCode+'\nupdateWinnerSelection();',{event:{snapshot:inv,schedule:[{...match,key:'F',stage:'final'}]},selected:'F',ResultScoring:scoring,$:id=>fields[id]});
assert.equal(fields.winnerField.hidden,false);assert.equal(fields.winnerSelect.required,true);
fields.score1.value='40';vm.runInNewContext(uiCode+'\nupdateWinnerSelection();',{event:{snapshot:inv,schedule:[{...match,key:'F',stage:'final'}]},selected:'F',ResultScoring:scoring,$:id=>fields[id]});assert.equal(fields.winnerField.hidden,true);
// All supported group modes must consume the percentage-based group standings.
for(const {code,count} of modes.list()) {
 const candidate=invitation(code,count);let games=await scalar('select public.result_schedule($1::jsonb,$2::jsonb)',[candidate,{}]);let results={};
 for(const g of games.filter(g=>g.stage!=='final')) {
  // Lower seed has a higher percentage; vary totals to avoid cross-group statistical ties.
  const s1=Math.floor(Number(candidate.participants[g.seed1-1].ballCount)*(0.95-g.seed1*0.025));
  const s2=Math.floor(Number(candidate.participants[g.seed2-1].ballCount)*(0.95-g.seed2*0.025));
  results[g.key]={...result(s1,s2),innings1:g.seed1+3,innings2:g.seed2+3};
 }
 games=await scalar('select public.result_schedule($1::jsonb,$2::jsonb)',[candidate,results]);
 const group=await scalar("select public.result_group_stats($1::jsonb,$2::jsonb,'A')",[candidate,results]);
 const groupSeeds=(await scalar('select public.result_mode($1)',[code])).A;
 assert.equal(group[0].seed,Math.min(...groupSeeds),code);
 for(const g of games.filter(g=>g.stage==='final'&&g.ready)) {
  assert.equal(scoring.compare(candidate,g,result(30,60)),await scalar('select public.result_match_winner($1::jsonb,$2::jsonb,$3::jsonb)',[candidate,g,result(30,60)]));
 }
 if(code==='T15')assert(games.some(g=>g.key==='P7'&&g.ready));
}
// Create a T15 event and play its final phase with percentage results, not raw-score wins.
const koInv=invitation('T15',8),koId=await scalar('select public.create_t15_result_event($1::jsonb)',[koInv]);let koVersion=1;
const koState=()=>scalar(`select to_jsonb(e)||jsonb_build_object('schedule',public.result_schedule(e.snapshot,e.results,e.group_order),'standings',jsonb_build_object('A',public.result_group_stats(e.snapshot,e.results,'A'),'B',public.result_group_stats(e.snapshot,e.results,'B'))) from public.result_events e where id=$1`,[koId]);
const koSave=async(key,r)=>koVersion=await scalar('select public.save_t15_result($1,$2,$3::jsonb,$4)',[koId,key,r,koVersion]);
let ko=await koState();
for(const g of ko.schedule.filter(g=>g.stage!=='final'))await koSave(g.key,{...result(Math.floor(50*g.seed1*(1-g.seed1/20)),Math.floor(50*g.seed2*(1-g.seed2/20))),innings1:g.seed1+3,innings2:g.seed2+3});
ko=await koState();let hf=ko.schedule.find(g=>g.key==='HF1');assert(hf.ready);
const draw=result(25*hf.seed1,25*hf.seed2);
await assert.rejects(koSave('HF1',draw),/Sieger nach Entscheid/);
await koSave('HF1',{...draw,winner:2});
hf=ko.schedule.find(g=>g.key==='HF2');await koSave('HF2',result(40*hf.seed1,30*hf.seed2));
ko=await koState();assert.equal(ko.schedule.find(g=>g.key==='F').seed1,ko.schedule.find(g=>g.key==='HF1').seed2);
for(const g of ko.schedule.filter(g=>g.stage==='final'&&!ko.results[g.key]))await koSave(g.key,result(40*g.seed1,30*g.seed2));
ko=await koState();assert.equal(stats.finalStandings(ko).ranks.length,8);
// A KO percentage draw waits for a decision even when absolute scores differ.
let finalGame=ko.schedule.find(g=>g.key==='F');await koSave('F',null);
await db.query('insert into public.tournament_operation_tables(id,event_id,assignment) values($1,$2,$3::jsonb)',['tb02',koId,finalGame]);
const liveDraw={...result(25*finalGame.seed2,25*finalGame.seed1),swapped:true,active:1,done:true};
await db.query('insert into public.tournament_live_games(event_id,game_key,state) values($1,$2,$3::jsonb)',[koId,'F',liveDraw]);
await scalar('select public.tournament_save_ready($1)',['tb02']);assert(!(await koState()).results.F);
await assert.rejects(scalar('select public.tournament_table_input($1,$2,$3,0,$4,0)',['tb02',koId,'F','finish']),/Sieger nach Entscheid/);
await scalar('select public.tournament_table_input($1,$2,$3,0,$4,2)',['tb02',koId,'F','finish']);
assert.equal((await koState()).results.F.winner,1); // displayed side 2 is canonical side 1
koVersion=await scalar('select version from public.result_events where id=$1',[koId]);await koSave('F',null);
await db.query('update public.tournament_live_games set state=$3::jsonb where event_id=$1 and game_key=$2',[koId,'F',{...result(40,40),done:true}]);
await scalar('select public.tournament_save_ready($1)',['tb02']);
assert.equal((await koState()).results.F.winner,scoring.compare(ko.snapshot,finalGame,result(40,40)));
// Live table input: personal targets, max innings, swapped sides and auto-save.
let live=await state();const liveGame=live.schedule.find(g=>!live.results[g.key]);
await db.query('insert into public.tournament_operation_tables(id,event_id,assignment) values($1,$2,$3::jsonb)',['tb01',id,liveGame]);
const input=(action,value=0)=>scalar('select public.tournament_table_input($1,$2,$3,(select coalesce((select version from public.tournament_live_games where event_id=$2 and game_key=$3),0)),$4,$5)',['tb01',id,liveGame.key,action,value]);
await input('swap');
const target1=scoring.playerTarget(live.snapshot,liveGame.seed2),target2=scoring.playerTarget(live.snapshot,liveGame.seed1);
await assert.rejects(input('points',target1+1),/Spielziel/);
// Simulate reaching the last inning with swapped colors and unequal targets.
await db.query('update public.tournament_live_games set state=$3::jsonb where event_id=$1 and game_key=$2',[id,liveGame.key,{score1:Math.floor(target1*0.6),score2:Math.floor(target2*0.8),innings1:20,innings2:19,high1:10,high2:10,series1:0,series2:0,active:2,swapped:true,done:false}]);
let table=await input('turn');assert.equal(table.live_state.done,true);
await scalar('select public.tournament_save_ready($1)',['tb01']);live=await state();assert(live.results[liveGame.key]);assert.equal(scoring.compare(live.snapshot,liveGame,live.results[liveGame.key]),1);
const reload=require('../js/t15_clubcloud_reload.js');
const fresh={...koInv,participants:koInv.participants.map(({ballCount,...p})=>p)};
const prepared=reload.prepare({...ko,source_url:koInv.sourceUrl},fresh,[]);assert.equal(prepared.participants[0].ballCount,'50');
// Invitation validation accepts a comment goal for handicap events, but requires every target.
const calendarContext={ResultModes:modes,ResultScoring:scoring};vm.createContext(calendarContext);vm.runInContext(fs.readFileSync('js/calendar_results.js','utf8'),calendarContext);
calendarContext.validateT15ResultInvitation(koInv);
assert.throws(()=>calendarContext.validateT15ResultInvitation({...koInv,participants:koInv.participants.map((p,i)=>i===0?{...p,ballCount:'0'}:p)}),/Ballzahl/);
await db.close();console.log('PASS: personal targets, exact percentages, group PP/BED/totals, T15 finals and draws, all modes, manual form, live swapped targets/auto-save, reload and validation');
})().catch(error=>{console.error(error);process.exit(1);});
