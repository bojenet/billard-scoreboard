begin;
create or replace function public.result_mode(p_code text) returns jsonb language sql immutable set search_path='' as $$
 select case
 when p_code='T3' then '{"count":4,"kind":"roundRobin","A":[1,2,3,4],"pairs":[[2,3],[1,4],[2,4],[1,3],[3,4],[1,2]]}'::jsonb
 when p_code in ('T4','T5') then '{"count":5,"kind":"roundRobin","A":[1,2,3,4,5],"pairs":[[2,4],[1,5],[1,4],[2,3],[2,5],[3,4],[1,3],[4,5],[3,5],[1,2]]}'::jsonb
 when p_code in ('T7','T8') then '{"count":6,"kind":"roundRobin","A":[1,2,3,4,5,6],"pairs":[[2,5],[3,4],[1,6],[3,6],[1,5],[2,4],[1,4],[2,3],[5,6],[4,5],[2,6],[1,3],[1,2],[4,6],[3,5]]}'::jsonb
 when p_code in ('T11','T12') then '{"count":7,"kind":"roundRobin","A":[1,2,3,4,5,6,7],"pairs":[[3,6],[4,5],[2,7],[5,6],[4,7],[1,3],[2,4],[1,5],[6,7],[1,7],[2,6],[3,5],[3,4],[1,6],[2,5],[5,7],[2,3],[1,4],[1,2],[3,7],[4,6]]}'::jsonb
 when p_code='T10' then '{"count":7,"kind":"groupKo","A":[1,4,5],"B":[2,3,6,7]}'::jsonb
 when p_code='T13' then '{"count":8,"kind":"groupFinal","A":[1,4,5,8],"B":[2,3,6,7]}'::jsonb
 when p_code='T15' then '{"count":8,"kind":"groupKo","A":[1,4,5,8],"B":[2,3,6,7]}'::jsonb
 when p_code='T16b' then '{"count":9,"kind":"groupKo","A":[1,4,9],"B":[2,5,8],"C":[3,6,7]}'::jsonb
 when p_code='T16' then '{"count":9,"kind":"groupKo","A":[1,4,5,7,9],"B":[2,3,6,8]}'::jsonb
 when p_code in ('T18','T19') then '{"count":10,"kind":"groupKo","A":[1,4,5,7,10],"B":[2,3,6,8,9]}'::jsonb
 when p_code='T21' then '{"count":11,"kind":"groupKo","A":[1,4,7],"B":[2,5,8,11],"C":[3,6,9,10]}'::jsonb
 else null end;
$$;

create or replace function public.result_group_pairs(p_snapshot jsonb,p_group text) returns jsonb language plpgsql immutable set search_path='' as $$
declare cfg jsonb:=public.result_mode(p_snapshot->>'selectedModeCode');seeds jsonb;pairs jsonb;p jsonb;out jsonb:='[]';i integer:=0;rr boolean;t21 boolean;slots jsonb;
begin
 if cfg is null then raise exception 'Nicht unterstützter Turniermodus.';end if;
 seeds:=cfg->p_group;if seeds is null then return '[]';end if;
 rr:=cfg->>'kind'='roundRobin';
 t21:=p_snapshot->>'selectedModeCode'='T21';
 slots:=case p_group when 'A' then '[[1,1],[2,3],[3,2]]'::jsonb when 'B' then '[[1,3],[2,2],[3,1],[3,3],[4,1],[4,2]]'::jsonb else '[[1,2],[1,4],[2,1],[2,4],[3,4],[4,3]]'::jsonb end;
 pairs:=case when t21 and p_group='B' then '[[1,4],[2,3],[1,3],[2,4],[3,4],[1,2]]'::jsonb when t21 and p_group='C' then '[[1,4],[2,3],[2,4],[1,3],[1,2],[3,4]]'::jsonb when p_snapshot->>'selectedModeCode'='T16' and p_group='B' then '[[1,4],[3,2],[1,3],[4,2],[1,2],[3,4]]'::jsonb when rr then cfg->'pairs' when jsonb_array_length(seeds)=5 then '[[3,4],[2,5],[1,5],[2,4],[4,5],[1,3],[2,3],[1,4],[1,2],[3,5]]'::jsonb when jsonb_array_length(seeds)=3 then '[[1,3],[2,3],[1,2]]'::jsonb else '[[1,4],[2,3],[1,3],[4,2],[1,2],[3,4]]'::jsonb end;
 for p in select value from jsonb_array_elements(pairs) loop
  i:=i+1;
  out:=out||jsonb_build_array(jsonb_build_object('key',case when rr then 'R' else p_group end||i,'stage',p_group,'label','Partie '||i,'roundLabel',case when rr then 'Hauptrunde' else 'Gruppe '||p_group end,
    'seed1',case when rr then (p->>0)::integer else (seeds->>((p->>0)::integer-1))::integer end,
    'seed2',case when rr then (p->>1)::integer else (seeds->>((p->>1)::integer-1))::integer end,'ready',true)||case when t21 then jsonb_build_object('round',(slots->(i-1)->>0)::integer,'table',(slots->(i-1)->>1)::integer) else '{}'::jsonb end);
 end loop;return out;
end $$;

