-- ============================================================================
-- Reading Platform — server-side functions (RPC)
-- ----------------------------------------------------------------------------
-- All functions that write student data are SECURITY DEFINER: they run with
-- the owner's rights, so they can write tables that students cannot touch,
-- and they always act on auth.uid() — never on an id sent by the browser.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Measurement constants (documented in docs/WPM.md; the browser-side rules
-- live in js/lib/wpm.js and must agree with these).
-- ---------------------------------------------------------------------------
create or replace function public.wpm_min() returns integer language sql immutable as $$ select 15 $$;
create or replace function public.wpm_max() returns integer language sql immutable as $$ select 1000 $$;
-- A page counts for WPM only when at least this share of its words was measured.
create or replace function public.min_measured_share() returns numeric language sql immutable as $$ select 0.6 $$;
-- A day counts towards the streak with at least this much reading time.
create or replace function public.streak_min_ms() returns integer language sql immutable as $$ select 120000 $$;

-- ---------------------------------------------------------------------------
-- Internal helpers (not callable through the API, see grants in 0003)
-- ---------------------------------------------------------------------------

create or replace function public._student_today(p_student uuid) returns date
language sql stable security definer set search_path = public as $$
  select (now() at time zone coalesce((select timezone from public.profiles where id = p_student), 'UTC'))::date;
$$;

