begin;
-- Result rules are bound to the invitation snapshot, including each personal target.
create function public.result_is_vorgabepokal(p_snapshot jsonb) returns boolean
language sql immutable set search_path='' as $$
 select concat_ws(' ',p_snapshot->>'title',p_snapshot->>'shortCode',p_snapshot->>'discipline',p_snapshot->>'category',p_snapshot->>'tournamentType') ~* 'vorgabe[[:space:]-]*pokal';
$$;
create function public.result_player_target(p_snapshot jsonb,p_seed integer) returns integer
language plpgsql immutable set search_path='' as $$
declare target_text text;
begin
 if public.result_is_vorgabepokal(p_snapshot) then
  select value->>'ballCount' into target_text from jsonb_array_elements(p_snapshot->'participants') with ordinality p(value,ord)
  where coalesce(nullif(value->>'seed','')::integer,nullif(value->>'number','')::integer,ord::integer)=p_seed;
 else target_text:=p_snapshot->>'playingTargetPoints';end if;
 if coalesce(target_text,'') !~ '^[0-9]+$' or length(target_text)>7 then raise exception 'Für die Vorgabewertung benötigt jeder Spieler eine positive Ballzahl.';end if;
 if target_text::integer not between 1 and 1000000 then raise exception 'Die Ballzahl muss zwischen 1 und 1000000 liegen.';end if;
 return target_text::integer;
end $$;
create function public.result_match_winner(p_snapshot jsonb,p_match jsonb,p_result jsonb) returns integer
language plpgsql immutable set search_path='' as $$
declare difference numeric;
begin
 -- Compare exact ratios; do not round percentages before deciding a game.
 if public.result_is_vorgabepokal(p_snapshot) then
  difference:=(p_result->>'score1')::numeric*public.result_player_target(p_snapshot,(p_match->>'seed2')::integer)
             -(p_result->>'score2')::numeric*public.result_player_target(p_snapshot,(p_match->>'seed1')::integer);
 else difference:=(p_result->>'score1')::numeric-(p_result->>'score2')::numeric;end if;
 return case when difference>0 then 1 when difference<0 then 2 else 0 end;
end $$;


create or replace function public.result_validate_snapshot(p_invitation jsonb) returns jsonb language plpgsql immutable set search_path='' as $$
declare cfg jsonb:=public.result_mode(p_invitation->>'selectedModeCode'); normalized jsonb:='[]';p jsonb;s integer;i integer:=0;seeds integer[]:='{}';n integer;vorgabe boolean:=public.result_is_vorgabepokal(p_invitation);
begin
 if cfg is null then raise exception 'Dieser Turniermodus wird noch nicht unterstützt.';end if;
 n:=(cfg->>'count')::integer;
 if jsonb_typeof(p_invitation->'participants') is distinct from 'array' then raise exception 'Die Teilnehmerliste fehlt.';end if;
 if jsonb_array_length(p_invitation->'participants')<>n then raise exception '% benötigt genau % Teilnehmer.',p_invitation->>'selectedModeCode',n;end if;
 if (not vorgabe and coalesce(p_invitation->>'playingTargetPoints','') !~ '^[0-9]+$') or coalesce(p_invitation->>'playingTargetInnings','') !~ '^[0-9]+$' then raise exception 'Punkte und Aufnahmen müssen positive ganze Zahlen sein.';end if;
 if (not vorgabe and case when coalesce(p_invitation->>'playingTargetPoints','') ~ '^[0-9]+$' then (p_invitation->>'playingTargetPoints')::numeric not between 1 and 1000000 else true end) or (p_invitation->>'playingTargetInnings')::numeric not between 1 and 1000000 then raise exception 'Punkte und Aufnahmen müssen zwischen 1 und 1000000 liegen.';end if;
 for p in select value from jsonb_array_elements(p_invitation->'participants') loop
  i:=i+1;s:=coalesce(nullif(p->>'number','')::integer,i);
  if s not between 1 and n or s=any(seeds) or trim(coalesce(p->>'name',''))='' then raise exception 'Setzliste unvollständig oder doppelte Setzplätze.';end if;
  if vorgabe then
   if coalesce(p->>'ballCount','') !~ '^[0-9]+$' or length(p->>'ballCount')>7 then raise exception 'Für jeden Spieler ist eine positive Ballzahl erforderlich.';end if;
   if (p->>'ballCount')::integer not between 1 and 1000000 then raise exception 'Die Ballzahl muss zwischen 1 und 1000000 liegen.';end if;
  end if;
  seeds:=array_append(seeds,s);normalized:=normalized||jsonb_build_array(p||jsonb_build_object('seed',s));
 end loop;
 return p_invitation||jsonb_build_object('participants',normalized);