-- Rank equal group positions across the three groups. Group A has no fourth.
create function public.t21_position_ranking(p_snapshot jsonb,p_results jsonb,p_position integer) returns jsonb
language sql immutable set search_path='' as $$
 with candidates as (
  select public.result_group_stats(p_snapshot,p_results,g)->(p_position-1)||jsonb_build_object('group',g) as r
  from unnest(array['A','B','C']) g
  where jsonb_array_length(public.result_mode(p_snapshot->>'selectedModeCode')->g)>=p_position
 ), ranked as (
  select r,count(*) over(partition by r->>'points',r->>'gd',r->>'high')>1 as tied from candidates
 ) select coalesce(jsonb_agg(r||jsonb_build_object('cross_tied',tied) order by (r->>'points')::integer desc,(r->>'gd')::numeric desc,(r->>'high')::integer desc,(r->>'seed')::integer),'[]'::jsonb) from ranked;
$$;

create function public.t21_result_schedule(p_snapshot jsonb,p_results jsonb) returns jsonb
language plpgsql immutable set search_path='' as $$
declare plan jsonb;g jsonb;stats jsonb;winners jsonb;seconds jsonb;thirds jsonb;fourths jsonb;complete boolean:=true;
 first1 integer;first2 integer;loser1 integer;loser2 integer;r jsonb;
begin
 select jsonb_agg(value order by (value->>'round')::integer,(value->>'table')::integer) into plan
 from jsonb_array_elements(public.result_group_pairs(p_snapshot,'A')||public.result_group_pairs(p_snapshot,'B')||public.result_group_pairs(p_snapshot,'C'));
 for g in select value from jsonb_array_elements(plan) loop if not(p_results ? (g->>'key')) then complete:=false;end if;end loop;
 stats:=public.result_group_stats(p_snapshot,p_results,'A')||public.result_group_stats(p_snapshot,p_results,'B')||public.result_group_stats(p_snapshot,p_results,'C');
 if exists(select 1 from jsonb_array_elements(stats) where (value->>'tied')::boolean) then complete:=false;end if;
 winners:=public.t21_position_ranking(p_snapshot,p_results,1);
 seconds:=public.t21_position_ranking(p_snapshot,p_results,2);
 thirds:=public.t21_position_ranking(p_snapshot,p_results,3);
 fourths:=public.t21_position_ranking(p_snapshot,p_results,4);
 if exists(select 1 from jsonb_array_elements(winners||seconds||thirds||fourths) where (value->>'cross_tied')::boolean) then complete:=false;end if;
 if complete then
  r:=p_results->'HF1';if r is not null then
   first1:=case when (r->>'winner')::integer=1 then (seconds->0->>'seed')::integer else (winners->0->>'seed')::integer end;
   loser1:=case when (r->>'winner')::integer=1 then (winners->0->>'seed')::integer else (seconds->0->>'seed')::integer end;
  end if;
  r:=p_results->'HF2';if r is not null then
   first2:=case when (r->>'winner')::integer=1 then (winners->1->>'seed')::integer else (winners->2->>'seed')::integer end;
   loser2:=case when (r->>'winner')::integer=1 then (winners->2->>'seed')::integer else (winners->1->>'seed')::integer end;
  end if;
 end if;
 -- STO T21: the worse fourth finishes eleventh without a placement match.
 return plan||jsonb_build_array(
  jsonb_build_object('key','P9','stage','final','round',5,'label','Spiel um Platz 9','seed1',case when complete then (fourths->0->>'seed')::integer end,'seed2',case when complete then (thirds->2->>'seed')::integer end,'ready',complete),
  jsonb_build_object('key','P7','stage','final','round',5,'label','Spiel um Platz 7','seed1',case when complete then (thirds->0->>'seed')::integer end,'seed2',case when complete then (thirds->1->>'seed')::integer end,'ready',complete),
  jsonb_build_object('key','HF1','stage','final','round',5,'label','Halbfinale 1','seed1',case when complete then (seconds->0->>'seed')::integer end,'seed2',case when complete then (winners->0->>'seed')::integer end,'ready',complete),
  jsonb_build_object('key','HF2','stage','final','round',5,'label','Halbfinale 2','seed1',case when complete then (winners->1->>'seed')::integer end,'seed2',case when complete then (winners->2->>'seed')::integer end,'ready',complete),
  jsonb_build_object('key','P5','stage','final','round',6,'label','Spiel um Platz 5','seed1',case when complete then (seconds->1->>'seed')::integer end,'seed2',case when complete then (seconds->2->>'seed')::integer end,'ready',complete),
  jsonb_build_object('key','P3','stage','final','round',6,'label','Spiel um Platz 3','seed1',loser1,'seed2',loser2,'ready',first1 is not null and first2 is not null),
  jsonb_build_object('key','F','stage','final','round',6,'label','Finale','seed1',first1,'seed2',first2,'ready',first1 is not null and first2 is not null));
end $$;
revoke all on function public.t21_position_ranking(jsonb,jsonb,integer),public.t21_result_schedule(jsonb,jsonb) from public,anon,authenticated;
create or replace function public.result_schedule(p_snapshot jsonb,p_results jsonb,p_order jsonb default '{}') returns jsonb language plpgsql immutable set search_path='' as $$
declare cfg jsonb:=public.result_mode(p_snapshot->>'selectedModeCode');out jsonb;g jsonb;a jsonb;b jsonb;complete boolean:=true;
 a1 integer;a2 integer;a3 integer;a4 integer;a5 integer;b1 integer;b2 integer;b3 integer;b4 integer;b5 integer;w1 integer;w2 integer;l1 integer;l2 integer;r jsonb;p8winner integer;
begin
 if p_snapshot->>'selectedModeCode'='T21' then return public.t21_result_schedule(p_snapshot,p_results);end if;
 if p_snapshot->>'selectedModeCode'='T16b' then return public.t16b_result_schedule(p_snapshot,p_results);end if;
 if cfg is null then raise exception 'Nicht unterstützter Turniermodus.';end if;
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
commit;
