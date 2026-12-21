-- Quizzes anywhere in the book, pages inside chapters (migration 0012).
-- Runs after 90_streak_quiz.sql and 0012.
\set ON_ERROR_STOP 1
\set QUIET 1

\echo '-- existing questions moved into quizzes by place'
do $$
declare v_book uuid := (select id from public.books where title = 'Quiz Book');
begin
  assert not exists (select 1 from information_schema.columns
                      where table_name = 'quiz_questions' and column_name = 'page_id'), 'page_id column dropped';
  assert (select count(*) from public.quizzes where book_id = v_book) = 3, 'one quiz per old place';
  assert (select count(*) from public.quizzes where book_id = v_book and place = 'chapter') = 2, 'two chapter-end quizzes';
  assert (select count(*) from public.quizzes where book_id = v_book and place = 'book') = 1, 'one end-of-book quiz';
  assert not exists (select 1 from public.quizzes where book_id = v_book and status <> 'published'), 'published stays published';
  assert (select count(*) from public.quiz_questions where book_id = v_book) = 5, 'no question lost';
  assert (select count(*) from public._question_chapters(v_book)) = 5, 'every question has a chapter';
  assert not exists (select 1 from public.quizzes q where not exists (select 1 from public.quiz_questions x where x.quiz_id = q.id)),
         'no empty quiz left behind';
end $$;

\echo '-- the current demo seed loads on the new structure'
\i supabase/seed.sql
do $$ begin
  assert (select count(*) from public.quizzes z join public.books b on b.id = z.book_id
           where b.title = 'Snow White' and z.place = 'page' and z.status = 'published') = 7, 'one visible quiz after each page';
  assert (select count(*) from public.pages p join public.books b on b.id = p.book_id where b.title = 'Snow White') = 7, '7 pages';
end $$;

\echo '-- the streak is unchanged by the migration'
select set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = 'quiz@example.com'))::text, false) \gset
set role authenticated;
do $$ declare s jsonb := public.get_student_stats(); begin
  assert (s->'streak'->>'current')::int = 2, 'streak after 0012: ' || (s->>'streak');
end $$;
reset role;

\echo '-- admin_import builds chapters, pages and quizzes in place'
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000ad')::text, false) \gset
set role authenticated;
do $$
declare
  v_book uuid;
  c1 uuid; c2 uuid; p1 uuid; p2 uuid; p3 uuid; p4 uuid; p5 uuid;
  v_new uuid;
  q_a uuid; q_b uuid; q_end uuid; q_book uuid; q_draft uuid;
  v_layout jsonb;
  v_opt uuid;
