-- Long chapters (migration 0009). Runs after 60_invite_roles.sql.
\set ON_ERROR_STOP 1
\set QUIET 1

\echo '-- a long chapter read slowly keeps its full reading time'
insert into public.student_invites (email) values ('slow@example.com') on conflict do nothing;
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000d1', 'slow@example.com', '{"full_name":"Slow Reader"}');
create temp table lc_ids (k text primary key, v uuid);
grant all on lc_ids to authenticated;
do $$
declare v_book uuid; v_ch uuid; v_page uuid;
begin
  insert into public.books (title) values ('Long Chapter Book') returning id into v_book;
  insert into public.chapters (book_id, title) values (v_book, 'Long') returning id into v_ch;
  -- 3,000 words in one chapter
  insert into public.pages (chapter_id, content)
  values (v_ch, btrim(repeat('The fox ran far away. ', 600))) returning id into v_page;
  update public.books set status = 'published' where id = v_book;
  assert (select word_count from public.pages where id = v_page) = 3000, 'word count';
  insert into lc_ids values ('page', v_page);
end $$;

select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000d1')::text, false) \gset
set role authenticated;
do $$ declare r jsonb;
begin
  -- 75 minutes at 40 words per minute
  r := public.record_page_read(gen_random_uuid(), (select v from lc_ids where k = 'page'), 4500000, 3000, 4500000);
  assert (r ->> 'active_ms')::int = 4500000, 'reading time not cut to 1 hour: ' || r::text;
  assert (r ->> 'wpm')::int = 40, 'speed from the real time: ' || r::text;
end $$;
reset role;

\echo 'LONG CHAPTER TESTS PASSED'