end $$;

create or replace function public.result_group_stats(p_snapshot jsonb,p_results jsonb,p_group text) returns jsonb language plpgsql immutable set search_path='' as $$
declare cfg jsonb:=public.result_mode(p_snapshot->>'selectedModeCode');seed integer;g jsonb;r jsonb;side integer;points integer;balls integer;innings integer;high integer;played integer;winner integer;out jsonb:='[]';ordered jsonb;
begin
 for seed in select value::integer from jsonb_array_elements_text(coalesce(cfg->p_group,'[]')) loop
  points:=0;balls:=0;innings:=0;high:=0;played:=0;
  for g in select value from jsonb_array_elements(public.result_group_pairs(p_snapshot,p_group)) loop
   r:=p_results->(g->>'key');if r is null then continue;end if;
   side:=case when (g->>'seed1')::integer=seed then 1 when (g->>'seed2')::integer=seed then 2 else 0 end;if side=0 then continue;end if;
   played:=played+1;balls:=balls+(r->>('score'||side))::integer;innings:=innings+(r->>('innings'||side))::integer;high:=greatest(high,(r->>('high'||side))::integer);
   winner:=public.result_match_winner(p_snapshot,g,r);
   points:=points+case when winner=0 then 1 when winner=side then 2 else 0 end;
  end loop;
  out:=out||jsonb_build_array(jsonb_build_object('seed',seed,'points',points,'balls',balls,'innings',innings,'high',high,'played',played,'gd',case when innings>0 then trunc(balls::numeric/innings,3) else 0 end));
 end loop;
 select coalesce(jsonb_agg(v||jsonb_build_object('rank',rank,'tied',tie_count>1) order by rank,(v->>'seed')::integer),'[]') into ordered from (
 select value v,count(*) over(partition by value->>'points',value->>'gd',value->>'high') tie_count,
 rank() over(order by (value->>'points')::integer desc,(value->>'gd')::numeric desc,(value->>'high')::integer desc) rank from jsonb_array_elements(out)) q;
 return ordered;
end $$;

