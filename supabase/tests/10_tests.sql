-- Database tests: RLS, grants and RPC behaviour.
-- Run on a scratch database after 00_supabase_stubs.sql, the migrations and seed.sql
-- (see supabase/tests/run.sh). Any failed assertion stops the script.
\set ON_ERROR_STOP 1
\set QUIET 1

-- ---------- fixtures (as superuser) ----------
-- accounts can only be created for emails the teacher authorized (0005)
insert into public.student_invites (email) values ('ana@example.com'), ('bia@example.com'), ('owner@example.com');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-00000000000a', 'ana@example.com',  '{"full_name":"Ana","timezone":"America/Sao_Paulo"}'),
  ('00000000-0000-0000-0000-00000000000b', 'bia@example.com',  '{"full_name":"Bia","timezone":"Not/AZone"}'),
  ('00000000-0000-0000-0000-0000000000ad', 'owner@example.com','{"full_name":"Owner"}');
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-0000000000ad';

create function pg_temp.act_as(p uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', p)::text, false);
$$;

do $$ begin
  assert (select timezone from public.profiles where email = 'ana@example.com') = 'America/Sao_Paulo', 'tz kept';
  assert (select timezone from public.profiles where email = 'bia@example.com') = 'UTC', 'invalid tz falls back to UTC';
  assert (select full_name from public.profiles where email = 'ana@example.com') = 'Ana', 'name from metadata';
end $$;

-- a draft book that students must not see
insert into public.books (id, title, status) values ('11111111-1111-1111-1111-111111111111', 'Secret Draft', 'draft');
insert into public.chapters (id, book_id, title) values ('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111', 'One');
insert into public.pages (chapter_id, content) values ('22222222-2222-2222-2222-222222222222', 'Draft page text.');

\echo '-- anon has no access'
set role anon;
select pg_temp.act_as(null) \gset
do $$ begin
  begin perform 1 from public.books; raise exception 'SHOULD_FAIL anon read';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

\echo '-- student: profile permissions'
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a') \gset
set role authenticated;
do $$ begin
  begin update public.profiles set role = 'admin' where id = auth.uid(); raise exception 'SHOULD_FAIL role';
  exception when insufficient_privilege then null; end;
  update public.profiles set full_name = '  Ana Paula ', timezone = 'Europe/Lisbon' where id = auth.uid();
  assert (select full_name from public.profiles where id = auth.uid()) = 'Ana Paula', 'name trimmed';
  update public.profiles set timezone = 'America/Sao_Paulo' where id = auth.uid();
  assert (select count(*) from public.profiles) = 1, 'student sees only own profile';
  update public.profiles set full_name = 'Hacked' where email = 'bia@example.com';
  reset role;
  assert (select full_name from public.profiles where email = 'bia@example.com') = 'Bia', 'cannot edit others';
end $$;
set role authenticated;

\echo '-- student: content visibility'
do $$ begin
  assert (select count(*) from public.books) = 1, 'only published books visible';
  assert (select count(*) from public.pages where book_id = '11111111-1111-1111-1111-111111111111') = 0, 'draft pages hidden';
  assert (select count(*) from public.quiz_questions) = 7, 'published quiz questions visible';
  assert (select count(*) from public.quiz_options) > 0, 'options visible';
  assert (select count(*) from public.quiz_answer_keys) = 0, 'answer keys hidden';
  begin insert into public.books (title) values ('x'); raise exception 'SHOULD_FAIL insert book';
  exception when insufficient_privilege then null; end;
  update public.pages set content = 'vandalised';
  begin insert into public.page_reads (student_id, pass_no, words, active_ms, measured_words, measured_ms, is_valid, local_date)
        values (auth.uid(), 1, 1, 1, 1, 1, true, current_date); raise exception 'SHOULD_FAIL direct page_reads';
  exception when insufficient_privilege then null; end;
  begin perform public._streak(auth.uid()); raise exception 'SHOULD_FAIL internal fn';
  exception when insufficient_privilege then null; end;
  begin perform public.admin_list_students(); raise exception 'SHOULD_FAIL admin fn';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.pages where content = 'vandalised'), 'student cannot edit pages';
