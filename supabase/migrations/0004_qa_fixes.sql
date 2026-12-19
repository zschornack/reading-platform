-- ============================================================================
-- Reading Platform — fixes from the pre-launch QA pass
-- ----------------------------------------------------------------------------
-- Run after 0001–0003 (safe on a fresh project and on one that already ran them).
--
--   1. "Books finished" survives deleting a book (book_progress is kept, as the
--      admin dashboard promises: "Students' reading history and statistics are
--      kept").
--   2. A question added to a published quiz while a student is mid-book no
--      longer blocks the reader ("This attempt is already finished").
--   3. save_question keeps option ids when a question is edited, so a student
--      who has the question on screen can still answer it.
--   4. Two simultaneous "retake quiz" calls can't create two open retakes.
--   5. Page text made only of line breaks/tabs is refused, and surrounding
--      line breaks are trimmed (btrim() alone only strips spaces).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. book_progress outlives its book
-- ---------------------------------------------------------------------------
alter table public.book_progress add column if not exists id bigint generated always as identity;
alter table public.book_progress drop constraint if exists book_progress_pkey;
alter table public.book_progress add constraint book_progress_pkey primary key (id);
alter table public.book_progress alter column book_id drop not null;
alter table public.book_progress drop constraint if exists book_progress_student_book_key;
alter table public.book_progress add constraint book_progress_student_book_key unique (student_id, book_id);
alter table public.book_progress drop constraint if exists book_progress_book_id_fkey;
alter table public.book_progress add constraint book_progress_book_id_fkey
  foreign key (book_id) references public.books (id) on delete set null;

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
   where bp.student_id = auth.uid() and bp.book_id is not null;
$$;

-- ---------------------------------------------------------------------------
-- 2. Reading attempts follow the quiz as it is now
-- ---------------------------------------------------------------------------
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
  v_total    integer;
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

  -- A reading attempt covers the questions the quiz has now: one added after
  -- the attempt started (or after it was complete) is still answerable.
  -- A retake keeps the set of questions it started with.
  v_total := v_attempt.total_questions;
  if v_attempt.kind = 'reading' then
    v_total := greatest(v_total, (select count(*)::int from public.quiz_questions where quiz_id = v_attempt.quiz_id));
  end if;
  if v_attempt.completed_at is not null and (v_attempt.kind <> 'reading' or v_attempt.answered_count >= v_total) then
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
    raise exception 'This question was just changed. Reload the page to see the new version.' using errcode = '22023';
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
     set answered_count  = answered_count + 1,
         correct_count   = correct_count + case when v_answer.is_correct then 1 else 0 end,
         total_questions = greatest(v_total, answered_count + 1),
         completed_at    = case when answered_count + 1 >= greatest(v_total, answered_count + 1)
                                then coalesce(completed_at, now()) else completed_at end
   where id = p_attempt_id
  returning * into v_attempt;

  return jsonb_build_object(
    'is_correct', v_answer.is_correct, 'correct_option_id', v_answer.correct_option_id,
    'selected_option_id', p_option_id, 'already_answered', false,
    'answered', v_attempt.answered_count, 'correct', v_attempt.correct_count,
    'total', v_attempt.total_questions, 'completed', v_attempt.completed_at is not null);
end $$;

-- ---------------------------------------------------------------------------
-- 3. save_question edits options in place
-- ---------------------------------------------------------------------------
create or replace function public.save_question(
  p_quiz_id       uuid,
  p_question_id   uuid,      -- null to create
  p_prompt        text,
  p_page_id       uuid,      -- null = end of book
  p_options       text[],
  p_correct_index integer    -- 0-based index among the non-blank options (as before)
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id      uuid;
  v_options text[];
  v_correct integer;          -- 1-based index into v_options
  v_opt_id  uuid;
  n         integer;
  i         integer;
begin
  perform public._require_admin();

  select coalesce(array_agg(btrim(o) order by ord), '{}') into v_options
    from unnest(p_options) with ordinality as t(o, ord)
   where btrim(coalesce(o, '')) <> '';
  n := coalesce(array_length(v_options, 1), 0);
  if n < 2 or n > 6 then
    raise exception 'A question needs between 2 and 6 options' using errcode = '22023';
  end if;
  if p_correct_index is null or p_correct_index < 0 or p_correct_index >= n then
    raise exception 'Choose the correct answer' using errcode = '22023';
  end if;
  v_correct := p_correct_index + 1;
  if (select count(distinct lower(o)) from unnest(v_options) o) < n then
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
    -- extra options go (their key with them, re-created below)
    delete from public.quiz_options where question_id = v_id and position > n;
  end if;

  for i in 1 .. n loop
    update public.quiz_options set text = v_options[i]
     where question_id = v_id and position = i
    returning id into v_opt_id;
    if v_opt_id is null then
      insert into public.quiz_options (question_id, position, text)
      values (v_id, i, v_options[i])
      returning id into v_opt_id;
    end if;
    if i = v_correct then
      insert into public.quiz_answer_keys (question_id, option_id) values (v_id, v_opt_id)
      on conflict (question_id) do update set option_id = excluded.option_id;
    end if;
    v_opt_id := null;
  end loop;

  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 4. At most one open retake per student and book
-- ---------------------------------------------------------------------------
-- close older duplicates left by the race, if any, so the index can be built
update public.quiz_attempts a set completed_at = now()
 where a.kind = 'retake' and a.completed_at is null
   and exists (select 1 from public.quiz_attempts b
                where b.student_id = a.student_id and b.book_id = a.book_id and b.kind = 'retake'
                  and b.completed_at is null and (b.started_at, b.id) > (a.started_at, a.id));

create unique index if not exists quiz_attempts_one_open_retake
  on public.quiz_attempts (student_id, book_id) where kind = 'retake' and completed_at is null;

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
  else
    if v_prog.times_completed = 0 then
      raise exception 'Finish the book before retaking the quiz' using errcode = 'P0001';
    end if;
    -- Reuse an unfinished retake instead of piling up empty attempts.
    select id into v_id from public.quiz_attempts
     where student_id = uid and book_id = p_book_id and kind = 'retake' and completed_at is null;
  end if;
  if v_id is not null then return v_id; end if;

  insert into public.quiz_attempts (student_id, book_id, quiz_id, book_title, kind, pass_no, total_questions)
  values (uid, p_book_id, v_quiz.id, v_quiz.title, p_kind, v_prog.pass_no, v_total)
  on conflict do nothing
  returning id into v_id;

  if v_id is null then  -- lost a race with a concurrent call: return the winner
    select id into v_id from public.quiz_attempts
     where student_id = uid and book_id = p_book_id and kind = p_kind
       and case when p_kind = 'reading' then pass_no = v_prog.pass_no else completed_at is null end;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Page text must contain something other than whitespace
-- ---------------------------------------------------------------------------
create or replace function public.pages_before_write() returns trigger
language plpgsql as $$
begin
  select book_id into new.book_id from public.chapters where id = new.chapter_id;
  if new.book_id is null then
    raise exception 'Chapter % does not exist', new.chapter_id using errcode = '23503';
  end if;
  new.content := btrim(new.content, E' \t\r\n\f\v');
  new.word_count := public.count_words(new.content);
  if tg_op = 'INSERT' and new.position is null then
    select coalesce(max(position), 0) + 1 into new.position from public.pages where chapter_id = new.chapter_id;
  elsif tg_op = 'UPDATE' and new.chapter_id <> old.chapter_id and new.position = old.position then
    select coalesce(max(position), 0) + 1 into new.position from public.pages where chapter_id = new.chapter_id;
  end if;
  new.updated_at := now();
  return new;
end $$;

alter table public.pages drop constraint if exists pages_content_not_blank;
alter table public.pages add constraint pages_content_not_blank check (content ~ '[^[:space:]]') not valid;

-- Re-apply the execute grants for the functions replaced above (create or
-- replace keeps them, this is only defence in depth for a partial re-run).
grant execute on function
  public.my_library_progress(),
  public.submit_quiz_answer(uuid, uuid, uuid),
  public.save_question(uuid, uuid, text, uuid, text[], integer),
  public.start_quiz_attempt(uuid, text)
to authenticated;
