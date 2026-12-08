-- Only explicit, authorized refreshes write snapshots. No expiry or automatic scraping.
create table public.nbv_calendar_snapshots (
  season text not null,
  discipline_id text not null,
  events jsonb not null,
  fetched_at timestamptz not null default now(),
  primary key (season, discipline_id)
);
alter table public.nbv_calendar_snapshots enable row level security;
revoke all on public.nbv_calendar_snapshots from anon, authenticated;
grant all on public.nbv_calendar_snapshots to service_role;
