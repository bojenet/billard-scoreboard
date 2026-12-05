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

await db.exec(fs.readFileSync('supabase/migrations/20261205100000_edit_result_pass_numbers.sql','utf8'));
await db.exec("create trigger protect_started_live_tournament before update of snapshot on public.result_events for each row execute function public.protect_started_live_tournament();create or replace function public.is_admin(uuid) returns boolean language sql as $$select false$$;");
const owner='f3250000-0000-4000-8000-000000000001',outsider='f3250000-0000-4000-8000-000000000002',editor='f3250000-0000-4000-8000-000000000003';
for(const id of [owner,outsider,editor])await db.query('insert into auth.users values($1,$2)',[id,id+'@example.invalid']);
const as=uid=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid]);await as(owner);
const inv={title:'Test',date:'2026-12-05',sourceUrl:'https://example.invalid/pass',selectedModeCode:'T3',playingTargetPoints:'100',playingTargetInnings:'20',participants:Array.from({length:4},(_,i)=>({number:String(i+1),name:'Spieler '+(i+1),passNo:'old-'+i}))};
const id=await scalar('select public.create_t15_result_event($1::jsonb)',[inv]);let version=1;
const state=()=>scalar('select to_jsonb(e) from public.result_events e where id=$1',[id]);
const update=(seed,pass,v=version)=>scalar('select public.update_result_pass_number($1,$2,$3,$4)',[id,seed,pass,v]);
const result={score1:50,score2:30,innings1:20,innings2:20,high1:10,high2:10};
version=await scalar('select public.save_t15_result($1,$2,$3::jsonb,$4)',[id,'R1',result,version]);
await db.query('insert into public.tournament_live_games(event_id,game_key,state,version) values($1,$2,$3::jsonb,1)',[id,'R2',{score1:10,score2:5}]);
const before=await state();
version=await update(1,'  001234  ');let after=await state();
assert.equal(after.snapshot.participants[0].passNo,'001234');assert.equal(after.version,before.version+1);
const clean=s=>({...s,participants:s.participants.map(({passNo,...p})=>p)});
assert.deepEqual(clean(after.snapshot),clean(before.snapshot));assert.deepEqual(after.results,before.results);assert.deepEqual(after.group_order,before.group_order);
assert.deepEqual(await scalar('select state from public.tournament_live_games where event_id=$1',[id]),{score1:10,score2:5});
assert.equal(await update(1,'001234'),version); // no-op
await assert.rejects(update(1,'changed',version-1),/VERSION_CONFLICT/);
await assert.rejects(update(100,'changed'),/Teilnehmer/);
await assert.rejects(update(1,'x'.repeat(65)),/64 Zeichen/);
await as(outsider);await assert.rejects(update(1,'hacked'),/Kein Zugriff/);
await db.query('insert into public.result_event_members(event_id,user_id,granted_by) values($1,$2,$3)',[id,editor,owner]);await as(editor);version=await update(2,'0002');
assert.equal((await state()).snapshot.participants[1].passNo,'0002');
await as(owner);
await assert.rejects(db.query("update public.result_events set snapshot=jsonb_set(snapshot,'{playingTargetPoints}','200') where id=$1",[id]),/bereits begonnen/);
await db.query("update public.result_events set status='completed' where id=$1",[id]);await assert.rejects(update(1,'closed'),/Korrekturen öffnen/);
const history=await scalar("select count(*)::integer from public.result_event_history where event_id=$1 and action='Passnummer aktualisiert'",[id]);assert.equal(history,2);
await db.close();console.log('PASS: save after results/live start, leading zeros, no sporting-data changes, history, no-op, versions, access, editor permission, limits, completed guard and live protection');
})().catch(error=>{console.error(error);process.exit(1);});
