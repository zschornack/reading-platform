-- Chapters as single blocks of text (migration 0006). Runs after 30_invite_only.sql.
\set ON_ERROR_STOP 1
\set QUIET 1

\echo '-- every chapter has exactly one page after the merge'
do $$ begin
  assert not exists (select 1 from public.pages group by chapter_id having count(*) > 1), 'one page per chapter';
end $$;

\echo '-- admin_save_chapter creates, updates and merges'
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-0000000000ad')::text, false) \gset
set role authenticated;
do $$
declare v_book uuid; c1 uuid; c2 uuid; p1 uuid; extra uuid; q uuid; v_quiz uuid;
begin
  insert into public.books (title) values ('Blocks 2') returning id into v_book;
  c1 := public.admin_save_chapter(v_book, null, ' The Start ', E'One two three.\n\nFour five.');
  assert (select title from public.chapters where id = c1) = 'The Start', 'title trimmed';
  assert (select count(*) from public.pages where chapter_id = c1) = 1, 'one page';
  assert (select word_count from public.pages where chapter_id = c1) = 5, 'words counted';
  c2 := public.admin_save_chapter(v_book, null, 'Second', 'Six seven.');
  assert (select position from public.chapters where id = c2) = 2, 'appended';
  -- an old multi-page chapter is merged on save, questions follow the text
  select id into p1 from public.pages where chapter_id = c1;
  insert into public.pages (chapter_id, content) values (c1, 'Extra page.') returning id into extra;
  insert into public.quizzes (book_id) values (v_book) returning id into v_quiz;
  q := public.save_question(v_quiz, null, 'Q?', extra, array['a', 'b'], 0);
  perform public.admin_save_chapter(v_book, c1, 'The Start', 'Rewritten text here.');
  assert (select count(*) from public.pages where chapter_id = c1) = 1, 'merged on save';
  assert (select page_id from public.quiz_questions where id = q) = p1, 'question moved to the chapter text';
  assert (select content from public.pages where chapter_id = c1) = 'Rewritten text here.', 'content updated';
  begin perform public.admin_save_chapter(v_book, c1, 'x', '   '); raise exception 'SHOULD_FAIL empty';
  exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if; end;
  update public.books set status = 'published' where id = v_book;
end $$;
reset role;

\echo '-- students cannot use it'
select set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-00000000000a')::text, false) \gset
set role authenticated;
do $$ begin
  perform public.admin_save_chapter((select id from public.books where title = 'Blocks 2'), null, 'Hack', 'Text.');
  raise exception 'SHOULD_FAIL student';
exception when others then if sqlerrm like 'SHOULD_FAIL%' then raise; end if;
end $$;
reset role;
do $$ begin
  assert not exists (select 1 from public.chapters where title = 'Hack'), 'no student chapter';
end $$;

\echo 'CHAPTER TESTS PASSED'