create or replace function public.save_t15_result(p_id uuid,p_key text,p_result jsonb,p_version integer,p_reset_dependents boolean default false) returns integer language plpgsql security definer set search_path='' as $$
declare e public.result_events%rowtype; old_state jsonb; g jsonb; v integer; f text; side integer; winner integer; remove_keys text[]:='{}'; k text; next_results jsonb;
begin
 select * into strict e from public.result_events where id=p_id for update;
 if not public.result_can_access(p_id) then raise exception 'Kein Zugriff auf dieses Turnier.';end if;
 if e.status<>'open' then raise exception 'Turnier ist abgeschlossen. Die Turnierleitung muss es wieder öffnen.';end if;
 if e.version is distinct from p_version then raise exception 'VERSION_CONFLICT: Ein anderer Benutzer hat gespeichert. Bitte neu laden.';end if;
 select value into g from jsonb_array_elements(public.result_schedule(e.snapshot,e.results,e.group_order)) where value->>'key'=p_key;
 if g is null or not (g->>'ready')::boolean then raise exception 'Paarung steht noch nicht fest. Zuerst Gruppen und Gleichstände klären.';end if;
 old_state:=jsonb_build_object('results',e.results,'group_order',e.group_order,'version',e.version);
 if p_result is not null and p_result<>'null'::jsonb then
  for side in 1..2 loop
   foreach f in array array['score','innings','high'] loop
    if jsonb_typeof(p_result->(f||side)) is distinct from 'number' or (p_result->>(f||side)) !~ '^[0-9]+$' then raise exception 'Bitte vollständige ganzzahlige Ergebnisse eingeben.';end if;
    v:=(p_result->>(f||side))::integer;
    if v>1000000 then raise exception 'Eingabe ist zu groß.';end if;
   end loop;
   if (p_result->>('innings'||side))::integer<1 or (p_result->>('high'||side))::integer>(p_result->>('score'||side))::integer then raise exception 'Aufnahmen müssen positiv sein; HS darf die Punkte nicht überschreiten.';end if;
  end loop;
  p_result:=jsonb_build_object('score1',p_result->'score1','score2',p_result->'score2','innings1',p_result->'innings1','innings2',p_result->'innings2','high1',p_result->'high1','high2',p_result->'high2','winner',p_result->'winner');
  if g->>'stage'='final' then
   winner:=public.result_match_winner(e.snapshot,g,p_result);
   if winner=0 then
    winner:=(p_result->>'winner')::integer;if winner is null or winner not in(1,2) then raise exception 'Bei Gleichstand den Sieger nach Entscheid auswählen.';end if;
   end if;
   p_result:=p_result||jsonb_build_object('winner',winner);
  else p_result:=p_result-'winner';end if;
 end if;
 if (e.results->p_key) is not distinct from nullif(p_result,'null'::jsonb) then return e.version;end if;
 if g->>'stage' in ('A','B','C') then remove_keys:=array['HF1','HF2','P8','P9','P7','P5','P3','F'];
 elsif p_key in('HF1','HF2') then remove_keys:=array['P3','F'];elsif p_key='P8' then remove_keys:=array['P7'];end if;
 foreach k in array remove_keys loop
  if e.results ? k and not p_reset_dependents then raise exception 'DEPENDENTS_EXIST: Bereits erfasste Folgepartien müssen zurückgesetzt werden. Bitte bestätigen.';end if;
 end loop;
 next_results:=e.results-remove_keys;
 if p_result is null or p_result='null'::jsonb then next_results:=next_results-p_key;else next_results:=jsonb_set(next_results,array[p_key],p_result);end if;
 update public.result_events set results=next_results,group_order=case when g->>'stage' in('A','B','C') then group_order-(g->>'stage') else group_order end,version=version+1,updated_at=now() where id=p_id returning * into e;
 insert into public.result_event_history(event_id,actor_id,action,before_state,after_state) values(p_id,auth.uid(),'Ergebnis '||p_key,old_state,jsonb_build_object('results',e.results,'group_order',e.group_order,'version',e.version));
 return e.version;
end $$;

