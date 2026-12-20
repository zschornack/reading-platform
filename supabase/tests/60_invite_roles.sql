-- Teacher invites (migration 0008). Runs after 50_languages.sql.
\set ON_ERROR_STOP 1
\set QUIET 1

\echo '-- admin invites a teacher; the account is created as admin'
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000ad')::text, false) \gset
set role authenticated;
do $$ declare r jsonb; begin
  r := public.admin_authorize_emails(array['prof@example.com'], 'Carla', 'pt', 'admin');
  assert r->'added' = '["prof@example.com"]'::jsonb, r::text;
  r := public.admin_authorize_emails(array['kid@example.com'], 'Kid', 'en');
  assert (select role from public.student_invites where email = 'kid@example.com') = 'student', 'default is student';
  begin perform public.admin_authorize_emails(array['x@example.com'], '', 'en', 'owner'); raise exception 'SHOULD_FAIL role';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
end $$;
reset role;
do $$ begin
  insert into auth.users (email) values ('prof@example.com'), ('kid@example.com');
  assert (select role from public.profiles where email = 'prof@example.com') = 'admin', 'teacher account';
  assert (select default_language from public.profiles where email = 'prof@example.com') = 'pt', 'teacher language';
  assert (select role from public.profiles where email = 'kid@example.com') = 'student', 'student account';
end $$;

\echo '-- a student cannot invite anyone, least of all a teacher'
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000a')::text, false) \gset
set role authenticated;
do $$ begin
  begin perform public.admin_authorize_emails(array['me2@example.com'], '', 'en', 'admin'); raise exception 'SHOULD_FAIL student';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  begin insert into public.student_invites (email, role) values ('me3@example.com', 'admin'); raise exception 'SHOULD_FAIL insert';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.student_invites where email in ('me2@example.com', 'me3@example.com')), 'nothing added';
end $$;

\echo 'INVITE ROLE TESTS PASSED'