end $$;

\echo '-- reading: record_page_read'
create temp table t_pages as
  select p.id, p.word_count, row_number() over (order by c.position, p.position) as n
    from public.pages p join public.chapters c on c.id = p.chapter_id
    join public.books b on b.id = p.book_id where b.title = 'Snow White';
grant select on t_pages to authenticated;
set role authenticated;
do $$
declare r jsonb; p record; s uuid := '33333333-3333-3333-3333-333333333333';
begin
  select * into p from t_pages where n = 1;
  -- normal read at 120 WPM, all words measured
  r := public.record_page_read(s, p.id, (p.word_count * 500)::int, p.word_count, (p.word_count * 500)::int);
  assert (r->>'recorded')::boolean and (r->>'is_valid')::boolean and (r->>'wpm')::int = 120, 'valid read: ' || r::text;
  -- refresh / back-and-forth: duplicate is ignored
  r := public.record_page_read(s, p.id, 999999, p.word_count, 1000);
  assert r->>'reason' = 'duplicate', 'duplicate ignored: ' || r::text;
  assert (select count(*) from public.page_reads) = 1, 'one row';
  -- too fast (accidental double tap): recorded for progress, not valid for WPM
  select * into p from t_pages where n = 2;
  r := public.record_page_read(s, p.id, 400, p.word_count, 400);
  assert (r->>'recorded')::boolean and not (r->>'is_valid')::boolean, 'too fast invalid: ' || r::text;
  -- client lies about words: clamped to the page word count
  select * into p from t_pages where n = 3;
  r := public.record_page_read(s, p.id, 60000, 100000, 60000);
  assert (select measured_words from public.page_reads where page_id = p.id) = p.word_count, 'words clamped';
  -- not enough of the page measured (idle sentences excluded) -> not valid
  select * into p from t_pages where n = 4;
  r := public.record_page_read(s, p.id, 600000, (p.word_count * 0.4)::int, 20000);
  assert not (r->>'is_valid')::boolean, 'partially measured page invalid';
  assert (select active_ms from public.page_reads where page_id = p.id) = 600000, 'active time kept';
  -- absurd times are capped
  select * into p from t_pages where n = 5;
  r := public.record_page_read(s, p.id, 2000000000, p.word_count, 2000000000);
  assert (select active_ms from public.page_reads where page_id = p.id) = least(p.word_count * 4000 + 600000, 3600000), 'active capped';
  assert (select pages from public.reading_sessions where id = s) = 5, 'session aggregates';
  assert (select measured_words from public.reading_sessions where id = s) = (select sum(measured_words) from public.page_reads where is_valid), 'session only sums valid measurements';
  -- draft page cannot be recorded
  begin
    perform public.record_page_read(s, (select id from public.pages where content = 'Draft page text.'), 1000, 3, 1000);
    raise exception 'SHOULD_FAIL draft';
  exception when others then
    if sqlerrm like 'SHOULD_FAIL%' then raise; end if;
  end;
  -- not finished yet
  r := public.complete_book((select book_id from public.pages where id = p.id));
  assert not (r->>'completed')::boolean and (r->>'pages_missing')::int = 2, 'not complete: ' || r::text;
end $$;

\echo '-- another student cannot reuse the session or see the data'
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b') \gset
set role authenticated;
do $$ begin
  assert (select count(*) from public.page_reads) = 0, 'B sees no page_reads of A';
  assert (select count(*) from public.reading_sessions) = 0, 'B sees no sessions of A';
  begin
    perform public.record_page_read('33333333-3333-3333-3333-333333333333', (select id from t_pages where n = 6), 60000, 10, 60000);
    raise exception 'SHOULD_FAIL session hijack';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  begin
    perform public.get_student_stats('00000000-0000-0000-0000-00000000000a');
    raise exception 'SHOULD_FAIL stats of others';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
