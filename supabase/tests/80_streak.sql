-- Streak rule (migration 0010). Runs after 70_long_chapters.sql.
\set ON_ERROR_STOP 1
\set QUIET 1

\echo '-- a short chapter really read counts for the streak; clicking through does not'
insert into public.student_invites (email) values ('streak@example.com');
insert into auth.users (email) values ('streak@example.com');
do $$
declare
  v_student uuid := (select id from public.profiles where email = 'streak@example.com');
  v_page_id uuid; v_book uuid; v_today date;
  r record;
begin
  select p.id, p.book_id into v_page_id, v_book from public.pages p join public.books b on b.id = p.book_id
   where b.status = 'published' order by p.position limit 1;
  v_today := public._student_today(v_student);

  -- yesterday: clicked through in 5 s (not valid, under 2 minutes) -> no
  insert into public.page_reads (student_id, book_id, page_id, pass_no, words, active_ms, measured_words, measured_ms, is_valid, local_date)
  values (v_student, v_book, v_page_id, 1, 148, 5000, 13, 800, false, v_today - 1);
  select * into r from public._streak(v_student);
  assert r.current_streak = 0, 'fast click-through does not count: ' || r.current_streak;

  -- today: a 148-word chapter read properly in 55 s -> counts
  insert into public.page_reads (student_id, book_id, page_id, pass_no, words, active_ms, measured_words, measured_ms, is_valid, local_date)
  values (v_student, v_book, v_page_id, 2, 148, 55000, 148, 55000, true, v_today);
  select * into r from public._streak(v_student);
  assert r.current_streak = 1 and r.read_today, 'one real chapter counts';
end $$;

select set_config('request.jwt.claims', json_build_object('sub', (select id from public.profiles where email = 'streak@example.com'))::text, false) \gset
set role authenticated;
do $$ declare s jsonb := public.get_student_stats(); begin
  assert (s->'streak'->>'current')::int = 1, s->>'streak';
  assert (select bool_or((d->>'qualified')::boolean) from jsonb_array_elements(s->'activity') d where d->>'date' = (s->>'today')), 'today qualified';
  assert not (select bool_or((d->>'qualified')::boolean) from jsonb_array_elements(s->'activity') d where (d->>'date')::date = (s->>'today')::date - 1), 'yesterday not qualified';
end $$;
reset role;

\echo 'STREAK TESTS PASSED'
