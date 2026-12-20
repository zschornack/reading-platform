-- Streak rule (migration 0011): read a chapter and get most of its quiz right.
-- Runs after 80_streak.sql.
\set ON_ERROR_STOP 1
\set QUIET 1

\echo '-- streak days come from chapters + quiz answers'
insert into public.student_invites (email) values ('quiz@example.com');
insert into auth.users (email) values ('quiz@example.com');
do $$
declare
  v_student uuid := (select id from public.profiles where email = 'quiz@example.com');
  v_book    uuid;
  v_quiz    uuid;
  v_today   date;
  v_attempt uuid;
  v_ch1 uuid; v_ch2 uuid;
  v_plain_book uuid; v_plain_ch uuid; v_plain_page uuid;
  q record;
  r record;
  n int := 0;
begin
  v_today := public._student_today(v_student);
  -- a book with 2 chapters; 2 questions after each, 1 at the end of the book
  insert into public.books (title) values ('Quiz Book') returning id into v_book;
  insert into public.chapters (book_id, position, title) values (v_book, 1, 'One') returning id into v_plain_ch;
  insert into public.pages (chapter_id, position, content) values (v_plain_ch, 1, 'First chapter text.') returning id into v_ch1;
  insert into public.chapters (book_id, position, title) values (v_book, 2, 'Two') returning id into v_plain_ch;
  insert into public.pages (chapter_id, position, content) values (v_plain_ch, 1, 'Second chapter text.') returning id into v_ch2;
  update public.books set status = 'published' where id = v_book;
  insert into public.quizzes (book_id) values (v_book) returning id into v_quiz;
  insert into public.quiz_questions (quiz_id, page_id, prompt) values
    (v_quiz, v_ch1, 'a?'), (v_quiz, v_ch1, 'b?'), (v_quiz, v_ch2, 'c?'), (v_quiz, v_ch2, 'd?'), (v_quiz, null, 'e?');
  insert into public.quiz_options (question_id, position, text)
    select qq.id, g, 'option ' || g from public.quiz_questions qq, generate_series(1, 2) g where qq.quiz_id = v_quiz;
  insert into public.quiz_answer_keys (question_id, option_id)
    select o.question_id, o.id from public.quiz_options o join public.quiz_questions qq on qq.id = o.question_id
     where qq.quiz_id = v_quiz and o.position = 1;
  update public.quizzes set status = 'published' where id = v_quiz;
  assert (select count(*) from public._question_chapters(v_book) where page_id = v_ch2) = 3, 'end-of-book question belongs to the last chapter';
  assert (select count(*) from public._question_chapters(v_book) where page_id = v_ch1) = 2, 'chapter 1 has 2 questions';
  assert (select count(*) from public._question_chapters(v_book)) =
         (select count(*) from public.quiz_questions where book_id = v_book), 'end-of-book questions mapped to a chapter';

  -- chapter 1 read today, questions not answered yet -> no
  insert into public.page_reads (student_id, book_id, page_id, pass_no, words, active_ms, measured_words, measured_ms, is_valid, local_date)
  values (v_student, v_book, v_ch1, 1, 80, 3000, 0, 0, false, v_today);
  select * into r from public._streak(v_student);
  assert r.current_streak = 0, 'reading alone is not enough when the chapter has questions';

  -- chapter 1: 1 of 2 right -> not more than half -> no
  insert into public.quiz_attempts (student_id, book_id, quiz_id, book_title, kind, pass_no, total_questions)
  values (v_student, v_book, v_quiz, 'Quiz Book', 'reading', 1, 7) returning id into v_attempt;
  for q in select qq.id from public.quiz_questions qq where qq.page_id = v_ch1 order by qq.position loop
    n := n + 1;
    insert into public.quiz_answers (attempt_id, student_id, question_id, is_correct, question_prompt, selected_text, correct_text)
    values (v_attempt, v_student, q.id, n = 1, 'q', 'a', 'b');
  end loop;
  select * into r from public._streak(v_student);
  assert r.current_streak = 0, 'half right is not enough';

  -- chapter 2: more than half right -> today counts
  insert into public.page_reads (student_id, book_id, page_id, pass_no, words, active_ms, measured_words, measured_ms, is_valid, local_date)
  values (v_student, v_book, v_ch2, 1, 80, 3000, 0, 0, false, v_today);
  -- (2 of its 3 questions right, counting the end-of-book one)
  for q in select qq.id from public.quiz_questions qq where qq.book_id = v_book and (qq.page_id = v_ch2 or qq.page_id is null) order by qq.prompt loop
    insert into public.quiz_answers (attempt_id, student_id, question_id, is_correct, question_prompt, selected_text, correct_text)
    values (v_attempt, v_student, q.id, q.id <> (select id from public.quiz_questions where book_id = v_book and prompt = 'e?'), 'q', 'a', 'a');
  end loop;
  select * into r from public._streak(v_student);
  assert r.current_streak = 1 and r.read_today, 'chapter read + quiz right counts';

  -- yesterday: a chapter with no questions, just finished -> counts too (streak 2)
  insert into public.books (title) values ('No quiz book') returning id into v_plain_book;
  insert into public.chapters (book_id, position, title) values (v_plain_book, 1, 'One') returning id into v_plain_ch;
  insert into public.pages (chapter_id, position, content) values (v_plain_ch, 1, 'A short text.') returning id into v_plain_page;
  update public.books set status = 'published' where id = v_plain_book;
  insert into public.page_reads (student_id, book_id, page_id, pass_no, words, active_ms, measured_words, measured_ms, is_valid, local_date)
  values (v_student, v_plain_book, v_plain_page, 1, 3, 500, 0, 0, false, v_today - 1);
  select * into r from public._streak(v_student);
  assert r.current_streak = 2, 'chapter without questions counts when finished: ' || r.current_streak;

  -- a retake doesn't count: two days ago, only a retake with everything right
  insert into public.quiz_attempts (student_id, book_id, quiz_id, book_title, kind, pass_no, total_questions, started_at)
  values (v_student, v_book, v_quiz, 'Quiz Book', 'retake', 1, 7, now() - interval '2 days')
  returning id into v_attempt;
  for q in select qq.id from public.quiz_questions qq where qq.page_id = v_ch1 loop
    insert into public.quiz_answers (attempt_id, student_id, question_id, is_correct, question_prompt, selected_text, correct_text, answered_at)
    values (v_attempt, v_student, q.id, true, 'q', 'a', 'a', now() - interval '2 days');
  end loop;
  select * into r from public._streak(v_student);
  assert r.current_streak = 2 and r.longest_streak = 2, 'retakes do not count';
end $$;

select set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = 'quiz@example.com'))::text, false) \gset
set role authenticated;
do $$ declare s jsonb := public.get_student_stats(); begin
  assert (s->'streak'->>'current')::int = 2, s->>'streak';
  assert (select count(*) from jsonb_array_elements(s->'activity') d where (d->>'qualified')::boolean) = 2, 'two qualified days';
  begin perform public._qualified_days(auth.uid()); raise exception 'SHOULD_FAIL internal';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

\echo 'QUIZ STREAK TESTS PASSED'