create function public.vorgabe_t15_schedule(p_snapshot jsonb,p_results jsonb,p_order jsonb default '{}') returns jsonb language plpgsql immutable set search_path='' as $$
declare a jsonb; b jsonb; g jsonb; output jsonb; complete boolean:=true; a1 integer; a2 integer; a3 integer; a4 integer; b1 integer; b2 integer; b3 integer; b4 integer; w1 integer; w2 integer; l1 integer; l2 integer; r jsonb;
begin
 output:=public.t15_group_pairs('A')||public.t15_group_pairs('B');
 for g in select value from jsonb_array_elements(output) loop if not (p_results ? (g->>'key')) then complete:=false; end if; end loop;
 a:=public.result_group_stats(p_snapshot,p_results,'A'); b:=public.result_group_stats(p_snapshot,p_results,'B');
 if exists(select 1 from jsonb_array_elements(a||b) where (value->>'tied')::boolean) then complete:=false;end if;
 if complete then
  a1:=(a->0->>'seed')::integer;a2:=(a->1->>'seed')::integer;a3:=(a->2->>'seed')::integer;a4:=(a->3->>'seed')::integer;
  b1:=(b->0->>'seed')::integer;b2:=(b->1->>'seed')::integer;b3:=(b->2->>'seed')::integer;b4:=(b->3->>'seed')::integer;
  r:=p_results->'HF1';if r is not null then w1:=case when (r->>'winner')::integer=1 then a1 else b2 end;l1:=case when (r->>'winner')::integer=1 then b2 else a1 end;end if;
  r:=p_results->'HF2';if r is not null then w2:=case when (r->>'winner')::integer=1 then b1 else a2 end;l2:=case when (r->>'winner')::integer=1 then a2 else b1 end;end if;
 end if;
 output:=output||jsonb_build_array(
  jsonb_build_object('key','HF1','stage','final','label','Halbfinale 1','seed1',a1,'seed2',b2,'ready',complete),
  jsonb_build_object('key','HF2','stage','final','label','Halbfinale 2','seed1',b1,'seed2',a2,'ready',complete),
  jsonb_build_object('key','P7','stage','final','label','Spiel um Platz 7','seed1',a4,'seed2',b4,'ready',complete),
  jsonb_build_object('key','P5','stage','final','label','Spiel um Platz 5','seed1',a3,'seed2',b3,'ready',complete),
  jsonb_build_object('key','P3','stage','final','label','Spiel um Platz 3','seed1',l1,'seed2',l2,'ready',w1 is not null and w2 is not null),
  jsonb_build_object('key','F','stage','final','label','Finale','seed1',w1,'seed2',w2,'ready',w1 is not null and w2 is not null));
 return output;
end $$;

create or replace function public.result_schedule(p_snapshot jsonb,p_results jsonb,p_order jsonb default '{}') returns jsonb language plpgsql immutable set search_path='' as $$
declare cfg jsonb:=public.result_mode(p_snapshot->>'selectedModeCode');out jsonb;g jsonb;a jsonb;b jsonb;complete boolean:=true;
 a1 integer;a2 integer;a3 integer;a4 integer;a5 integer;b1 integer;b2 integer;b3 integer;b4 integer;b5 integer;w1 integer;w2 integer;l1 integer;l2 integer;r jsonb;p8winner integer;
