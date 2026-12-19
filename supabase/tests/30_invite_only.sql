-- Invite-only accounts (migration 0005). Runs after 20_regressions.sql.
\set ON_ERROR_STOP 1
\set QUIET 1

\echo '-- invite only: unknown emails cannot become accounts'
do $$ begin
  begin
    insert into auth.users (email) values ('stranger@example.com');
    raise exception 'SHOULD_FAIL uninvited signup';
  exception when others then
    if sqlerrm not like 'EMAIL_NOT_AUTHORIZED%' then raise; end if;
  end;
  -- an existing account cannot switch to an unauthorized email either
  begin
    update auth.users set email = 'stranger@example.com' where email = 'bia@example.com';
    raise exception 'SHOULD_FAIL email change';
  exception when others then
    if sqlerrm not like 'EMAIL_NOT_AUTHORIZED%' then raise; end if;
  end;
end $$;

\echo '-- admin authorizes emails; the student can then sign up'
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000ad')::text, false) \gset
set role authenticated;
do $$ declare r jsonb; begin
  r := public.admin_authorize_emails(array['  Dani@Example.com ', 'eva@example.com', 'ana@example.com', 'not-an-email', ''], '');
  assert r->'added' = '["dani@example.com", "eva@example.com"]'::jsonb, 'added: ' || r::text;
  assert r->'already' = '["ana@example.com"]'::jsonb, 'already: ' || r::text;
  assert r->'invalid' = '["not-an-email"]'::jsonb, 'invalid: ' || r::text;
  r := public.admin_authorize_emails(array['fabi@example.com'], 'Fabiana Lima');
  assert (select full_name from public.student_invites where email = 'fabi@example.com') = 'Fabiana Lima', 'name kept for single email';
  assert (select used_at is not null and user_id is not null from public.student_invites where email = 'ana@example.com'), 'existing account marked used';
  delete from public.student_invites where email = 'eva@example.com';
end $$;
reset role;
do $$ begin
  insert into auth.users (email, raw_user_meta_data) values ('DANI@example.com', '{"full_name":"Dani"}');
  assert (select used_at is not null from public.student_invites where email = 'dani@example.com'), 'invite marked used';
  assert (select full_name from public.profiles where lower(email) = 'dani@example.com') = 'Dani', 'name from form';
  insert into auth.users (email) values ('fabi@example.com');
  assert (select full_name from public.profiles where email = 'fabi@example.com') = 'Fabiana Lima', 'name from invite';
  begin
    insert into auth.users (email) values ('eva@example.com');
    raise exception 'SHOULD_FAIL revoked invite';
  exception when others then
    if sqlerrm not like 'EMAIL_NOT_AUTHORIZED%' then raise; end if;
  end;
end $$;

\echo '-- students cannot see or change the list'
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000a')::text, false) \gset
set role authenticated;
do $$ begin
  assert (select count(*) from public.student_invites) = 0, 'student sees no invites';
  insert into public.student_invites (email) values ('friend@example.com');
  raise exception 'SHOULD_FAIL student insert';
exception when insufficient_privilege then null;
end $$;
do $$ begin
  begin perform public.admin_authorize_emails(array['friend@example.com']); raise exception 'SHOULD_FAIL student rpc';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
end $$;
reset role;
set role anon;
do $$ begin
  begin perform 1 from public.student_invites; raise exception 'SHOULD_FAIL anon';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.student_invites where email = 'friend@example.com'), 'student could not add';
end $$;

\echo 'INVITE-ONLY TESTS PASSED'