begin
  v_book := public.admin_import(null, jsonb_build_object(
    'book', jsonb_build_object('title', 'Peter Test', 'language', 'en'),
    'chapters', jsonb_build_array(
      jsonb_build_object('title', '', 'pages', jsonb_build_array(
        jsonb_build_object('content', 'In London there lived a family.', 'quizzes', jsonb_build_array(
          jsonb_build_object('title', '', 'questions', jsonb_build_array(
            jsonb_build_object('prompt', 'Where?', 'options', jsonb_build_array('London', 'Paris'), 'correct', 0))))),
        jsonb_build_object('content', 'Nana was the nurse.', 'quizzes', jsonb_build_array(
          jsonb_build_object('title', 'Check-in', 'questions', jsonb_build_array(
            jsonb_build_object('prompt', 'Who?', 'options', jsonb_build_array('A cat', 'Nana'), 'correct', 1))))),
        jsonb_build_object('content', 'A boy at the window.'))),
      jsonb_build_object('title', 'Peter Returns', 'pages', jsonb_build_array(
        jsonb_build_object('content', 'Peter came back.'),
        jsonb_build_object('content', 'They flew.')),
        'end', jsonb_build_array(
          jsonb_build_object('title', '', 'questions', jsonb_build_array(
            jsonb_build_object('prompt', 'Fly?', 'options', jsonb_build_array('Wings', 'Fairy dust'), 'correct', 1),
            jsonb_build_object('prompt', 'Who came?', 'options', jsonb_build_array('Peter', 'Hook'), 'correct', 0))),
          jsonb_build_object('title', 'Draft', 'questions', jsonb_build_array(
            jsonb_build_object('prompt', 'No key?', 'options', jsonb_build_array('a', 'b'))))))),
    'end', jsonb_build_array(
      jsonb_build_object('title', 'Final', 'questions', jsonb_build_array(
        jsonb_build_object('prompt', 'Where does Peter live?', 'options', jsonb_build_array('Neverland', 'London'), 'correct', 0))))));

  assert (select status from public.books where id = v_book) = 'draft', 'imported book is a draft';
  assert (select count(*) from public.chapters where book_id = v_book) = 2, '2 chapters';
  assert (select count(*) from public.pages where book_id = v_book) = 5, '5 pages';
  select id into c1 from public.chapters where book_id = v_book and position = 1;
  select id into c2 from public.chapters where book_id = v_book and position = 2;
  select id into p1 from public.pages where chapter_id = c1 and position = 1;
  select id into p2 from public.pages where chapter_id = c1 and position = 2;
  select id into p3 from public.pages where chapter_id = c1 and position = 3;
  select id into p4 from public.pages where chapter_id = c2 and position = 1;
  select id into p5 from public.pages where chapter_id = c2 and position = 2;
  select id into q_a from public.quizzes where page_id = p1;
  select id into q_b from public.quizzes where page_id = p2;
  select id into q_end from public.quizzes where chapter_id = c2 and place = 'chapter' and position = 1;
  select id into q_draft from public.quizzes where chapter_id = c2 and place = 'chapter' and position = 2;
  select id into q_book from public.quizzes where book_id = v_book and place = 'book';
  assert q_a is not null and q_b is not null and q_end is not null and q_draft is not null and q_book is not null, 'all quizzes placed';
  assert (select chapter_id from public.quizzes where id = q_a) = c1, 'page quiz knows its chapter';
  assert (select title from public.quizzes where id = q_b) = 'Check-in', 'title kept';
  assert (select count(*) from public.quiz_questions where quiz_id = q_end) = 2, 'two questions at the chapter end';
  assert (select status from public.quizzes where id = q_draft) = 'draft', 'incomplete quiz is hidden';
  assert (select count(*) from public.quizzes where book_id = v_book and status = 'published') = 4, 'complete quizzes visible';

  -- appending to an existing book adds chapters after the last one
  perform public.admin_import(v_book, jsonb_build_object('chapters', jsonb_build_array(
    jsonb_build_object('title', 'Extra', 'pages', jsonb_build_array(jsonb_build_object('content', 'More text.'))))));
  assert (select position from public.chapters where book_id = v_book and title = 'Extra') = 3, 'appended as chapter 3';
  delete from public.chapters where book_id = v_book and title = 'Extra';
  begin
    perform public.admin_import(v_book, jsonb_build_object('chapters', jsonb_build_array(jsonb_build_object('title', 'Empty'))));
    raise exception 'SHOULD_FAIL chapter without pages';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  assert not exists (select 1 from public.chapters where book_id = v_book and title = 'Empty'), 'nothing half-imported';

  -- ---- structure: move a quiz to the book end, a page to the next chapter, swap chapters
  v_layout := jsonb_build_object(
    'chapters', jsonb_build_array(
      jsonb_build_object('id', c2, 'pages', jsonb_build_array(
        jsonb_build_object('id', p3, 'quizzes', '[]'::jsonb),
        jsonb_build_object('id', p4, 'quizzes', jsonb_build_array(q_b)),
        jsonb_build_object('id', p5, 'quizzes', '[]'::jsonb)),
        'end', jsonb_build_array(q_draft, q_end)),
      jsonb_build_object('id', c1, 'pages', jsonb_build_array(
        jsonb_build_object('id', p1, 'quizzes', '[]'::jsonb),
        jsonb_build_object('id', p2, 'quizzes', '[]'::jsonb)),
        'end', '[]'::jsonb)),
    'end', jsonb_build_array(q_book, q_a));
  perform public.admin_save_structure(v_book, v_layout);
  assert (select position from public.chapters where id = c2) = 1, 'chapters swapped';
  assert (select chapter_id from public.pages where id = p3) = c2 and (select position from public.pages where id = p3) = 1, 'page moved to the other chapter';
  assert (select position from public.pages where id = p4) = 2, 'pages renumbered';
  assert (select page_id from public.quizzes where id = q_b) = p4 and (select chapter_id from public.quizzes where id = q_b) = c2, 'quiz moved to another page';
  assert (select place from public.quizzes where id = q_a) = 'book' and (select position from public.quizzes where id = q_a) = 2, 'quiz moved to the book end';
  assert (select position from public.quizzes where id = q_draft) = 1, 'quizzes reordered in a place';
  assert (select page_count from public.books where id = v_book) = 5, 'counts unchanged';

  -- a layout that forgets an item, or leaves a chapter empty, is refused
  begin
    perform public.admin_save_structure(v_book, v_layout #- '{end,1}');
    raise exception 'SHOULD_FAIL missing quiz';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  begin
    perform public.admin_save_structure(v_book, jsonb_set(v_layout, '{chapters,1,pages}',
      '[]'::jsonb) #- '{chapters,1,end}');
    raise exception 'SHOULD_FAIL empty chapter';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  assert (select place from public.quizzes where id = q_a) = 'book', 'refused layouts change nothing';

  -- ---- split, merge, delete
  v_new := public.admin_split_page(p4, 'Peter came', 'back.');
  assert (select position from public.pages where id = v_new) = 3 and (select position from public.pages where id = p5) = 4, 'new page right after';
  assert (select page_id from public.quizzes where id = q_b) = v_new, 'quiz stays after the end of the text';
  perform public.admin_merge_page(p4);
  assert (select content from public.pages where id = p4) = E'Peter came\nback.', 'merged text';
  assert not exists (select 1 from public.pages where id = v_new), 'second page gone';
  assert (select page_id from public.quizzes where id = q_b) = p4, 'quiz follows the merged page';
  begin perform public.admin_merge_page(p5); raise exception 'SHOULD_FAIL last page';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  perform public.admin_delete_page(p4);
  assert (select page_id from public.quizzes where id = q_b) = p3, 'quiz moves to the previous page';
  perform public.admin_delete_page(p3);
  assert (select page_id from public.quizzes where id = q_b) = p5, 'first page: quiz moves to the next page';
  begin perform public.admin_delete_page(p5); raise exception 'SHOULD_FAIL only page';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;

  -- ---- admin_save_quiz
  select o.id into v_opt from public.quiz_options o join public.quiz_questions q on q.id = o.question_id
   where q.quiz_id = q_end and q.position = 1 and o.position = 2;
  perform public.admin_save_quiz(v_book, q_end, jsonb_build_object('title', 'Chapter check', 'questions', jsonb_build_array(
    jsonb_build_object('id', (select id from public.quiz_questions where quiz_id = q_end and position = 1),
                       'prompt', 'What do you need to fly?', 'options', jsonb_build_array('Wings', 'Fairy dust', 'A broom'), 'correct', 1))));
  assert (select count(*) from public.quiz_questions where quiz_id = q_end) = 1, 'unlisted question deleted';
  assert (select prompt from public.quiz_questions where quiz_id = q_end) = 'What do you need to fly?', 'prompt updated';
  assert exists (select 1 from public.quiz_answer_keys where option_id = v_opt), 'option id kept, still the key';
  assert (select count(*) from public.quiz_options o join public.quiz_questions q on q.id = o.question_id where q.quiz_id = q_end) = 3, '3 options';
  assert (select title from public.quizzes where id = q_end) = 'Chapter check', 'title saved';
  -- a visible quiz can't lose its correct answer
  begin
    perform public.admin_save_quiz(v_book, q_end, jsonb_build_object('questions', jsonb_build_array(
      jsonb_build_object('prompt', 'Half done', 'options', jsonb_build_array('a')))));
    raise exception 'SHOULD_FAIL incomplete visible';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  assert (select count(*) from public.quiz_questions where quiz_id = q_end) = 1, 'refused save changes nothing';
  -- hidden: anything goes; making it visible checks again
  perform public.admin_save_quiz(v_book, q_draft, jsonb_build_object('questions', jsonb_build_array(
    jsonb_build_object('prompt', 'Half done', 'options', jsonb_build_array('a')))));
  begin
    perform public.admin_save_quiz(v_book, q_draft, jsonb_build_object('status', 'published'));
    raise exception 'SHOULD_FAIL publish incomplete';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  -- moving a quiz with "Where": it goes last in its new place
  perform public.admin_save_quiz(v_book, q_draft, jsonb_build_object('place', 'page', 'page_id', p1));
  assert (select (place, chapter_id, page_id) from public.quizzes where id = q_draft) = ('page'::text, c1, p1), 'moved after a page';
  -- a new quiz
  v_new := public.admin_save_quiz(v_book, null, jsonb_build_object('place', 'chapter', 'chapter_id', c1, 'status', 'published',
    'questions', jsonb_build_array(jsonb_build_object('prompt', 'New?', 'options', jsonb_build_array('yes', 'no'), 'correct', 0))));
  assert (select status from public.quizzes where id = v_new) = 'published', 'new visible quiz';
  -- a quiz can't be placed in another book
  begin
    perform public.admin_save_quiz(v_book, null, jsonb_build_object('place', 'chapter',
      'chapter_id', (select id from public.chapters where book_id <> v_book limit 1)));
    raise exception 'SHOULD_FAIL other book';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;

  -- renaming a chapter leaves its pages alone
  perform public.admin_save_chapter(v_book, c1, 'Renamed', null);
  assert (select count(*) from public.pages where chapter_id = c1) = 2, 'rename keeps pages';

  update public.books set status = 'published' where id = v_book;
end $$;
reset role;

\echo '-- students: only visible quizzes, one attempt for the whole book'
select set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = 'quiz@example.com'))::text, false) \gset
set role authenticated;
do $$
declare
  v_book uuid := (select id from public.books where title = 'Peter Test');
  v_att uuid;
  v_total int;
  r jsonb;
  q record;