begin
 if p_snapshot->>'selectedModeCode'='T21' then return public.t21_result_schedule(p_snapshot,p_results);end if;
 if p_snapshot->>'selectedModeCode'='T16b' then return public.t16b_result_schedule(p_snapshot,p_results);end if;
 if cfg is null then raise exception 'Nicht unterstützter Turniermodus.';end if;
 if p_snapshot->>'selectedModeCode'='T15' and public.result_is_vorgabepokal(p_snapshot) then return public.vorgabe_t15_schedule(p_snapshot,p_results,p_order);end if;
 if p_snapshot->>'selectedModeCode'='T15' then return public.t15_schedule(p_results,p_order);end if;
 out:=public.result_group_pairs(p_snapshot,'A');
 if cfg->>'kind'='roundRobin' then return out;end if;
 out:=out||public.result_group_pairs(p_snapshot,'B');
 for g in select value from jsonb_array_elements(out) loop if not p_results ? (g->>'key') then complete:=false;end if;end loop;
 a:=public.result_group_stats(p_snapshot,p_results,'A');b:=public.result_group_stats(p_snapshot,p_results,'B');
 if exists(select 1 from jsonb_array_elements(a||b) where (value->>'tied')::boolean) then complete:=false;end if;
 if complete then
  a1:=(a->0->>'seed')::integer;a2:=(a->1->>'seed')::integer;a3:=(a->2->>'seed')::integer;
  b1:=(b->0->>'seed')::integer;b2:=(b->1->>'seed')::integer;b3:=(b->2->>'seed')::integer;b4:=(b->3->>'seed')::integer;
  a4:=(a->3->>'seed')::integer;a5:=(a->4->>'seed')::integer;b5:=(b->4->>'seed')::integer;
  r:=p_results->'P8';if r is not null then p8winner:=case when coalesce((p_snapshot->>'t16PlacementVersion')::integer,1)>=2 then case when (r->>'winner')::integer=1 then a5 else b4 end else case when (r->>'winner')::integer=1 then a4 else a5 end end;end if;
  r:=p_results->'HF1';if r is not null then w1:=case when (r->>'winner')::integer=1 then a1 else b2 end;l1:=case when (r->>'winner')::integer=1 then b2 else a1 end;end if;
  r:=p_results->'HF2';if r is not null then w2:=case when (r->>'winner')::integer=1 then b1 else a2 end;l2:=case when (r->>'winner')::integer=1 then a2 else b1 end;end if;
 end if;
 if cfg->>'kind'='groupFinal' then
  return out||jsonb_build_array(
   jsonb_build_object('key','P7','stage','final','label','Spiel um Platz 7','seed1',a4,'seed2',b4,'ready',complete),
   jsonb_build_object('key','P5','stage','final','label','Spiel um Platz 5','seed1',a3,'seed2',b3,'ready',complete),
   jsonb_build_object('key','P3','stage','final','label','Spiel um Platz 3','seed1',a2,'seed2',b2,'ready',complete),
   jsonb_build_object('key','F','stage','final','label','Finale','seed1',a1,'seed2',b1,'ready',complete));
 end if;
 return out||jsonb_build_array(
 jsonb_build_object('key','HF1','stage','final','label','Halbfinale 1','seed1',a1,'seed2',b2,'ready',complete),
 jsonb_build_object('key','HF2','stage','final','label','Halbfinale 2','seed1',b1,'seed2',a2,'ready',complete)
 )||case when p_snapshot->>'selectedModeCode'='T16' then jsonb_build_array(
 jsonb_build_object('key','P8','stage','final','label',case when coalesce((p_snapshot->>'t16PlacementVersion')::integer,1)>=2 then 'Spiel um Platz 9' else 'Spiel um Platz 8' end,'seed1',case when coalesce((p_snapshot->>'t16PlacementVersion')::integer,1)>=2 then a5 else a4 end,'seed2',case when coalesce((p_snapshot->>'t16PlacementVersion')::integer,1)>=2 then b4 else a5 end,'ready',complete),
 jsonb_build_object('key','P7','stage','final','label',case when coalesce((p_snapshot->>'t16PlacementVersion')::integer,1)>=2 then 'Spiel um Platz 7' else 'Spiel um Platz 7' end,'seed1',case when coalesce((p_snapshot->>'t16PlacementVersion')::integer,1)>=2 then a4 else p8winner end,'seed2',case when coalesce((p_snapshot->>'t16PlacementVersion')::integer,1)>=2 then p8winner else b4 end,'ready',complete and p8winner is not null)) else '[]'::jsonb end||case when p_snapshot->>'selectedModeCode' in ('T18','T19') then jsonb_build_array(
 jsonb_build_object('key','P9','stage','final','label','Spiel um Platz 9','seed1',a5,'seed2',b5,'ready',complete),
 jsonb_build_object('key','P7','stage','final','label','Spiel um Platz 7','seed1',a4,'seed2',b4,'ready',complete)) else '[]'::jsonb end||jsonb_build_array(
 jsonb_build_object('key','P5','stage','final','label','Spiel um Platz 5','seed1',a3,'seed2',b3,'ready',complete),
 jsonb_build_object('key','P3','stage','final','label','Spiel um Platz 3','seed1',l1,'seed2',l2,'ready',w1 is not null and w2 is not null),
 jsonb_build_object('key','F','stage','final','label','Finale','seed1',w1,'seed2',w2,'ready',w1 is not null and w2 is not null));
end $$;

