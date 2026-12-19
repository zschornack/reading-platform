-- ============================================================================
-- Reading Platform — invite-only accounts
-- ----------------------------------------------------------------------------
-- Run after 0001–0004. Safe to run again.
--
-- Nobody can create an account unless the teacher (admin) has authorized
-- their email first in the admin dashboard (Students → Authorized emails).
--   * public.student_invites holds the authorized emails (admins only).
--   * A BEFORE INSERT trigger on auth.users refuses any other email. This is
--     enforced by the database, so it also covers direct API calls.
--   * Accounts that already exist are authorized automatically below.
--   * "Allow new users to sign up" must stay ON in Supabase Auth settings:
--     students still create their own password, but only with an authorized email.
-- ============================================================================

create table if not exists public.student_invites (
  email      text primary key
             check (email = lower(btrim(email)) and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  full_name  text not null default '' check (char_length(full_name) <= 120),
  invited_by uuid references public.profiles (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  used_at    timestamptz,                                          -- when the account was created
  user_id    uuid references public.profiles (id) on delete set null
);

create or replace function public.student_invites_normalize() returns trigger
language plpgsql as $$
begin
  new.email := lower(btrim(new.email));
  new.full_name := btrim(coalesce(new.full_name, ''));
  return new;
end $$;

drop trigger if exists student_invites_normalize on public.student_invites;
create trigger student_invites_normalize before insert or update on public.student_invites
  for each row execute function public.student_invites_normalize();

alter table public.student_invites enable row level security;
drop policy if exists student_invites_admin on public.student_invites;
create policy student_invites_admin on public.student_invites for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
revoke all on public.student_invites from anon;
grant select, insert, update, delete on public.student_invites to authenticated;

-- Everyone who already has an account keeps access.
insert into public.student_invites (email, full_name, used_at, user_id)
select lower(btrim(email)), left(full_name, 120), created_at, id
  from public.profiles
 where email is not null and btrim(email) <> ''
on conflict (email) do nothing;

-- ---------------------------------------------------------------------------
-- The gate: only authorized emails can become accounts (or become the email
-- of an existing account).
-- ---------------------------------------------------------------------------
create or replace function public.enforce_invite_only() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.email is not distinct from old.email then
    return new;
  end if;
  if new.email is null
     or not exists (select 1 from public.student_invites where email = lower(btrim(new.email))) then
    raise exception 'EMAIL_NOT_AUTHORIZED: % has not been authorized by the teacher', new.email
      using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_invite_check on auth.users;
create trigger on_auth_user_invite_check
  before insert or update of email on auth.users
  for each row execute function public.enforce_invite_only();

-- New accounts: name from the sign-up form (or the one the teacher typed),
-- and the invitation is marked as used.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_invite_name text;
begin
  select full_name into v_invite_name from public.student_invites where email = lower(btrim(new.email));
  insert into public.profiles (id, full_name, email, timezone)
  values (
    new.id,
    left(coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), nullif(v_invite_name, ''),
                  split_part(new.email, '@', 1), ''), 120),
    new.email,
    coalesce(new.raw_user_meta_data ->> 'timezone', 'UTC')
  )
  on conflict (id) do nothing;
  update public.student_invites
     set used_at = coalesce(used_at, now()), user_id = new.id
   where email = lower(btrim(new.email));
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Admin: authorize several emails at once.
-- Returns what happened to each email so the dashboard can report it.
-- ---------------------------------------------------------------------------
create or replace function public.admin_authorize_emails(p_emails text[], p_full_name text default '')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email   text;
  v_added   text[] := '{}';
  v_already text[] := '{}';
  v_invalid text[] := '{}';
begin
  perform public._require_admin();
  if coalesce(array_length(p_emails, 1), 0) > 500 then
    raise exception 'Authorize at most 500 emails at a time' using errcode = '22023';
  end if;
  foreach v_email in array coalesce(p_emails, '{}') loop
    v_email := lower(btrim(v_email));
    continue when v_email = '';
    if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
      v_invalid := v_invalid || v_email;
      continue;
    end if;
    insert into public.student_invites (email, full_name, invited_by, used_at, user_id)
    select v_email,
           case when coalesce(array_length(p_emails, 1), 0) = 1 then left(btrim(coalesce(p_full_name, '')), 120) else '' end,
           auth.uid(), p.created_at, p.id
      from (select 1) x
      left join public.profiles p on lower(p.email) = v_email
    on conflict (email) do nothing;
    if found then v_added := v_added || v_email; else v_already := v_already || v_email; end if;
  end loop;
  return jsonb_build_object('added', to_jsonb(v_added), 'already', to_jsonb(v_already), 'invalid', to_jsonb(v_invalid));
end $$;

revoke execute on function public.enforce_invite_only() from public, anon, authenticated;
revoke execute on function public.student_invites_normalize() from public, anon, authenticated;
revoke execute on function public.admin_authorize_emails(text[], text) from public, anon;
grant execute on function public.admin_authorize_emails(text[], text) to authenticated;
