-- ============================================================================
-- Reading Platform — invite teachers as well as students
-- ----------------------------------------------------------------------------
-- Run after 0001–0007. Safe to run again.
--   * student_invites.role 'student' (default) | 'admin'
--   * the account created from the invite gets that role
--   * only admins can authorize emails (unchanged), so only admins can invite admins
-- ============================================================================

alter table public.student_invites add column if not exists role text not null default 'student';
alter table public.student_invites drop constraint if exists student_invites_role_check;
alter table public.student_invites add constraint student_invites_role_check check (role in ('student', 'admin'));

-- Existing teacher accounts: show them as teachers in the list.
update public.student_invites i set role = 'admin'
  from public.profiles p
 where p.id = i.user_id and p.role = 'admin' and i.role <> 'admin';

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_invite public.student_invites;
begin
  select * into v_invite from public.student_invites where email = lower(btrim(new.email));
  insert into public.profiles (id, full_name, email, timezone, default_language, role)
  values (
    new.id,
    left(coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), nullif(v_invite.full_name, ''),
                  split_part(new.email, '@', 1), ''), 120),
    new.email,
    coalesce(new.raw_user_meta_data ->> 'timezone', 'UTC'),
    coalesce(v_invite.language, 'en'),
    coalesce(v_invite.role, 'student')
  )
  on conflict (id) do nothing;
  update public.student_invites
     set used_at = coalesce(used_at, now()), user_id = new.id
   where email = lower(btrim(new.email));
  return new;
end $$;

drop function if exists public.admin_authorize_emails(text[], text);
drop function if exists public.admin_authorize_emails(text[], text, text);
create or replace function public.admin_authorize_emails(
  p_emails    text[],
  p_full_name text default '',
  p_language  text default 'en',
  p_role      text default 'student'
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
  if p_role not in ('student', 'admin') then
    raise exception 'Unknown role' using errcode = '22023';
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
    insert into public.student_invites (email, full_name, invited_by, used_at, user_id, language, role)
    select v_email,
           case when coalesce(array_length(p_emails, 1), 0) = 1 then left(btrim(coalesce(p_full_name, '')), 120) else '' end,
           auth.uid(), p.created_at, p.id, p_language, p_role
      from (select 1) x
      left join public.profiles p on lower(p.email) = v_email
    on conflict (email) do nothing;
    if found then v_added := v_added || v_email; else v_already := v_already || v_email; end if;
  end loop;
  return jsonb_build_object('added', to_jsonb(v_added), 'already', to_jsonb(v_already), 'invalid', to_jsonb(v_invalid));
end $$;

revoke execute on function public.admin_authorize_emails(text[], text, text, text) from public, anon;
grant execute on function public.admin_authorize_emails(text[], text, text, text) to authenticated;