create or replace function public.tournament_table_input(p_table text,p_event uuid,p_key text,p_version integer,p_action text,p_value integer default 0) returns jsonb
language plpgsql security definer set search_path='' as $$
declare e public.result_events%rowtype;t public.tournament_operation_tables%rowtype;l public.tournament_live_games%rowtype;s jsonb;before_score jsonb;h jsonb;g jsonb;side integer;points integer;series integer;innings integer;target integer;target1 integer;target2 integer;max_innings integer;new_version integer;r jsonb;
begin
 if not public.is_admin(auth.uid()) then raise exception 'Nur freigeschaltete Turniertische dürfen zählen.';end if;
 perform pg_advisory_xact_lock(823104);
 select * into strict e from public.result_events where id=p_event for update;
 select * into strict t from public.tournament_operation_tables where id=p_table for update;
 if t.event_id is distinct from p_event or t.assignment->>'key' is distinct from p_key then raise exception 'Die Tischzuordnung hat sich geändert. Bitte den aktuellen Stand laden.';end if;
 if t.paused then raise exception 'Das Turnier ist pausiert.';end if;
 if e.status<>'open' then raise exception 'Das Turnier ist abgeschlossen.';end if;
 if e.results ? p_key then raise exception 'Ergebnis bereits gespeichert. Korrekturen erfolgen in der manuellen Ergebniserfassung.';end if;
 select value into g from jsonb_array_elements(public.result_schedule(e.snapshot,e.results,e.group_order)) where value->>'key'=p_key;
 if g is null or not (g->>'ready')::boolean or g->>'seed1' is distinct from t.assignment->>'seed1' or g->>'seed2' is distinct from t.assignment->>'seed2' then raise exception 'Die Paarung hat sich geändert. Die Turnierleitung muss die Tischzuordnung prüfen.';end if;
 insert into public.tournament_live_games(event_id,game_key,state) values(p_event,p_key,public.tournament_initial_score()) on conflict do nothing;
 select * into strict l from public.tournament_live_games where event_id=p_event and game_key=p_key for update;
 if l.version is distinct from p_version then raise exception 'VERSION_CONFLICT: Spielstand wurde geändert. Aktuellen Stand laden; Eingabe nicht erneut automatisch senden.';end if;
 s:=l.state;before_score:=s;h:=l.history;side:=(s->>'active')::integer;
 target1:=public.result_player_target(e.snapshot,(g->>case when coalesce((s->>'swapped')::boolean,false) then 'seed2' else 'seed1' end)::integer);
 target2:=public.result_player_target(e.snapshot,(g->>case when coalesce((s->>'swapped')::boolean,false) then 'seed1' else 'seed2' end)::integer);
 target:=case when side=1 then target1 else target2 end;max_innings:=(e.snapshot->>'playingTargetInnings')::integer;
 if p_action='swap' then
  if coalesce((s->>'started')::boolean,false) or (s->>'score1')::integer<>0 or (s->>'score2')::integer<>0 or (s->>'innings1')::integer<>0 or (s->>'innings2')::integer<>0 then raise exception 'Spieler können nur vor der ersten Eingabe gewechselt werden.';end if;
  s:=s||jsonb_build_object('swapped',not coalesce((s->>'swapped')::boolean,false));
 elsif p_action='undo' then
  if jsonb_array_length(h)=0 then raise exception 'Keine Eingabe zum Rückgängigmachen.';end if;
  s:=h->(jsonb_array_length(h)-1);h:=h-(jsonb_array_length(h)-1);
 elsif p_action='finish' then
  if not (s->>'done')::boolean then raise exception 'Zuerst die Partie einschließlich Nachstoß und Aufnahmen beenden.';end if;
  r:=jsonb_build_object('score1',s->'score1','score2',s->'score2','innings1',s->'innings1','innings2',s->'innings2','high1',s->'high1','high2',s->'high2');
  if g->>'stage'='final' and public.result_match_winner(e.snapshot,g,public.tournament_ordered_result(r,s))=0 then
   if p_value not in (1,2) or p_value is null then raise exception 'Bei Gleichstand den Sieger nach Entscheid auswählen.';end if;
   r:=r||jsonb_build_object('winner',p_value);
  end if;
  r:=public.tournament_ordered_result(r,s);
  new_version:=public.save_t15_result(p_event,p_key,r,e.version,false);
  s:=s||'{"saved":true}'::jsonb;h:='[]';
 else
  if (s->>'done')::boolean then raise exception 'Partie beendet. Ergebnis speichern oder mit Rückgängig korrigieren.';end if;
  if p_action='points' then
   if p_value is null or p_value=0 or p_value not between -1000000 and 1000000 then raise exception 'Bitte eine gültige Punktezahl eingeben.';end if;
   points:=(s->>('score'||side))::integer+p_value;series:=(s->>('series'||side))::integer+p_value;
   if series<0 or points<0 then raise exception 'Nur Punkte der laufenden Aufnahme können abgezogen werden. Sonst Rückgängig verwenden.';end if;
   if points>target then raise exception 'Das Spielziel beträgt % Punkte.',target;end if;
   s:=s||jsonb_build_object('score'||side,points,'series'||side,series);
  elsif p_action='turn' then
   innings:=(s->>('innings'||side))::integer+1;
   if innings>max_innings then raise exception 'Maximale Aufnahmen erreicht.';end if;
   s:=s||jsonb_build_object('innings'||side,innings,'high'||side,greatest((s->>('high'||side))::integer,(s->>('series'||side))::integer),'series'||side,0,'active',3-side);
   if side=2 and ((s->>'score1')::integer>=target1 or (s->>'score2')::integer>=target2 or innings>=max_innings) then s:=s||'{"done":true}'::jsonb;end if;
  else raise exception 'Unbekannte Eingabe.';end if;
  s:=s||'{"started":true}'::jsonb;
  if jsonb_array_length(h)>=50 then h:=h-0;end if;h:=h||jsonb_build_array(before_score);
 end if;
 update public.tournament_live_games set state=s,history=h,version=version+1,updated_at=now() where event_id=p_event and game_key=p_key;
 if p_action in ('turn','finish') then perform public.tournament_dispatch_event(p_event);end if;
 return public.tournament_table_state(p_table);
