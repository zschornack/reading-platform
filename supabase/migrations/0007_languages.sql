-- ============================================================================
-- Reading Platform — books in English and Portuguese
-- ----------------------------------------------------------------------------
-- Run after 0001–0006. Safe to run again.
--   * books.language            'en' | 'pt' (existing books: 'en')
--   * profiles.default_language 'en' | 'pt' — the language a teacher's new books
--                               start in, and the library a student opens first
--   * student_invites.language  copied to the student's profile at sign-up
-- ============================================================================

alter table public.books add column if not exists language text not null default 'en';
alter table public.books drop constraint if exists books_language_check;
alter table public.books add constraint books_language_check check (language in ('en', 'pt'));
create index if not exists books_language_idx on public.books (language, status);

alter table public.profiles add column if not exists default_language text not null default 'en';
alter table public.profiles drop constraint if exists profiles_default_language_check;
alter table public.profiles add constraint profiles_default_language_check check (default_language in ('en', 'pt'));

alter table public.student_invites add column if not exists language text not null default 'en';
alter table public.student_invites drop constraint if exists student_invites_language_check;
alter table public.student_invites add constraint student_invites_language_check check (language in ('en', 'pt'));

-- Everyone may change their own default language (name and time zone were
-- already allowed; the role still can't be changed through the API).
grant update (full_name, timezone, default_language) on public.profiles to authenticated;

-- New accounts take the language the teacher chose when authorizing the email.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_invite public.student_invites;
begin
  select * into v_invite from public.student_invites where email = lower(btrim(new.email));
  insert into public.profiles (id, full_name, email, timezone, default_language)
  values (
    new.id,
    left(coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), nullif(v_invite.full_name, ''),
                  split_part(new.email, '@', 1), ''), 120),
    new.email,
    coalesce(new.raw_user_meta_data ->> 'timezone', 'UTC'),
    coalesce(v_invite.language, 'en')
  )
  on conflict (id) do nothing;
  update public.student_invites
     set used_at = coalesce(used_at, now()), user_id = new.id
   where email = lower(btrim(new.email));
  return new;
end $$;

-- Authorize emails with a language (replaces the two-argument version).
drop function if exists public.admin_authorize_emails(text[], text);
create or replace function public.admin_authorize_emails(
  p_emails    text[],
  p_full_name text default '',
  p_language  text default 'en'
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email   text;
  v_added   text[] := '{}';
  v_already text[] := '{}';
  v_invalid text[] := '{}';
begin
  perform public._require_admin();
  if p_language not in ('en', 'pt') then
    raise exception 'Unknown language' using errcode = '22023';
  end if;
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
    insert into public.student_invites (email, full_name, invited_by, used_at, user_id, language)
    select v_email,
           case when coalesce(array_length(p_emails, 1), 0) = 1 then left(btrim(coalesce(p_full_name, '')), 120) else '' end,
           auth.uid(), p.created_at, p.id, p_language
      from (select 1) x
      left join public.profiles p on lower(p.email) = v_email
    on conflict (email) do nothing;
    if found then v_added := v_added || v_email; else v_already := v_already || v_email; end if;
  end loop;
  return jsonb_build_object('added', to_jsonb(v_added), 'already', to_jsonb(v_already), 'invalid', to_jsonb(v_invalid));
end $$;

-- Admin: change a student's (or another teacher's) default language.
create or replace function public.admin_set_language(p_user_id uuid, p_language text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  if p_language not in ('en', 'pt') then
    raise exception 'Unknown language' using errcode = '22023';
  end if;
  update public.profiles set default_language = p_language where id = p_user_id;
  if not found then
    raise exception 'User not found' using errcode = 'P0002';
  end if;
end $$;

revoke execute on function public.admin_authorize_emails(text[], text, text) from public, anon;
grant execute on function public.admin_authorize_emails(text[], text, text) to authenticated;
revoke execute on function public.admin_set_language(uuid, text) from public, anon;
grant execute on function public.admin_set_language(uuid, text) to authenticated;