begin
  assert not exists (select 1 from public.quizzes where book_id = v_book and status = 'draft'), 'students do not see hidden quizzes';
  v_att := public.start_quiz_attempt(v_book, 'reading');
  select total_questions into v_total from public.quiz_attempts where id = v_att;
  assert v_total = (select count(*) from public.quiz_questions where book_id = v_book), 'attempt covers every visible question';
  assert v_total = 5, 'five visible questions: ' || v_total;
  for q in select qq.id, (select o.id from public.quiz_options o where o.question_id = qq.id order by position limit 1) as opt
             from public.quiz_questions qq where qq.book_id = v_book loop
    r := public.submit_quiz_answer(v_att, q.id, q.opt);
  end loop;
  assert (r->>'completed')::boolean, 'attempt complete after the last visible question';
  begin
    perform public.admin_save_structure(v_book, '{}'::jsonb);
    raise exception 'SHOULD_FAIL student structure';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  begin
    perform public.admin_import(null, '{"book":{"title":"Hack"},"chapters":[{"pages":[{"content":"x"}]}]}'::jsonb);
    raise exception 'SHOULD_FAIL student import';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
end $$;
reset role;

do $$
declare
  v_book uuid := (select id from public.books where title = 'Peter Test');
  v_hidden uuid := (select q.id from public.quiz_questions q join public.quizzes z on z.id = q.quiz_id
                     where z.book_id = v_book and z.status = 'draft' limit 1);
begin
  assert v_hidden is not null, 'a hidden question exists';
  assert v_hidden not in (select public._book_questions(v_book)), 'hidden questions are not part of the attempt';
  -- streak mapping: quiz after a page belongs to that page's chapter; end of book to the last chapter
  assert (select count(*) from public._question_chapters(v_book) qc
           join public.chapters c on c.id = qc.chapter_id where c.position = 2) =
         (select count(*) from public.quiz_questions q join public.quizzes z on z.id = q.quiz_id
           where z.book_id = v_book and z.status = 'published' and (z.place = 'book' or z.chapter_id = (select id from public.chapters where book_id = v_book and position = 2))),
         'end-of-book questions count for the last chapter';
end $$;

\echo 'QUIZ PLACES TESTS PASSED'