end $$;

create or replace function public.tournament_save_ready(p_table text) returns void
language plpgsql security definer set search_path='' as $$
declare t public.tournament_operation_tables%rowtype;e public.result_events%rowtype;l public.tournament_live_games%rowtype;g jsonb;r jsonb;v integer;
begin
 perform pg_advisory_xact_lock(823104);
 select * into t from public.tournament_operation_tables where id=p_table;
 if t.event_id is null or t.assignment is null or t.paused then return;end if;
 select * into strict e from public.result_events where id=t.event_id for update;
 if e.status<>'open' or e.results ? (t.assignment->>'key') then return;end if;
 select * into l from public.tournament_live_games where event_id=e.id and game_key=t.assignment->>'key' for update;
 if not found or not coalesce((l.state->>'done')::boolean,false) or coalesce((l.state->>'saved')::boolean,false) then return;end if;
 select value into g from jsonb_array_elements(public.result_schedule(e.snapshot,e.results,e.group_order)) where value->>'key'=t.assignment->>'key';
 if g is null or not (g->>'ready')::boolean or g->>'seed1' is distinct from t.assignment->>'seed1' or g->>'seed2' is distinct from t.assignment->>'seed2' then return;end if;
 -- A drawn knockout game needs a human decision; never invent a winner.
 r:=jsonb_build_object('score1',l.state->'score1','score2',l.state->'score2','innings1',l.state->'innings1','innings2',l.state->'innings2','high1',l.state->'high1','high2',l.state->'high2');
 r:=public.tournament_ordered_result(r,l.state);
 if g->>'stage'='final' and public.result_match_winner(e.snapshot,g,r)=0 then return;end if;
 v:=public.save_t15_result(e.id,t.assignment->>'key',r,e.version,false);
 update public.tournament_live_games set state=state||'{"saved":true}'::jsonb,history='[]',version=version+1,updated_at=now() where event_id=e.id and game_key=t.assignment->>'key';
end $$;

revoke all on function public.result_is_vorgabepokal(jsonb),public.result_player_target(jsonb,integer),public.result_match_winner(jsonb,jsonb,jsonb),public.vorgabe_t15_schedule(jsonb,jsonb,jsonb) from public,anon,authenticated;
commit;
