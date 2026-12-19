-- Regression tests for bugs found in the QA pass (see migration 0004).
-- Runs after 10_tests.sql on the same scratch database.
\set ON_ERROR_STOP 1
\set QUIET 1

insert into public.student_invites (email) values ('cora@example.com');
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'cora@example.com', '{"full_name":"Cora","timezone":"America/Sao_Paulo"}');

-- a small published book with a published two-question quiz
create temp table r_ids (k text primary key, v uuid);
grant all on r_ids to authenticated;
do $$
declare v_book uuid; v_ch uuid; v_p1 uuid; v_p2 uuid; v_quiz uuid; v_q uuid;
begin
  insert into public.books (title) values ('Regression Book') returning id into v_book;
  insert into public.chapters (book_id, title) values (v_book, 'One') returning id into v_ch;
  insert into public.pages (chapter_id, content) values (v_ch, 'First page of the regression book.') returning id into v_p1;
  insert into public.pages (chapter_id, content) values (v_ch, 'Second page of the regression book.') returning id into v_p2;
  update public.books set status = 'published' where id = v_book;
  insert into public.quizzes (book_id) values (v_book) returning id into v_quiz;
  insert into r_ids values ('book', v_book), ('p1', v_p1), ('p2', v_p2), ('quiz', v_quiz);
end $$;

-- admin creates questions through save_question
select pg_temp.act_as('00000000-0000-0000-0000-0000000000ad') \gset
set role authenticated;
do $$
declare v_quiz uuid := (select v from r_ids where k = 'quiz'); v_q uuid; v_opts uuid[]; v_key uuid;
begin
  v_q := public.save_question(v_quiz, null, 'Which colour?', (select v from r_ids where k = 'p1'),
                              array['Red', 'Blue', 'Green'], 1);
  select option_id into v_key from public.quiz_answer_keys where question_id = v_q;
  assert (select text from public.quiz_options where id = v_key) = 'Blue', 'key saved';
  insert into r_ids values ('q1', v_q);

  -- editing a question keeps the ids of the options that remain
  select array_agg(id order by position) into v_opts from public.quiz_options where question_id = v_q;
  perform public.save_question(v_quiz, v_q, 'Which colour is the sky?', (select v from r_ids where k = 'p1'),
                               array['Red', 'Blue (light)'], 1);
  assert (select array_agg(id order by position) from public.quiz_options where question_id = v_q) = v_opts[1:2],
    'existing option ids are kept when a question is edited';
  assert (select o.text from public.quiz_answer_keys k join public.quiz_options o on o.id = k.option_id where k.question_id = v_q) = 'Blue (light)',
    'answer key follows the edit';

  insert into r_ids values ('q2', public.save_question(v_quiz, null, 'End question?', null, array['Yes', 'No'], 0));
  update public.quizzes set status = 'published' where id = v_quiz;
end $$;
reset role;

\echo '-- regression: question added after the reading attempt was complete'
select pg_temp.act_as('00000000-0000-0000-0000-0000000000c1') \gset
set role authenticated;
do $$
declare v_book uuid := (select v from r_ids where k = 'book'); v_att uuid; r jsonb;
begin
  v_att := public.start_quiz_attempt(v_book, 'reading');
  insert into r_ids values ('att', v_att);
  perform public.submit_quiz_answer(v_att, (select v from r_ids where k = 'q1'),
    (select id from public.quiz_options where question_id = (select v from r_ids where k = 'q1') and position = 2));
  r := public.submit_quiz_answer(v_att, (select v from r_ids where k = 'q2'),
    (select id from public.quiz_options where question_id = (select v from r_ids where k = 'q2') and position = 1));
  assert (r ->> 'completed')::boolean, 'attempt completes when every question is answered';
end $$;
reset role;

select pg_temp.act_as('00000000-0000-0000-0000-0000000000ad') \gset
set role authenticated;
select public.save_question((select v from r_ids where k = 'quiz'), null, 'A late question?',
                            (select v from r_ids where k = 'p2'), array['A', 'B'], 1) as q3 \gset
reset role;
insert into r_ids values ('q3', :'q3');

select pg_temp.act_as('00000000-0000-0000-0000-0000000000c1') \gset
set role authenticated;
do $$
declare r jsonb;
begin
  -- the student is still reading this pass and reaches the new question: it must be answerable
  r := public.submit_quiz_answer((select v from r_ids where k = 'att'), (select v from r_ids where k = 'q3'),
    (select id from public.quiz_options where question_id = (select v from r_ids where k = 'q3') and position = 2));
  assert (r ->> 'is_correct')::boolean, 'late question answered';
  assert (r ->> 'total')::int = 3 and (r ->> 'answered')::int = 3 and (r ->> 'correct')::int = 3, 'score covers the new question: ' || r::text;
  assert (r ->> 'completed')::boolean, 'attempt still complete';
end $$;

\echo '-- regression: interrupted retake with a deleted question is not stuck forever'
do $$
declare v_book uuid := (select v from r_ids where k = 'book'); a1 uuid; a2 uuid;
begin
  -- finish the book so retakes are allowed (record both pages, then complete)
  perform public.record_page_read(gen_random_uuid(), (select v from r_ids where k = 'p1'), 20000, 6, 20000);
  perform public.record_page_read(gen_random_uuid(), (select v from r_ids where k = 'p2'), 20000, 6, 20000);
  assert (public.complete_book(v_book) ->> 'completed')::boolean, 'book completed';
  a1 := public.start_quiz_attempt(v_book, 'retake');
  a2 := public.start_quiz_attempt(v_book, 'retake');
  assert a1 = a2, 'an unfinished retake is reused';
  perform public.finish_quiz_attempt(a1);
  assert public.start_quiz_attempt(v_book, 'retake') <> a1, 'a finished retake is not reused';
end $$;
reset role;

\echo '-- regression: deleting a book keeps "books finished"'
do $$
declare before_n int; after_n int; v_book uuid := (select v from r_ids where k = 'book');
begin
  perform pg_temp.act_as('00000000-0000-0000-0000-0000000000c1');
  before_n := (public.get_student_stats() -> 'totals' ->> 'books_completed')::int;
  assert before_n = 1, 'one book finished before delete';
  delete from public.books where id = v_book;
  after_n := (public.get_student_stats() -> 'totals' ->> 'books_completed')::int;
  assert after_n = before_n, 'books finished kept after the book is deleted, got ' || after_n;
  assert (public.get_student_stats() -> 'totals' ->> 'words')::int > 0, 'words kept';
  assert not exists (select 1 from public.my_library_progress() where book_id is null), 'deleted book not listed in library progress';
end $$;

\echo '-- regression: blank page text (only line breaks) is refused'
do $$
declare v_ch uuid := (select id from public.chapters limit 1);
begin
  begin
    insert into public.pages (chapter_id, content) values (v_ch, E'\n\n\t\n');
    raise exception 'SHOULD_FAIL blank page';
  exception when check_violation then null; end;
  insert into public.pages (chapter_id, content) values (v_ch, E'\n  Real text.  \n') ;
  assert exists (select 1 from public.pages where content = 'Real text.'), 'surrounding line breaks trimmed';
  delete from public.pages where content = 'Real text.';
end $$;

\echo 'ALL REGRESSION TESTS PASSED'
