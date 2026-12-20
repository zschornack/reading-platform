-- Languages (migration 0007). Runs after 40_chapters.sql.
\set ON_ERROR_STOP 1
\set QUIET 1

\echo '-- defaults and constraints'
do $$ begin
  assert not exists (select 1 from public.books where language <> 'en'), 'existing books are English';
  assert not exists (select 1 from public.profiles where default_language <> 'en'), 'existing profiles are English';
  begin update public.books set language = 'fr' where title = 'Blocks 2'; raise exception 'SHOULD_FAIL fr';
  exception when check_violation then null; end;
end $$;

\echo '-- invite language becomes the student default'
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000ad')::text, false) \gset
set role authenticated;
do $$ declare r jsonb; begin
  r := public.admin_authorize_emails(array['gil@example.com'], 'Gil', 'pt');
  assert r->'added' = '["gil@example.com"]'::jsonb, r::text;
  assert (select language from public.student_invites where email = 'gil@example.com') = 'pt', 'invite language';
  begin perform public.admin_authorize_emails(array['x@example.com'], '', 'de'); raise exception 'SHOULD_FAIL de';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  -- teacher sets own default and a student's
  update public.profiles set default_language = 'pt' where id = auth.uid();
  assert (select default_language from public.profiles where id = auth.uid()) = 'pt', 'own default';
  perform public.admin_set_language('00000000-0000-0000-0000-00000000000b', 'pt');
  insert into public.books (title, language) values ('Livro', 'pt');
end $$;
reset role;
do $$ begin
  insert into auth.users (email) values ('gil@example.com');
  assert (select default_language from public.profiles where email = 'gil@example.com') = 'pt', 'profile from invite';
  assert (select default_language from public.profiles where email = 'bia@example.com') = 'pt', 'admin set student language';
end $$;

\echo '-- students change only their own language and cannot use the admin function'
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000a')::text, false) \gset
set role authenticated;
do $$ begin
  update public.profiles set default_language = 'pt' where id = auth.uid();
  begin perform public.admin_set_language('00000000-0000-0000-0000-00000000000b', 'en'); raise exception 'SHOULD_FAIL student';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  begin update public.profiles set role = 'admin' where id = auth.uid(); raise exception 'SHOULD_FAIL role';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  assert (select default_language from public.profiles where id = '00000000-0000-0000-0000-00000000000a') = 'pt', 'own language saved';
  assert (select default_language from public.profiles where id = '00000000-0000-0000-0000-00000000000b') = 'pt', 'other untouched';
end $$;

\echo 'LANGUAGE TESTS PASSED'