-- Current and longest streak of qualifying days (gaps-and-islands).
-- "Current" stays alive until the end of the day after the last qualifying
-- day, so a student who read yesterday but not yet today keeps the streak.
create or replace function public._streak(p_student uuid)
returns table (current_streak integer, longest_streak integer, read_today boolean)
language sql stable security definer set search_path = public as $$
  with days as (
    select local_date as d
      from public.page_reads
     where student_id = p_student
     group by local_date
    having sum(active_ms) >= public.streak_min_ms()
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

create or replace function public._require_user() returns uuid
language plpgsql stable as $$
declare uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'You need to be signed in' using errcode = '28000';
  end if;
  return uid;
end $$;

create or replace function public._require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator access required' using errcode = '42501';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Reading
-- ---------------------------------------------------------------------------

-- Called each time the student advances past a page.
-- The browser sends only time measurements; the word count comes from the
-- database. Duplicate calls (refresh, Back then Next, retries) are ignored
-- because a page is recorded at most once per pass.
create or replace function public.record_page_read(
  p_session_id     uuid,
  p_page_id        uuid,
  p_active_ms      integer,
  p_measured_words integer,
  p_measured_ms    integer
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid        uuid := public._require_user();
  v_page     record;
  v_prog     public.book_progress;
  v_words    integer;
  v_active   integer;
  v_mwords   integer;
  v_mms      integer;
  v_wpm      numeric;
  v_valid    boolean;
  v_id       bigint;
  v_tz       text;
begin
  if p_session_id is null or p_page_id is null then
    raise exception 'Missing session or page' using errcode = '22023';
  end if;

  select p.id, p.book_id, p.word_count, b.title, b.status
    into v_page
    from public.pages p join public.books b on b.id = p.book_id
   where p.id = p_page_id;
  if not found or v_page.status <> 'published' then
    raise exception 'This page is not available' using errcode = 'P0002';
  end if;

  insert into public.book_progress (student_id, book_id) values (uid, v_page.book_id)
  on conflict do nothing;
  select * into v_prog from public.book_progress
   where student_id = uid and book_id = v_page.book_id for update;

  -- Re-reading a finished book without starting a new pass: nothing to record.
  if v_prog.status = 'completed' then
    return jsonb_build_object('recorded', false, 'reason', 'book_completed');
  end if;

  insert into public.reading_sessions (id, student_id, book_id, book_title)
  values (p_session_id, uid, v_page.book_id, v_page.title)
  on conflict (id) do nothing;
  if not exists (select 1 from public.reading_sessions
                  where id = p_session_id and student_id = uid and book_id = v_page.book_id) then
    raise exception 'Invalid reading session' using errcode = '22023';
  end if;

  -- Sanitise the measurements.
  v_words  := v_page.word_count;
  v_active := greatest(0, least(coalesce(p_active_ms, 0), v_words * 4000 + 600000, 3600000));
  v_mwords := greatest(0, least(coalesce(p_measured_words, 0), v_words));
  v_mms    := greatest(0, least(coalesce(p_measured_ms, 0), v_active));
  if v_mwords = 0 or v_mms = 0 then v_mwords := 0; v_mms := 0; end if;
  v_wpm    := case when v_mms > 0 then v_mwords / (v_mms / 60000.0) end;
  v_valid  := v_words > 0
              and v_mwords >= ceil(v_words * public.min_measured_share())
              and v_wpm between public.wpm_min() and public.wpm_max();

  select timezone into v_tz from public.profiles where id = uid;

  insert into public.page_reads
    (student_id, book_id, page_id, session_id, pass_no, words, active_ms,
     measured_words, measured_ms, is_valid, local_date)
  values
    (uid, v_page.book_id, v_page.id, p_session_id, v_prog.pass_no, v_words, v_active,
     v_mwords, v_mms, v_valid, (now() at time zone coalesce(v_tz, 'UTC'))::date)
  on conflict (student_id, page_id, pass_no) do nothing
  returning id into v_id;

  if v_id is null then
    return jsonb_build_object('recorded', false, 'reason', 'duplicate');
  end if;

  update public.reading_sessions
     set last_activity_at = now(),
         pages          = pages + 1,
         words          = words + v_words,
         active_ms      = active_ms + v_active,
         measured_words = measured_words + case when v_valid then v_mwords else 0 end,
         measured_ms    = measured_ms + case when v_valid then v_mms else 0 end
   where id = p_session_id;

  update public.book_progress
     set last_page_id = v_page.id, updated_at = now()
   where student_id = uid and book_id = v_page.book_id;

  return jsonb_build_object(
    'recorded', true,
    'is_valid', v_valid,
    'wpm', case when v_valid then round(v_wpm) end,
    'words', v_words, 'active_ms', v_active,
    'measured_words', v_mwords, 'measured_ms', v_mms
  );
end $$;

-- Library badges: status and progress of every book the student has opened.
create or replace function public.my_library_progress() returns table (
  book_id uuid, status text, pass_no integer, times_completed integer,
  pages_read integer, last_read_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select bp.book_id, bp.status, bp.pass_no, bp.times_completed,
         (select count(distinct r.page_id)::int from public.page_reads r
            join public.pages p on p.id = r.page_id
           where r.student_id = bp.student_id and r.book_id = bp.book_id and r.pass_no = bp.pass_no),
         (select max(read_at) from public.page_reads r
           where r.student_id = bp.student_id and r.book_id = bp.book_id)
    from public.book_progress bp
   where bp.student_id = auth.uid();
$$;

-- Marks the current pass as completed once every page has been read.
create or replace function public.complete_book(p_book_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid     uuid := public._require_user();
  v_prog  public.book_progress;
  v_total integer;
  v_read  integer;
begin
  select * into v_prog from public.book_progress
   where student_id = uid and book_id = p_book_id for update;
  if not found then
    raise exception 'You have not started this book yet' using errcode = 'P0002';
  end if;
  if v_prog.status = 'completed' then
    return jsonb_build_object('completed', true, 'already', true);
  end if;

  select count(*) into v_total from public.pages where book_id = p_book_id;
  select count(distinct r.page_id) into v_read
    from public.page_reads r join public.pages p on p.id = r.page_id
   where r.student_id = uid and r.book_id = p_book_id and r.pass_no = v_prog.pass_no;

  if v_total = 0 or v_read < v_total then
    return jsonb_build_object('completed', false, 'pages_missing', v_total - v_read);
  end if;

  update public.book_progress
     set status = 'completed', times_completed = times_completed + 1,
         completed_at = now(), updated_at = now()
   where student_id = uid and book_id = p_book_id;

  return jsonb_build_object('completed', true, 'already', false);
end $$;

-- "Read again": starts a new pass (keeps every previous record).
create or replace function public.start_new_pass(p_book_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  uid    uuid := public._require_user();
  v_pass integer;
begin
  if not exists (select 1 from public.books where id = p_book_id and status = 'published') then
    raise exception 'This book is not available' using errcode = 'P0002';
  end if;
  insert into public.book_progress (student_id, book_id) values (uid, p_book_id)
  on conflict (student_id, book_id) do update
     set pass_no = public.book_progress.pass_no + 1,
         status = 'in_progress', completed_at = null, last_page_id = null,
         started_at = now(), updated_at = now()
  returning pass_no into v_pass;
  return v_pass;
end $$;

-- ---------------------------------------------------------------------------
-- Quizzes
-- ---------------------------------------------------------------------------

-- 'reading': the attempt that collects the questions asked inside the reader
--            during the current pass (one per pass, reused on refresh).
-- 'retake' : a standalone attempt with every question, only after the book
--            has been completed at least once.
create or replace function public.start_quiz_attempt(p_book_id uuid, p_kind text default 'reading')
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  uid     uuid := public._require_user();
  v_quiz  record;
  v_prog  public.book_progress;
  v_total integer;
  v_id    uuid;
begin
  if p_kind not in ('reading', 'retake') then
    raise exception 'Unknown attempt type' using errcode = '22023';
  end if;

  select q.id, b.title into v_quiz
    from public.quizzes q join public.books b on b.id = q.book_id
   where q.book_id = p_book_id and q.status = 'published' and b.status = 'published';
  if not found then
    raise exception 'This quiz is not available' using errcode = 'P0002';
  end if;

  insert into public.book_progress (student_id, book_id) values (uid, p_book_id)
  on conflict do nothing;
  select * into v_prog from public.book_progress where student_id = uid and book_id = p_book_id;

  select count(*) into v_total from public.quiz_questions where quiz_id = v_quiz.id;

  if p_kind = 'reading' then
    select id into v_id from public.quiz_attempts
     where student_id = uid and book_id = p_book_id and kind = 'reading' and pass_no = v_prog.pass_no;
    if v_id is not null then return v_id; end if;
  else
    if v_prog.times_completed = 0 then
      raise exception 'Finish the book before retaking the quiz' using errcode = 'P0001';
    end if;
    -- Reuse an unfinished retake instead of piling up empty attempts.
    select id into v_id from public.quiz_attempts
     where student_id = uid and book_id = p_book_id and kind = 'retake' and completed_at is null
     order by started_at desc limit 1;
    if v_id is not null then return v_id; end if;
  end if;

  insert into public.quiz_attempts (student_id, book_id, quiz_id, book_title, kind, pass_no, total_questions)
  values (uid, p_book_id, v_quiz.id, v_quiz.title, p_kind, v_prog.pass_no, v_total)
  on conflict do nothing
  returning id into v_id;

  if v_id is null then  -- lost a race with a concurrent call: return the winner
    select id into v_id from public.quiz_attempts
     where student_id = uid and book_id = p_book_id and kind = 'reading' and pass_no = v_prog.pass_no;
  end if;
  return v_id;
end $$;

-- Validates one answer. The first answer to a question is final: answering
-- again (refresh, double click) returns the stored result.
create or replace function public.submit_quiz_answer(p_attempt_id uuid, p_question_id uuid, p_option_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid        uuid := public._require_user();
  v_attempt  public.quiz_attempts;
  v_question record;
  v_selected record;
  v_key      record;
  v_answer   public.quiz_answers;
begin
  select * into v_attempt from public.quiz_attempts
   where id = p_attempt_id and student_id = uid for update;
  if not found then
    raise exception 'Quiz attempt not found' using errcode = 'P0002';
  end if;

  select * into v_answer from public.quiz_answers
   where attempt_id = p_attempt_id and question_id = p_question_id;
  if found then
    return jsonb_build_object(
      'is_correct', v_answer.is_correct, 'correct_option_id', v_answer.correct_option_id,
      'selected_option_id', v_answer.selected_option_id, 'already_answered', true,
      'answered', v_attempt.answered_count, 'correct', v_attempt.correct_count,
      'total', v_attempt.total_questions, 'completed', v_attempt.completed_at is not null);
  end if;

  if v_attempt.completed_at is not null then
    raise exception 'This attempt is already finished' using errcode = 'P0001';
  end if;

  select id, prompt into v_question from public.quiz_questions
   where id = p_question_id and quiz_id = v_attempt.quiz_id;
  if not found then
    raise exception 'Question not found in this quiz' using errcode = 'P0002';
  end if;

  select id, text into v_selected from public.quiz_options
   where id = p_option_id and question_id = p_question_id;
  if not found then
    raise exception 'Invalid option' using errcode = '22023';
  end if;

  select k.option_id, o.text into v_key
    from public.quiz_answer_keys k join public.quiz_options o on o.id = k.option_id
   where k.question_id = p_question_id;
  if not found then
    raise exception 'This question has no correct answer yet' using errcode = 'P0001';
  end if;

  insert into public.quiz_answers
    (attempt_id, student_id, question_id, selected_option_id, correct_option_id, is_correct,
     question_prompt, selected_text, correct_text)
  values
    (p_attempt_id, uid, p_question_id, p_option_id, v_key.option_id, p_option_id = v_key.option_id,
     v_question.prompt, v_selected.text, v_key.text)
  returning * into v_answer;

  update public.quiz_attempts
     set answered_count = answered_count + 1,
         correct_count  = correct_count + case when v_answer.is_correct then 1 else 0 end,
         completed_at   = case when answered_count + 1 >= total_questions then now() end
   where id = p_attempt_id
  returning * into v_attempt;

  return jsonb_build_object(
    'is_correct', v_answer.is_correct, 'correct_option_id', v_answer.correct_option_id,
    'selected_option_id', p_option_id, 'already_answered', false,
    'answered', v_attempt.answered_count, 'correct', v_attempt.correct_count,
    'total', v_attempt.total_questions, 'completed', v_attempt.completed_at is not null);
end $$;

-- Closes an attempt (e.g. questions were removed while it was open).
-- Unanswered questions count as wrong in the score.
create or replace function public.finish_quiz_attempt(p_attempt_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid       uuid := public._require_user();
  v_attempt public.quiz_attempts;
begin
  update public.quiz_attempts
     set completed_at = coalesce(completed_at, now())
   where id = p_attempt_id and student_id = uid
  returning * into v_attempt;
  if not found then
    raise exception 'Quiz attempt not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('correct', v_attempt.correct_count, 'total', v_attempt.total_questions,
                            'answered', v_attempt.answered_count);
end $$;

-- ---------------------------------------------------------------------------
-- Statistics (student: own data; admin: any student)
-- ---------------------------------------------------------------------------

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
               'qualified', coalesce(a.active_ms, 0) >= public.streak_min_ms()) order by d.day), '[]'::jsonb)
        from (select g::date as day from generate_series(v_today - 29, v_today, interval '1 day') g) d
        left join (
          select local_date, sum(active_ms) as active_ms, sum(words) as words, count(*) as pages,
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

-- ---------------------------------------------------------------------------
-- Admin
-- ---------------------------------------------------------------------------

create or replace function public.admin_list_students() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'full_name', p.full_name, 'email', p.email, 'role', p.role, 'created_at', p.created_at,
      'last_read_at', s.last_read_at, 'words', coalesce(s.words, 0), 'active_ms', coalesce(s.active_ms, 0),
      'avg_wpm', s.wpm,
      'books_completed', (select count(*) from public.book_progress bp where bp.student_id = p.id and bp.times_completed > 0),
      'current_streak', (select current_streak from public._streak(p.id)),
      'quiz_avg', (select round(100.0 * sum(correct_count) / nullif(sum(total_questions), 0))
                     from public.quiz_attempts qa where qa.student_id = p.id and qa.completed_at is not null)
    ) order by s.last_read_at desc nulls last, p.created_at desc), '[]'::jsonb)
    from public.profiles p
    left join lateral (
      select max(read_at) as last_read_at, sum(words) as words, sum(active_ms) as active_ms,
             round(sum(measured_words) filter (where is_valid)
                   / nullif(sum(measured_ms) filter (where is_valid) / 60000.0, 0)) as wpm
        from public.page_reads r where r.student_id = p.id
    ) s on true
    where p.role = 'student'
  );