end $$;

\echo '-- completing the book and reading again'
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a') \gset
set role authenticated;
do $$
declare r jsonb; p record; v_book uuid; s uuid := '33333333-3333-3333-3333-333333333333';
begin
  select book_id into v_book from public.pages where id = (select id from t_pages where n = 1);
  for p in select * from t_pages where n in (6, 7) loop
    perform public.record_page_read(s, p.id, (p.word_count * 400)::int, p.word_count, (p.word_count * 400)::int);
  end loop;
  r := public.complete_book(v_book);
  assert (r->>'completed')::boolean, 'completed: ' || r::text;
  assert (select status from public.book_progress where book_id = v_book) = 'completed', 'status completed';
  r := public.record_page_read(gen_random_uuid(), (select id from t_pages where n = 1), 60000, 50, 60000);
  assert r->>'reason' = 'book_completed', 'rereading completed book not recorded';
  assert public.start_new_pass(v_book) = 2, 'pass 2';
  r := public.record_page_read(gen_random_uuid(), (select id from t_pages where n = 1), 60000, 50, 60000);
  assert (r->>'recorded')::boolean, 'pass 2 records again';
  assert (select times_completed from public.book_progress where book_id = v_book) = 1, 'times completed';
end $$;

\echo '-- quizzes'
do $$
declare a uuid; a2 uuid; q record; r jsonb; wrong uuid; v_book uuid;
begin
  select id into v_book from public.books where title = 'Snow White';
  a := public.start_quiz_attempt(v_book, 'reading');
  assert a = public.start_quiz_attempt(v_book, 'reading'), 'same reading attempt per pass';
  for q in select qq.id from public.quiz_questions qq order by position loop
    select id into wrong from public.quiz_options where question_id = q.id order by position limit 1;
    r := public.submit_quiz_answer(a, q.id, wrong);
    assert r ? 'correct_option_id', 'key revealed after answering';
    -- answering again returns the first answer
    r := public.submit_quiz_answer(a, q.id, (select id from public.quiz_options where question_id = q.id order by position desc limit 1));
    assert (r->>'already_answered')::boolean and (r->>'selected_option_id')::uuid = wrong, 'first answer is final';
  end loop;
  assert (select completed_at is not null from public.quiz_attempts where id = a), 'attempt completed';
  assert (select answered_count from public.quiz_attempts where id = a) = 7, 'answered 7';
  assert (select correct_count from public.quiz_attempts where id = a) = 1, 'first option correct only once (poisoned apple)';
  assert (select count(*) from public.quiz_answers where attempt_id = a) = 7, 'answers stored';
  a2 := public.start_quiz_attempt(v_book, 'retake');
  assert a2 <> a, 'retake is a new attempt';
  -- option from another question is rejected
  begin
    perform public.submit_quiz_answer(a2, (select id from public.quiz_questions order by position limit 1),
                                       (select id from public.quiz_options where question_id = (select id from public.quiz_questions order by position desc limit 1) limit 1));
    raise exception 'SHOULD_FAIL foreign option';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  r := public.finish_quiz_attempt(a2);
  assert (r->>'answered')::int = 0, 'finished empty retake';
end $$;
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-00000000000b') \gset
set role authenticated;
do $$ begin
  begin
    perform public.submit_quiz_answer((select id from public.quiz_attempts limit 1), gen_random_uuid(), gen_random_uuid());
    raise exception 'SHOULD_FAIL';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  assert (select count(*) from public.quiz_attempts) = 0, 'B cannot see A attempts';
  begin
    perform public.start_quiz_attempt((select id from public.books where title = 'Snow White'), 'retake');
    raise exception 'SHOULD_FAIL retake before finishing';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
