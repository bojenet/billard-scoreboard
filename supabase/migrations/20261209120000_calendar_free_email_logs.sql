create table public.calendar_free_email_logs (
  id uuid primary key default gen_random_uuid(),
  event_id text not null default '',
  subject text not null,
  message_text text not null,
  recipient_count integer not null,
  is_test boolean not null default false,
  message_id text not null default '',
  sent_at timestamptz not null default now()
);
alter table public.calendar_free_email_logs enable row level security;
revoke all on public.calendar_free_email_logs from anon, authenticated;
grant all on public.calendar_free_email_logs to service_role;