end $$;

create or replace function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return jsonb_build_object(
    'students', (select count(*) from public.profiles where role = 'student'),
    'books_published', (select count(*) from public.books where status = 'published'),
    'books_draft', (select count(*) from public.books where status = 'draft'),
    'active_students_7d', (select count(distinct student_id) from public.page_reads where read_at > now() - interval '7 days'),
    'pages_read_7d', (select count(*) from public.page_reads where read_at > now() - interval '7 days'),
    'words_read_7d', (select coalesce(sum(words), 0) from public.page_reads where read_at > now() - interval '7 days'),
    'quiz_attempts_7d', (select count(*) from public.quiz_attempts where completed_at > now() - interval '7 days')
  );
end $$;

-- Reorder helpers: positions are rewritten in one transaction.
create or replace function public.reorder_chapters(p_book_id uuid, p_chapter_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  if (select count(*) from public.chapters where book_id = p_book_id) <> coalesce(array_length(p_chapter_ids, 1), 0)
     or (select count(distinct x) from unnest(p_chapter_ids) as t(x)) <> array_length(p_chapter_ids, 1)
     or exists (select 1 from unnest(p_chapter_ids) as t(x)
                 where not exists (select 1 from public.chapters c where c.id = t.x and c.book_id = p_book_id)) then
    raise exception 'The list must contain every chapter of the book exactly once' using errcode = '22023';
  end if;
  update public.chapters c set position = o.ord
    from unnest(p_chapter_ids) with ordinality as o(id, ord)
   where c.id = o.id;
end $$;

create or replace function public.reorder_pages(p_chapter_id uuid, p_page_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  if (select count(*) from public.pages where chapter_id = p_chapter_id) <> coalesce(array_length(p_page_ids, 1), 0)
     or (select count(distinct x) from unnest(p_page_ids) as t(x)) <> array_length(p_page_ids, 1)
     or exists (select 1 from unnest(p_page_ids) as t(x)
                 where not exists (select 1 from public.pages p where p.id = t.x and p.chapter_id = p_chapter_id)) then
    raise exception 'The list must contain every page of the chapter exactly once' using errcode = '22023';
  end if;
  update public.pages p set position = o.ord
    from unnest(p_page_ids) with ordinality as o(id, ord)
   where p.id = o.id;
end $$;

create or replace function public.reorder_questions(p_quiz_id uuid, p_question_ids uuid[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  if (select count(*) from public.quiz_questions where quiz_id = p_quiz_id) <> coalesce(array_length(p_question_ids, 1), 0)
     or (select count(distinct x) from unnest(p_question_ids) as t(x)) <> array_length(p_question_ids, 1)
     or exists (select 1 from unnest(p_question_ids) as t(x)
                 where not exists (select 1 from public.quiz_questions q where q.id = t.x and q.quiz_id = p_quiz_id)) then
    raise exception 'The list must contain every question of the quiz exactly once' using errcode = '22023';
  end if;
  update public.quiz_questions q set position = o.ord
    from unnest(p_question_ids) with ordinality as o(id, ord)
   where q.id = o.id;
end $$;

-- Creates or replaces a question with its options and correct answer, atomically.
create or replace function public.save_question(
  p_quiz_id       uuid,
  p_question_id   uuid,      -- null to create
  p_prompt        text,
  p_page_id       uuid,      -- null = end of book
  p_options       text[],
  p_correct_index integer    -- 0-based index into p_options
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id      uuid;
  v_options text[];
  v_opt_id  uuid;
  i         integer;
begin
  perform public._require_admin();

  select coalesce(array_agg(btrim(o) order by ord), '{}') into v_options
    from unnest(p_options) with ordinality as t(o, ord)
   where btrim(coalesce(o, '')) <> '';
  if array_length(v_options, 1) is null or array_length(v_options, 1) < 2 or array_length(v_options, 1) > 6 then
    raise exception 'A question needs between 2 and 6 options' using errcode = '22023';
  end if;
  if p_correct_index is null or p_correct_index < 0 or p_correct_index >= array_length(v_options, 1) then
    raise exception 'Choose the correct answer' using errcode = '22023';
  end if;
  if (select count(distinct lower(o)) from unnest(v_options) o) < array_length(v_options, 1) then
    raise exception 'Options must be different from each other' using errcode = '22023';
  end if;

  if p_question_id is null then
    insert into public.quiz_questions (quiz_id, prompt, page_id, position)
    values (p_quiz_id, p_prompt, p_page_id, null)
    returning id into v_id;
  else
    update public.quiz_questions set prompt = p_prompt, page_id = p_page_id
     where id = p_question_id and quiz_id = p_quiz_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Question not found' using errcode = 'P0002';
    end if;
    delete from public.quiz_options where question_id = v_id;  -- key goes with it (cascade)
  end if;

  for i in 1 .. array_length(v_options, 1) loop
    insert into public.quiz_options (question_id, position, text)
    values (v_id, i, v_options[i])
    returning id into v_opt_id;
    if i - 1 = p_correct_index then
      insert into public.quiz_answer_keys (question_id, option_id) values (v_id, v_opt_id);
    end if;
  end loop;

  return v_id;
end $$;