end $$;

\echo '-- streak (fixture rows inserted as superuser)'
reset role;
do $$
declare today date := (now() at time zone 'America/Sao_Paulo')::date; st record;
begin
  delete from public.page_reads where student_id = '00000000-0000-0000-0000-00000000000a';
  insert into public.page_reads (student_id, pass_no, words, active_ms, measured_words, measured_ms, is_valid, local_date)
  values
    -- a 4-day run that ended a week ago
    ('00000000-0000-0000-0000-00000000000a', 1, 100, 130000, 100, 60000, true, today - 10),
    ('00000000-0000-0000-0000-00000000000a', 1, 100, 130000, 100, 60000, true, today - 9),
    ('00000000-0000-0000-0000-00000000000a', 1, 100, 130000, 100, 60000, true, today - 8),
    ('00000000-0000-0000-0000-00000000000a', 1, 100, 130000, 100, 60000, true, today - 7),
    -- below the threshold (2 min): does not count, breaks nothing extra
    ('00000000-0000-0000-0000-00000000000a', 1, 10, 30000, 10, 30000, true, today - 3),
    -- two short reads on the same day add up to 2 min
    ('00000000-0000-0000-0000-00000000000a', 1, 50, 60000, 50, 30000, true, today - 2),
    ('00000000-0000-0000-0000-00000000000a', 1, 50, 60000, 50, 30000, true, today - 2),
    ('00000000-0000-0000-0000-00000000000a', 1, 100, 200000, 100, 60000, true, today - 1);
  select * into st from public._streak('00000000-0000-0000-0000-00000000000a');
  assert st.current_streak = 2 and st.longest_streak = 4 and not st.read_today, 'streak: ' || st::text;
  insert into public.page_reads (student_id, pass_no, words, active_ms, measured_words, measured_ms, is_valid, local_date)
  values ('00000000-0000-0000-0000-00000000000a', 1, 100, 200000, 100, 60000, true, today);
  select * into st from public._streak('00000000-0000-0000-0000-00000000000a');
  assert st.current_streak = 3 and st.read_today, 'streak today: ' || st::text;
  delete from public.page_reads where local_date = today - 1 and student_id = '00000000-0000-0000-0000-00000000000a';
  select * into st from public._streak('00000000-0000-0000-0000-00000000000a');
  assert st.current_streak = 1, 'gap resets streak: ' || st::text;
end $$;

\echo '-- stats'
select pg_temp.act_as('00000000-0000-0000-0000-00000000000a') \gset
set role authenticated;
do $$ declare s jsonb; begin
  s := public.get_student_stats();
  assert (s->'totals'->>'pages')::int = 8, 'pages total: ' || (s->'totals')::text;
  assert (s->'totals'->>'avg_wpm')::int > 0, 'avg wpm';
  assert jsonb_array_length(s->'activity') = 30, '30 days of activity';
  assert (s->'streak'->>'current')::int = 1, 'streak in stats';
  assert (s->'totals'->>'books_completed')::int = 1, 'books completed';
  assert (s->'quiz'->>'attempts')::int = 2, 'quiz attempts';
  assert (select status from public.my_library_progress() limit 1) = 'in_progress', 'library progress (pass 2)';
  assert (select times_completed from public.my_library_progress() limit 1) = 1, 'library progress completed once';
  assert jsonb_array_length(s->'sessions') >= 1, 'sessions';
end $$;

