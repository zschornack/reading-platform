-- ============================================================================
-- Reading Platform — streak: read a chapter and get its quiz right
-- ----------------------------------------------------------------------------
-- Run after 0001–0010. Safe to run again. Replaces the rule of 0010.
--
-- A day (in the student's time zone) counts for the streak when, that day, the
-- student:
--   * finished a chapter that has questions and got MORE THAN HALF of that
--     chapter's questions right (in the reading itself, not in a retake), or
--   * finished a chapter that has no questions at all.
-- Questions placed at the end of the book belong to the book's last chapter.
-- Reading time and reading speed no longer matter for the streak.
-- ============================================================================

-- Chapter (text block) each question belongs to: its own, or the last one for
-- end-of-book questions. Only questions of published quizzes count.
create or replace function public._question_chapters(p_book uuid)
returns table (question_id uuid, page_id uuid)
language sql stable security definer set search_path = public as $$
  with last_page as (
    select p.id from public.pages p join public.chapters c on c.id = p.chapter_id
     where p.book_id = p_book order by c.position desc, p.position desc limit 1
  )
  select q.id, coalesce(q.page_id, (select id from last_page))
    from public.quiz_questions q join public.quizzes z on z.id = q.quiz_id
   where q.book_id = p_book and z.status = 'published';
$$;

create or replace function public._qualified_days(p_student uuid)
returns table (day date)
language sql stable security definer set search_path = public as $$
  with tz as (
    select coalesce((select timezone from public.profiles where id = p_student), 'UTC') as tz
  ),
  -- chapters with no questions: finishing them is enough
  plain as (
    select r.local_date as day
      from public.page_reads r
     where r.student_id = p_student and r.page_id is not null
       and not exists (select 1 from public._question_chapters(r.book_id) qc where qc.page_id = r.page_id)
  ),
  -- chapters with questions: more than half right in the reading attempt
  per_chapter as (
    select a.id as attempt_id, qc.page_id,
           count(*) filter (where ans.is_correct) as correct,
           max(ans.answered_at) as done_at
      from public.quiz_attempts a
      join public.quiz_answers ans on ans.attempt_id = a.id
      join lateral public._question_chapters(a.book_id) qc on qc.question_id = ans.question_id
     where a.student_id = p_student and a.kind = 'reading'
     group by a.id, qc.page_id, a.book_id
  ),
  quizzed as (
    select (pc.done_at at time zone (select tz from tz))::date as day
      from per_chapter pc
      join public.quiz_attempts a on a.id = pc.attempt_id
     where pc.correct * 2 > (select count(*) from public._question_chapters(a.book_id) qc where qc.page_id = pc.page_id)
  )
  select day from plain union select day from quizzed;
$$;

create or replace function public._streak(p_student uuid)
returns table (current_streak integer, longest_streak integer, read_today boolean)
language sql stable security definer set search_path = public as $$
  with days as (
    select day as d from public._qualified_days(p_student)
  ), grp as (
    select d, d - (row_number() over (order by d))::int as g from days
  ), islands as (
    select max(d) as last_day, count(*)::int as len from grp group by g
  ), today as (select public._student_today(p_student) as t)
  select
    coalesce((select len from islands, today where last_day >= t - 1 order by last_day desc limit 1), 0),
    coalesce((select max(len) from islands), 0),
    exists (select 1 from days, today where d = t);
$$;

revoke execute on function public._question_chapters(uuid) from public, anon, authenticated;
revoke execute on function public._qualified_days(uuid) from public, anon, authenticated;

create or replace function public.get_student_stats(p_student_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid       uuid := public._require_user();
  v_student uuid := coalesce(p_student_id, uid);
  v_today   date;
  v_result  jsonb;
begin
  if v_student <> uid and not public.is_admin() then
    raise exception 'You can only see your own statistics' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles where id = v_student) then
    raise exception 'Student not found' using errcode = 'P0002';
  end if;
  v_today := public._student_today(v_student);

  select jsonb_build_object(
    'profile', (select jsonb_build_object('id', id, 'full_name', full_name, 'email', email,
                                          'role', role, 'timezone', timezone, 'created_at', created_at)
                  from public.profiles where id = v_student),
    'today', v_today,
    'thresholds', jsonb_build_object('streak_min_ms', public.streak_min_ms(),
                                     'wpm_min', public.wpm_min(), 'wpm_max', public.wpm_max(),
                                     'min_measured_share', public.min_measured_share()),
    'totals', (
      select jsonb_build_object(
        'pages', count(*),
        'words', coalesce(sum(words), 0),
        'active_ms', coalesce(sum(active_ms), 0),
        'measured_words', coalesce(sum(measured_words) filter (where is_valid), 0),
        'measured_ms', coalesce(sum(measured_ms) filter (where is_valid), 0),
        'avg_wpm', round(sum(measured_words) filter (where is_valid)
                         / nullif(sum(measured_ms) filter (where is_valid) / 60000.0, 0)),
        'reading_days', count(distinct local_date),
        'last_read_at', max(read_at),
        'sessions', (select count(*) from public.reading_sessions where student_id = v_student and pages > 0),
        'books_completed', (select count(*) from public.book_progress where student_id = v_student and times_completed > 0),
        'books_in_progress', (select count(*) from public.book_progress bp
                               where bp.student_id = v_student and bp.status = 'in_progress'
                                 and exists (select 1 from public.page_reads r
                                              where r.student_id = v_student and r.book_id = bp.book_id
                                                and r.pass_no = bp.pass_no))
      ) from public.page_reads where student_id = v_student
    ),
    'streak', (select jsonb_build_object('current', current_streak, 'longest', longest_streak, 'read_today', read_today)
                 from public._streak(v_student)),
    'quiz', (
      select jsonb_build_object(
        'attempts', count(*),
        'correct', coalesce(sum(correct_count), 0),
        'questions', coalesce(sum(total_questions), 0),
        'avg_score', round(100.0 * sum(correct_count) / nullif(sum(total_questions), 0))
      ) from public.quiz_attempts where student_id = v_student and completed_at is not null
    ),
    'activity', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'date', d.day, 'active_ms', coalesce(a.active_ms, 0), 'words', coalesce(a.words, 0),
               'pages', coalesce(a.pages, 0), 'wpm', a.wpm,
               'qualified', d.day in (select q.day from public._qualified_days(v_student) q)) order by d.day), '[]'::jsonb)
        from (select g::date as day from generate_series(v_today - 29, v_today, interval '1 day') g) d
        left join (
          select local_date, sum(active_ms) as active_ms, sum(words) as words, count(*) as pages,
                 bool_or(is_valid) as any_valid,
                 round(sum(measured_words) filter (where is_valid)
                       / nullif(sum(measured_ms) filter (where is_valid) / 60000.0, 0)) as wpm
            from public.page_reads
           where student_id = v_student and local_date > v_today - 30
           group by local_date
        ) a on a.local_date = d.day
    ),
    'books', (
      select coalesce(jsonb_agg(x order by x->>'last_read_at' desc nulls last), '[]'::jsonb) from (
        select jsonb_build_object(
          'book_id', b.id, 'title', b.title, 'cover_path', b.cover_path, 'cover_color', b.cover_color,
          'page_count', b.page_count,
          'status', bp.status, 'pass_no', bp.pass_no, 'times_completed', bp.times_completed,
          'pages_read_current_pass', (select count(distinct r.page_id) from public.page_reads r
                                       join public.pages p on p.id = r.page_id
                                      where r.student_id = v_student and r.book_id = b.id and r.pass_no = bp.pass_no),
          'words', s.words, 'active_ms', s.active_ms, 'avg_wpm', s.wpm, 'last_read_at', s.last_read_at,
          'best_quiz', (select jsonb_build_object('correct', correct_count, 'total', total_questions)
                          from public.quiz_attempts qa
                         where qa.student_id = v_student and qa.book_id = b.id and qa.completed_at is not null
                         order by correct_count::numeric / nullif(total_questions, 0) desc nulls last, completed_at desc
                         limit 1)
        ) as x
        from public.book_progress bp
        join public.books b on b.id = bp.book_id
        left join lateral (
          select coalesce(sum(words), 0) as words, coalesce(sum(active_ms), 0) as active_ms, max(read_at) as last_read_at,
                 round(sum(measured_words) filter (where is_valid)
                       / nullif(sum(measured_ms) filter (where is_valid) / 60000.0, 0)) as wpm
            from public.page_reads r where r.student_id = v_student and r.book_id = b.id
        ) s on true
        where bp.student_id = v_student
      ) t
    ),
    'sessions', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', id, 'book_id', book_id, 'book_title', book_title,
               'started_at', started_at, 'last_activity_at', last_activity_at,
               'pages', pages, 'words', words, 'active_ms', active_ms,
               'wpm', round(measured_words / nullif(measured_ms / 60000.0, 0))) order by started_at desc), '[]'::jsonb)
        from (select * from public.reading_sessions
               where student_id = v_student and pages > 0
               order by started_at desc limit 50) s
    ),
    'quiz_attempts', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', id, 'book_id', book_id, 'book_title', book_title, 'kind', kind,
               'started_at', started_at, 'completed_at', completed_at,
               'correct', correct_count, 'answered', answered_count, 'total', total_questions) order by started_at desc), '[]'::jsonb)
        from (select * from public.quiz_attempts
               where student_id = v_student and answered_count > 0
               order by started_at desc limit 50) q
    )
  ) into v_result;

  return v_result;
end $$;



grant execute on function public.get_student_stats(uuid) to authenticated;
