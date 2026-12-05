begin;
-- Passport corrections do not change sporting data or invalidate live scores.
create function public.result_snapshot_without_pass_numbers(p_snapshot jsonb) returns jsonb
language sql immutable set search_path='' as $$
 select jsonb_set(p_snapshot,'{participants}',coalesce((select jsonb_agg(value-'passNo' order by ord) from jsonb_array_elements(p_snapshot->'participants') with ordinality p(value,ord)),'[]'::jsonb));
$$;
revoke all on function public.result_snapshot_without_pass_numbers(jsonb) from public,anon,authenticated;
create or replace function public.protect_started_live_tournament() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if public.result_snapshot_without_pass_numbers(new.snapshot-'tableIds') is distinct from public.result_snapshot_without_pass_numbers(old.snapshot-'tableIds')
 and exists(select 1 from public.tournament_live_games where event_id=old.id and version>0) then
  raise exception 'Die Punkteerfassung hat bereits begonnen. Teilnehmer, Modus und Spielziel dürfen nicht mehr geändert werden.';
 end if;
 return new;
end $$;
create function public.update_result_pass_number(p_id uuid,p_seed integer,p_pass_no text,p_version integer) returns integer
language plpgsql security definer set search_path='' as $$
declare e public.result_events%rowtype;position integer;before_pass text;next_pass text:=btrim(coalesce(p_pass_no,''));
begin
 select * into strict e from public.result_events where id=p_id for update;
 if not public.result_can_access(p_id) then raise exception 'Kein Zugriff auf dieses Turnier.';end if;
 if e.version is distinct from p_version then raise exception 'VERSION_CONFLICT: Turnier wurde geändert. Bitte neu laden.';end if;
 if e.status<>'open' or e.archived_ranking is not null then raise exception 'Turnier zuerst für Korrekturen öffnen.';end if;
 if length(next_pass)>64 then raise exception 'Die Passnummer darf höchstens 64 Zeichen enthalten.';end if;
 select ord::integer-1,value->>'passNo' into position,before_pass from jsonb_array_elements(e.snapshot->'participants') with ordinality p(value,ord) where (value->>'seed')::integer=p_seed;
 if position is null then raise exception 'Teilnehmer nicht gefunden.';end if;
 if coalesce(before_pass,'')=next_pass then return e.version;end if;
 update public.result_events set snapshot=jsonb_set(snapshot,array['participants',position::text,'passNo'],to_jsonb(next_pass)),version=version+1,updated_at=now() where id=p_id;
 insert into public.result_event_history(event_id,actor_id,action,before_state,after_state)
 values(p_id,auth.uid(),'Passnummer aktualisiert',jsonb_build_object('seed',p_seed,'passNo',before_pass),jsonb_build_object('seed',p_seed,'passNo',next_pass));
 return e.version+1;
end $$;
revoke all on function public.update_result_pass_number(uuid,integer,text,integer) from public,anon;
grant execute on function public.update_result_pass_number(uuid,integer,text,integer) to authenticated;
commit;