\echo '-- admin'
reset role;
select pg_temp.act_as('00000000-0000-0000-0000-0000000000ad') \gset
set role authenticated;
do $$
declare s jsonb; v_book uuid; c1 uuid; c2 uuid; p1 uuid; p2 uuid; p3 uuid; v_quiz uuid; q1 uuid;
begin
  s := public.get_student_stats('00000000-0000-0000-0000-00000000000a');
  assert s->'profile'->>'full_name' = 'Ana Paula', 'admin sees student stats';
  s := public.admin_list_students();
  assert jsonb_array_length(s) = 2, 'two students listed: ' || s::text;
  s := public.admin_overview();
  assert (s->>'students')::int = 2, 'overview';
  assert (select count(*) from public.books) = 2, 'admin sees drafts';
  assert (select count(*) from public.quiz_answer_keys) = 7, 'admin sees keys';

  insert into public.books (title, description, age_min, age_max) values ('New Book', 'desc', 5, 7) returning id into v_book;
  begin update public.books set status = 'published' where id = v_book; raise exception 'SHOULD_FAIL publish empty';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  insert into public.chapters (book_id, title) values (v_book, 'A') returning id into c1;
  insert into public.chapters (book_id, title) values (v_book, 'B') returning id into c2;
  assert (select position from public.chapters where id = c2) = 2, 'chapter appended';
  insert into public.pages (chapter_id, content) values (c1, 'One two three.') returning id into p1;
  insert into public.pages (chapter_id, content) values (c1, 'Four, five — six!') returning id into p2;
  insert into public.pages (chapter_id, content) values (c1, 'Don''t stop 3 times.') returning id into p3;
  assert (select word_count from public.pages where id = p2) = 3, 'dash not a word';
  assert (select word_count from public.pages where id = p3) = 4, 'contraction + digit';
  assert (select word_count from public.books where id = v_book) = 10, 'book word count';
  perform public.reorder_pages(c1, array[p3, p1, p2]);
  assert (select array_agg(id order by position) from public.pages where chapter_id = c1) = array[p3, p1, p2], 'reordered';
  begin perform public.reorder_pages(c1, array[p3, p3, p2]); raise exception 'SHOULD_FAIL dup reorder';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  -- move a page to chapter B
  update public.pages set chapter_id = c2 where id = p2;
  assert (select book_id from public.pages where id = p2) = v_book, 'book kept';
  perform public.reorder_chapters(v_book, array[c2, c1]);
  update public.books set status = 'published' where id = v_book;
  assert (select published_at is not null from public.books where id = v_book), 'published';
  -- quiz
  insert into public.quizzes (book_id) values (v_book) returning id into v_quiz;
  q1 := public.save_question(v_quiz, null, 'How many?', p1, array['One', ' ', 'Two', 'Three'], 1);
  assert (select count(*) from public.quiz_options where question_id = q1) = 3, 'blank option dropped';
  assert (select o.text from public.quiz_answer_keys k join public.quiz_options o on o.id = k.option_id where k.question_id = q1) = 'Two', 'key';
  perform public.save_question(v_quiz, q1, 'How many words?', null, array['A', 'B'], 0);
  assert (select page_id from public.quiz_questions where id = q1) is null, 'moved to end of book';
  begin perform public.save_question(v_quiz, null, 'Bad', null, array['A', 'a'], 0); raise exception 'SHOULD_FAIL dup options';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  begin perform public.save_question(v_quiz, null, 'Bad', (select id from public.pages where content = 'Draft page text.'), array['A', 'B'], 0); raise exception 'SHOULD_FAIL page of other book';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  insert into public.quiz_questions (quiz_id, prompt) values (v_quiz, 'No options yet');
  begin update public.quizzes set status = 'published' where id = v_quiz; raise exception 'SHOULD_FAIL incomplete quiz';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  delete from public.quiz_questions where prompt = 'No options yet';
  update public.quizzes set status = 'published' where id = v_quiz;
  -- deleting a book keeps students' reading history totals
  delete from public.books where title = 'Snow White';
end $$;
reset role;
do $$ begin
  assert (select count(*) from public.page_reads where student_id = '00000000-0000-0000-0000-00000000000a') = 8, 'history kept after book delete';
  assert (select count(*) from public.quiz_answers) = 7, 'answers kept after book delete';
end $$;

\echo 'ALL DATABASE TESTS PASSED'
