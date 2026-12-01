-- Keep-awake v2 (Dec 1): the twice-weekly ping in 002 only returned 'ok' without touching a table, and Supabase still
-- paused the project for inactivity on Nov 24. Now the ping reads real tables and writes a row, so it is real database work.
create table if not exists public.keepalive (id int primary key default 1 check (id = 1), at timestamptz not null default now(), n bigint not null default 0);
alter table public.keepalive enable row level security;               -- no policies: only the function below can touch it
insert into public.keepalive (id) values (1) on conflict do nothing;
create or replace function public.ping() returns text language plpgsql volatile security definer set search_path = public as $$
declare m int; p int;
begin
  update public.keepalive set at = now(), n = n + 1 where id = 1;
  select count(*) into m from public.months; select count(*) into p from public.profiles;
  return 'ok'; -- reads the tables above but never returns what's in them (anyone with the public key can call this)
end $$;
grant execute on function public.ping() to anon, authenticated;
