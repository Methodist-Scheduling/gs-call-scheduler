-- 019: People tab shows whether someone actually finished setup (has a password), not just "has signed in once".
-- A setup link signs the person in before they pick a password, so last_sign_in_at alone said "done" for people who weren't.
-- Only the admin-users edge function (service role) can call this.
create or replace function public.setup_status()
returns table (id uuid, has_password boolean)
language sql security definer set search_path = public, auth stable as $$
  select u.id, coalesce(u.encrypted_password, '') <> '' from auth.users u;
$$;
revoke all on function public.setup_status() from public, anon, authenticated;
grant execute on function public.setup_status() to service_role;
