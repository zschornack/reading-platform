-- ============================================================================
-- Reading Platform — quizzes anywhere in the book, pages inside chapters
-- ----------------------------------------------------------------------------
-- Run after 0001–0011. Safe to run again.
--
--   * A chapter has one or more pages again (0006 made it one block of text).
--   * A book has any number of quizzes. Each quiz is a group of questions with
--     its own place in the book:
--       place = 'page'     after a page        (page_id, chapter_id set)
--       place = 'chapter'  at a chapter's end  (chapter_id set)
--       place = 'book'     at the book's end   (neither set)
--     Several quizzes in the same place are shown in `position` order.
--   * The "published" status is per quiz (the admin calls it "Visible").
--   * Existing data: every question placed "after chapter N" goes into a quiz at
--     the end of chapter N; end-of-book questions go into a quiz at the end of
--     the book. Published quizzes stay published. Answers, attempts and
--     statistics are untouched.
--   * A quiz attempt now covers the whole book (every question of its visible
--     quizzes); quiz_attempts.quiz_id is no longer set.
--   * New admin functions save a whole quiz, the whole structure of a book
--     (order of chapters, pages and quizzes), split / merge / delete pages and
--     import a book from pasted text, each in one transaction.
--   * Streak (0011 rule, unchanged in spirit): a chapter counts when its last
--     page is read and, if it has questions, more than half of them are right.
--     Questions after a page or at a chapter's end belong to that chapter;
--     end-of-book questions belong to the last chapter.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Quizzes get a place
-- ---------------------------------------------------------------------------
alter table public.quizzes drop constraint if exists quizzes_book_id_key;
alter table public.quizzes add column if not exists place text not null default 'book';
alter table public.quizzes add column if not exists chapter_id uuid references public.chapters (id) on delete cascade;
alter table public.quizzes add column if not exists page_id uuid references public.pages (id) on delete cascade;
alter table public.quizzes add column if not exists position integer;
update public.quizzes set position = 1 where position is null;
alter table public.quizzes alter column position set not null;
alter table public.quizzes alter column title set default '';

alter table public.quizzes drop constraint if exists quizzes_place_check;
alter table public.quizzes add constraint quizzes_place_check check (
  (place = 'book'    and chapter_id is null     and page_id is null) or
  (place = 'chapter' and chapter_id is not null and page_id is null) or
  (place = 'page'    and chapter_id is not null and page_id is not null));

create index if not exists quizzes_book_idx on public.quizzes (book_id, place, position);
create index if not exists quizzes_chapter_idx on public.quizzes (chapter_id);
create index if not exists quizzes_page_idx on public.quizzes (page_id);

-- Placement is normalized and checked; a quiz without a position goes last in
-- its place; publishing still needs complete questions (as in 0001).
create or replace function public.quizzes_before_write() returns trigger
language plpgsql as $$
declare
  v_book uuid;
  v_ch   uuid;
begin
  new.title := btrim(coalesce(new.title, ''));
  if char_length(new.title) > 200 then
    raise exception 'The quiz title is too long' using errcode = '22023';
  end if;
  if new.place = 'page' then
    select chapter_id, book_id into v_ch, v_book from public.pages where id = new.page_id;
    if v_ch is null then
      raise exception 'Page not found' using errcode = 'P0002';
    end if;
    new.chapter_id := v_ch;
  elsif new.place = 'chapter' then
    new.page_id := null;
    select book_id into v_book from public.chapters where id = new.chapter_id;
    if v_book is null then
      raise exception 'Chapter not found' using errcode = 'P0002';
    end if;
  elsif new.place = 'book' then
    new.page_id := null;
    new.chapter_id := null;
    v_book := new.book_id;
  else
    raise exception 'Unknown quiz place' using errcode = '22023';
  end if;
  if v_book <> new.book_id then
    raise exception 'The quiz must be placed in its own book' using errcode = 'P0001';
  end if;

  if new.position is null then
    select coalesce(max(z.position), 0) + 1 into new.position
      from public.quizzes z
     where z.book_id = new.book_id and z.place = new.place
       and z.chapter_id is not distinct from new.chapter_id
       and z.page_id is not distinct from new.page_id
       and z.id <> new.id;
  end if;

  if new.status = 'published' and (tg_op = 'INSERT' or old.status <> 'published') then
    if not exists (select 1 from public.quiz_questions where quiz_id = new.id) then
      raise exception 'Add at least one question before publishing the quiz' using errcode = 'P0001';
    end if;
    if exists (
      select 1 from public.quiz_questions q
       where q.quiz_id = new.id
         and ((select count(*) from public.quiz_options o where o.question_id = q.id) < 2
              or not exists (select 1 from public.quiz_answer_keys k where k.question_id = q.id))) then
      raise exception 'Every question needs at least two options and a correct answer' using errcode = 'P0001';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Move existing questions into quizzes by place (only while the old
--    quiz_questions.page_id column exists, so running this again is a no-op)
-- ---------------------------------------------------------------------------
do $$
declare
  z      record;
  g      record;
  v_n    integer;
  v_new  uuid;
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'quiz_questions' and column_name = 'page_id') then
    return;
  end if;

  for z in select * from public.quizzes order by created_at loop
    v_n := 0;
    -- one group per chapter (questions after that chapter's text), then the
    -- end-of-book group; chapters in reading order
    for g in
      select p.chapter_id
        from public.quiz_questions q
        left join public.pages p on p.id = q.page_id
        left join public.chapters c on c.id = p.chapter_id
       where q.quiz_id = z.id
       group by p.chapter_id, c.position
       order by c.position nulls last
    loop
      v_n := v_n + 1;
      if v_n = 1 then
        v_new := z.id;
        update public.quizzes
           set place = case when g.chapter_id is null then 'book' else 'chapter' end,
               chapter_id = g.chapter_id, page_id = null, position = 1, title = ''
         where id = z.id;
      else
        insert into public.quizzes (book_id, place, chapter_id, title, status, position)
        values (z.book_id, case when g.chapter_id is null then 'book' else 'chapter' end, g.chapter_id, '', 'draft', 1)
        returning id into v_new;
        update public.quiz_questions q set quiz_id = v_new
         where q.quiz_id = z.id
           and (select p.chapter_id from public.pages p where p.id = q.page_id) is not distinct from g.chapter_id;
        if z.status = 'published' then
          begin
            update public.quizzes set status = 'published' where id = v_new;
          exception when others then
            null;  -- an incomplete question keeps this part hidden; the admin sees it as a draft
          end;
        end if;
      end if;
    end loop;
    if v_n = 0 then
      delete from public.quizzes where id = z.id;   -- a quiz with no questions has no place
    end if;
  end loop;
end $$;

-- Questions no longer carry a place; the quiz does.
create or replace function public.quiz_questions_before_write() returns trigger
language plpgsql as $$
begin
  select book_id into new.book_id from public.quizzes where id = new.quiz_id;
  if tg_op = 'INSERT' and new.position is null then
    select coalesce(max(position), 0) + 1 into new.position from public.quiz_questions where quiz_id = new.quiz_id;
  end if;
  new.prompt := btrim(new.prompt);
  new.updated_at := now();
  return new;
end $$;

drop function if exists public.save_question(uuid, uuid, text, uuid, text[], integer);
alter table public.quiz_questions drop column if exists page_id;

-- ---------------------------------------------------------------------------
-- 3. Attempts cover every visible question of the book
-- ---------------------------------------------------------------------------
create or replace function public._book_questions(p_book uuid)
returns setof uuid
language sql stable security definer set search_path = public as $$
  select q.id from public.quiz_questions q join public.quizzes z on z.id = q.quiz_id
   where z.book_id = p_book and z.status = 'published';
$$;
revoke execute on function public._book_questions(uuid) from public, anon, authenticated;

create or replace function public.start_quiz_attempt(p_book_id uuid, p_kind text default 'reading')
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  uid     uuid := public._require_user();
  v_title text;
  v_prog  public.book_progress;
  v_total integer;
  v_id    uuid;
begin
  if p_kind not in ('reading', 'retake') then
    raise exception 'Unknown attempt type' using errcode = '22023';
  end if;

  select b.title into v_title from public.books b where b.id = p_book_id and b.status = 'published';
  select count(*) into v_total from public._book_questions(p_book_id);
  if v_title is null or v_total = 0 then
    raise exception 'This quiz is not available' using errcode = 'P0002';
  end if;

  insert into public.book_progress (student_id, book_id) values (uid, p_book_id)
  on conflict do nothing;
  select * into v_prog from public.book_progress where student_id = uid and book_id = p_book_id;

  if p_kind = 'reading' then
    select id into v_id from public.quiz_attempts
     where student_id = uid and book_id = p_book_id and kind = 'reading' and pass_no = v_prog.pass_no;
  else
    if v_prog.times_completed = 0 then
      raise exception 'Finish the book before retaking the quiz' using errcode = 'P0001';
    end if;
    select id into v_id from public.quiz_attempts
     where student_id = uid and book_id = p_book_id and kind = 'retake' and completed_at is null;
  end if;
  if v_id is not null then return v_id; end if;

  insert into public.quiz_attempts (student_id, book_id, quiz_id, book_title, kind, pass_no, total_questions)
  values (uid, p_book_id, null, v_title, p_kind, v_prog.pass_no, v_total)
  on conflict do nothing
  returning id into v_id;

  if v_id is null then  -- lost a race with a concurrent call: return the winner
    select id into v_id from public.quiz_attempts
     where student_id = uid and book_id = p_book_id and kind = p_kind
       and case when p_kind = 'reading' then pass_no = v_prog.pass_no else completed_at is null end;
  end if;
  return v_id;
end $$;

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

  -- A reading attempt covers the questions the book has now; a retake keeps
  -- the number of questions it started with.
  v_total := v_attempt.total_questions;
  if v_attempt.kind = 'reading' then
    v_total := greatest(v_total, (select count(*)::int from public._book_questions(v_attempt.book_id)));
  end if;
  if v_attempt.completed_at is not null and (v_attempt.kind <> 'reading' or v_attempt.answered_count >= v_total) then
    raise exception 'This attempt is already finished' using errcode = 'P0001';
  end if;

  select q.id, q.prompt into v_question from public.quiz_questions q
   where q.id = p_question_id and q.id in (select public._book_questions(v_attempt.book_id));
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
-- 4. Streak: chapters with pages and quizzes
-- ---------------------------------------------------------------------------
drop function if exists public._question_chapters(uuid);
create function public._question_chapters(p_book uuid)
returns table (question_id uuid, chapter_id uuid)
language sql stable security definer set search_path = public as $$
  with last_chapter as (
    select c.id from public.chapters c
     where c.book_id = p_book and exists (select 1 from public.pages p where p.chapter_id = c.id)
     order by c.position desc limit 1
  )
  select q.id, coalesce(z.chapter_id, (select id from last_chapter))
    from public.quiz_questions q join public.quizzes z on z.id = q.quiz_id
   where z.book_id = p_book and z.status = 'published';
$$;

create or replace function public._qualified_days(p_student uuid)
returns table (day date)
language sql stable security definer set search_path = public as $$
  with tz as (
    select coalesce((select timezone from public.profiles where id = p_student), 'UTC') as tz
  ),
  -- chapters with no questions: reading their last page is enough
  plain as (
    select r.local_date as day
      from public.page_reads r
      join public.pages p on p.id = r.page_id
     where r.student_id = p_student
       and not exists (select 1 from public.pages p2 where p2.chapter_id = p.chapter_id and p2.position > p.position)
       and not exists (select 1 from public._question_chapters(p.book_id) qc where qc.chapter_id = p.chapter_id)
  ),
  -- chapters with questions: more than half right in the reading attempt
  per_chapter as (
    select a.id as attempt_id, a.book_id, qc.chapter_id,
           count(*) filter (where ans.is_correct) as correct,
           max(ans.answered_at) as done_at
      from public.quiz_attempts a
      join public.quiz_answers ans on ans.attempt_id = a.id
      join lateral public._question_chapters(a.book_id) qc on qc.question_id = ans.question_id
     where a.student_id = p_student and a.kind = 'reading'
     group by a.id, a.book_id, qc.chapter_id
  ),
  quizzed as (
    select (pc.done_at at time zone (select tz from tz))::date as day
      from per_chapter pc
     where pc.correct * 2 > (select count(*) from public._question_chapters(pc.book_id) qc where qc.chapter_id = pc.chapter_id)
  )
  select day from plain union select day from quizzed;
$$;

revoke execute on function public._question_chapters(uuid) from public, anon, authenticated;
revoke execute on function public._qualified_days(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Admin: chapters and pages
-- ---------------------------------------------------------------------------
-- Create a chapter with its first page, or rename one (p_content is then ignored).
create or replace function public.admin_save_chapter(
  p_book_id    uuid,
  p_chapter_id uuid,
  p_title      text,
  p_content    text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  perform public._require_admin();
  if char_length(coalesce(p_title, '')) > 200 then
    raise exception 'The title is too long' using errcode = '22023';
  end if;
  if p_chapter_id is null then
    if coalesce(p_content, '') !~ '[^[:space:]]' then
      raise exception 'Write the text of the first page' using errcode = '22023';
    end if;
    insert into public.chapters (book_id, title) values (p_book_id, btrim(coalesce(p_title, '')))
    returning id into v_id;
    insert into public.pages (chapter_id, content) values (v_id, p_content);
  else
    update public.chapters set title = btrim(coalesce(p_title, ''))
     where id = p_chapter_id and book_id = p_book_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Chapter not found' using errcode = 'P0002';
    end if;
  end if;
  return v_id;
end $$;

-- Add a page at the end of a chapter (the admin then places it with
-- admin_save_structure).
create or replace function public.admin_add_page(p_chapter_id uuid, p_content text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  perform public._require_admin();
  if coalesce(p_content, '') !~ '[^[:space:]]' then
    raise exception 'Write the page text' using errcode = '22023';
  end if;
  if not exists (select 1 from public.chapters where id = p_chapter_id) then
    raise exception 'Chapter not found' using errcode = 'P0002';
  end if;
  insert into public.pages (chapter_id, content) values (p_chapter_id, p_content) returning id into v_id;
  return v_id;
end $$;

-- Split a page in two: the second part becomes a new page right after it.
-- Quizzes that were after the page stay after the end of its text, so they
-- move to the new page.
create or replace function public.admin_split_page(p_page_id uuid, p_first text, p_second text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_page public.pages;
  v_id   uuid;
begin
  perform public._require_admin();
  if coalesce(p_first, '') !~ '[^[:space:]]' or coalesce(p_second, '') !~ '[^[:space:]]' then
    raise exception 'Both parts need some text' using errcode = '22023';
  end if;
  select * into v_page from public.pages where id = p_page_id for update;
  if not found then
    raise exception 'Page not found' using errcode = 'P0002';
  end if;
  update public.pages set content = p_first where id = p_page_id;
  update public.pages set position = position + 1
   where chapter_id = v_page.chapter_id and position > v_page.position;
  insert into public.pages (chapter_id, position, content)
  values (v_page.chapter_id, v_page.position + 1, p_second)
  returning id into v_id;
  update public.quizzes set page_id = v_id where place = 'page' and page_id = p_page_id;
  return v_id;
end $$;

-- Merge a page with the next one in its chapter. Quizzes of both pages end up
-- after the merged page, the first page's quizzes first.
create or replace function public.admin_merge_page(p_page_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_page public.pages;
  v_next public.pages;
  v_top  integer;
begin
  perform public._require_admin();
  select * into v_page from public.pages where id = p_page_id for update;
  if not found then
    raise exception 'Page not found' using errcode = 'P0002';
  end if;
  select * into v_next from public.pages
   where chapter_id = v_page.chapter_id and position > v_page.position
   order by position limit 1 for update;
  if not found then
    raise exception 'This is the last page of the chapter' using errcode = 'P0001';
  end if;
  update public.pages set content = btrim(v_page.content) || E'\n' || btrim(v_next.content) where id = p_page_id;
  select coalesce(max(position), 0) into v_top from public.quizzes where place = 'page' and page_id = p_page_id;
  update public.quizzes set page_id = p_page_id, position = position + v_top
   where place = 'page' and page_id = v_next.id;
  delete from public.pages where id = v_next.id;
end $$;

-- Delete a page. Its quizzes move to the previous page (the next one when it
-- was the first page). The last page of a chapter can't be deleted.
create or replace function public.admin_delete_page(p_page_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_page   public.pages;
  v_target uuid;
  v_top    integer;
begin
  perform public._require_admin();
  select * into v_page from public.pages where id = p_page_id for update;
  if not found then
    raise exception 'Page not found' using errcode = 'P0002';
  end if;
  select id into v_target from public.pages
   where chapter_id = v_page.chapter_id and position < v_page.position order by position desc limit 1;
  if v_target is null then
    select id into v_target from public.pages
     where chapter_id = v_page.chapter_id and position > v_page.position order by position limit 1;
  end if;
  if v_target is null then
    raise exception 'A chapter needs at least one page. Delete the chapter instead.' using errcode = 'P0001';
  end if;
  select coalesce(max(position), 0) into v_top from public.quizzes where place = 'page' and page_id = v_target;
  update public.quizzes set page_id = v_target, position = position + v_top
   where place = 'page' and page_id = p_page_id;
  delete from public.pages where id = p_page_id;
end $$;

-- ---------------------------------------------------------------------------
-- 6. Admin: the whole order of a book in one call
-- ---------------------------------------------------------------------------
-- p_layout = {"chapters": [{"id", "pages": [{"id", "quizzes": [quiz ids]}],
--                           "end": [quiz ids]}],
--             "end": [quiz ids]}
-- It must list every chapter, page and quiz of the book exactly once, and every
-- chapter needs at least one page.
create or replace function public.admin_save_structure(p_book_id uuid, p_layout jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_bad boolean;
begin
  perform public._require_admin();
  if not exists (select 1 from public.books where id = p_book_id) then
    raise exception 'Book not found' using errcode = 'P0002';
  end if;

  create temp table _lay_ch (id uuid, pos int) on commit drop;
  create temp table _lay_pg (id uuid, chapter_id uuid, pos int) on commit drop;
  create temp table _lay_qz (id uuid, place text, chapter_id uuid, page_id uuid, pos int) on commit drop;

  insert into _lay_ch
  select (c.v ->> 'id')::uuid, c.i
    from jsonb_array_elements(coalesce(p_layout -> 'chapters', '[]')) with ordinality c(v, i);
  insert into _lay_pg
  select (p.v ->> 'id')::uuid, (c.v ->> 'id')::uuid, p.i
    from jsonb_array_elements(coalesce(p_layout -> 'chapters', '[]')) with ordinality c(v, i),
         jsonb_array_elements(coalesce(c.v -> 'pages', '[]')) with ordinality p(v, i);
  insert into _lay_qz
  select (z.v #>> '{}')::uuid, 'page', (c.v ->> 'id')::uuid, (p.v ->> 'id')::uuid, z.i
    from jsonb_array_elements(coalesce(p_layout -> 'chapters', '[]')) c(v),
         jsonb_array_elements(coalesce(c.v -> 'pages', '[]')) p(v),
         jsonb_array_elements(coalesce(p.v -> 'quizzes', '[]')) with ordinality z(v, i);
  insert into _lay_qz
  select (z.v #>> '{}')::uuid, 'chapter', (c.v ->> 'id')::uuid, null, z.i
    from jsonb_array_elements(coalesce(p_layout -> 'chapters', '[]')) c(v),
         jsonb_array_elements(coalesce(c.v -> 'end', '[]')) with ordinality z(v, i);
  insert into _lay_qz
  select (z.v #>> '{}')::uuid, 'book', null, null, z.i
    from jsonb_array_elements(coalesce(p_layout -> 'end', '[]')) with ordinality z(v, i);

  -- every item exactly once, nothing from another book, nothing missing
  select (select count(*) from _lay_ch) <> (select count(distinct id) from _lay_ch)
      or (select count(*) from _lay_pg) <> (select count(distinct id) from _lay_pg)
      or (select count(*) from _lay_qz) <> (select count(distinct id) from _lay_qz)
      or exists (select 1 from _lay_ch l where not exists (select 1 from public.chapters c where c.id = l.id and c.book_id = p_book_id))
      or exists (select 1 from _lay_pg l where not exists (select 1 from public.pages p where p.id = l.id and p.book_id = p_book_id))
      or exists (select 1 from _lay_qz l where not exists (select 1 from public.quizzes z where z.id = l.id and z.book_id = p_book_id))
      or (select count(*) from public.chapters where book_id = p_book_id) <> (select count(*) from _lay_ch)
      or (select count(*) from public.pages where book_id = p_book_id) <> (select count(*) from _lay_pg)
      or (select count(*) from public.quizzes where book_id = p_book_id) <> (select count(*) from _lay_qz)
    into v_bad;
  if v_bad then
    raise exception 'The book changed in another window. Reload the page and try again.' using errcode = 'P0001';
  end if;
  if exists (select 1 from _lay_ch c where not exists (select 1 from _lay_pg p where p.chapter_id = c.id)) then
    raise exception 'A chapter needs at least one page' using errcode = 'P0001';
  end if;

  update public.chapters c set position = l.pos from _lay_ch l where c.id = l.id;
  -- negative first so the pages trigger never mistakes a move for "same place"
  update public.pages p set chapter_id = l.chapter_id, position = -l.pos from _lay_pg l where p.id = l.id;
  update public.pages p set position = l.pos from _lay_pg l where p.id = l.id;
  update public.quizzes z set place = l.place, chapter_id = l.chapter_id, page_id = l.page_id, position = l.pos
    from _lay_qz l where z.id = l.id;

  drop table _lay_ch;
  drop table _lay_pg;
  drop table _lay_qz;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Admin: save a whole quiz
-- ---------------------------------------------------------------------------
-- p_data = {"place", "chapter_id", "page_id", "title", "status",
--           "questions": [{"id"?, "prompt", "options": [text, …], "correct": index|null}]}
-- Every key is optional when updating. Questions are saved in the order given;
-- questions not listed are deleted. A visible ('published') quiz must stay
-- complete: every question has 2+ options and a correct answer.
create or replace function public.admin_save_quiz(p_book_id uuid, p_quiz_id uuid, p_data jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_quiz    public.quizzes;
  v_id      uuid;
  v_place   text;
  v_chapter uuid;
  v_page    uuid;
  v_q       jsonb;
  v_i       bigint;
  v_qid     uuid;
  v_keep    uuid[] := '{}';
  v_opts    text[];
  v_n       integer;
  v_correct integer;
  v_opt_id  uuid;
  v_status  text;
begin
  perform public._require_admin();
  if p_data ? 'place' then
    v_place := p_data ->> 'place';
    v_chapter := nullif(p_data ->> 'chapter_id', '')::uuid;
    v_page := nullif(p_data ->> 'page_id', '')::uuid;
  end if;

  if p_quiz_id is null then
    if not exists (select 1 from public.books where id = p_book_id) then
      raise exception 'Book not found' using errcode = 'P0002';
    end if;
    insert into public.quizzes (book_id, place, chapter_id, page_id, title, status)
    values (p_book_id, coalesce(v_place, 'book'), v_chapter, v_page, coalesce(p_data ->> 'title', ''), 'draft')
    returning id into v_id;
  else
    select * into v_quiz from public.quizzes where id = p_quiz_id and book_id = p_book_id for update;
    if not found then
      raise exception 'Quiz not found' using errcode = 'P0002';
    end if;
    v_id := v_quiz.id;
    if v_place is not null and (v_place <> v_quiz.place or v_chapter is distinct from v_quiz.chapter_id
                                or v_page is distinct from v_quiz.page_id) then
      update public.quizzes set place = v_place, chapter_id = v_chapter, page_id = v_page, position = null
       where id = v_id;
    end if;
    if p_data ? 'title' then
      update public.quizzes set title = coalesce(p_data ->> 'title', '') where id = v_id;
    end if;
  end if;

  if p_data ? 'questions' then
    if jsonb_array_length(p_data -> 'questions') > 100 then
      raise exception 'A quiz can have at most 100 questions' using errcode = '22023';
    end if;
    for v_q, v_i in select e, i from jsonb_array_elements(p_data -> 'questions') with ordinality t(e, i) loop
      if coalesce(v_q ->> 'prompt', '') !~ '[^[:space:]]' then
        raise exception 'Write the question' using errcode = '22023';
      end if;
      v_opts := array(select btrim(x) from jsonb_array_elements_text(coalesce(v_q -> 'options', '[]')) x);
      v_n := coalesce(array_length(v_opts, 1), 0);
      if v_n > 6 then
        raise exception 'A question can have at most 6 answers' using errcode = '22023';
      end if;
      if exists (select 1 from unnest(v_opts) x where x = '') then
        raise exception 'Answers can''t be empty' using errcode = '22023';
      end if;

      v_qid := nullif(v_q ->> 'id', '')::uuid;
      if v_qid is not null and exists (select 1 from public.quiz_questions where id = v_qid and quiz_id = v_id) then
        update public.quiz_questions set prompt = v_q ->> 'prompt', position = v_i where id = v_qid;
      else
        insert into public.quiz_questions (quiz_id, prompt, position) values (v_id, v_q ->> 'prompt', v_i)
        returning id into v_qid;
      end if;
      v_keep := v_keep || v_qid;

      -- options are matched by position so their ids (and past answers) stay
      delete from public.quiz_options where question_id = v_qid and position > v_n;
      for i in 1 .. v_n loop
        update public.quiz_options set text = v_opts[i] where question_id = v_qid and position = i;
        if not found then
          insert into public.quiz_options (question_id, position, text) values (v_qid, i, v_opts[i]);
        end if;
      end loop;

      delete from public.quiz_answer_keys where question_id = v_qid;
      v_correct := nullif(v_q ->> 'correct', '')::integer;
      if v_correct is not null and v_correct >= 0 and v_correct < v_n then
        select id into v_opt_id from public.quiz_options where question_id = v_qid and position = v_correct + 1;
        insert into public.quiz_answer_keys (question_id, option_id) values (v_qid, v_opt_id);
      end if;
    end loop;
    delete from public.quiz_questions where quiz_id = v_id and not (id = any (v_keep));
  end if;

  if p_data ? 'status' then
    v_status := p_data ->> 'status';
    if v_status not in ('draft', 'published') then
      raise exception 'Unknown status' using errcode = '22023';
    end if;
    update public.quizzes set status = v_status where id = v_id;
  end if;

  -- a visible quiz must stay complete
  if (select status from public.quizzes where id = v_id) = 'published' then
    if not exists (select 1 from public.quiz_questions where quiz_id = v_id)
       or exists (select 1 from public.quiz_questions q where q.quiz_id = v_id
                    and ((select count(*) from public.quiz_options o where o.question_id = q.id) < 2
                         or not exists (select 1 from public.quiz_answer_keys k where k.question_id = q.id))) then
      raise exception 'Every question needs at least two answers and a correct one while the quiz is visible' using errcode = 'P0001';
    end if;
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Admin: import a book (or more chapters) from pasted text, already parsed
-- ---------------------------------------------------------------------------
-- p_book_id null → a new draft book from p_data.book = {"title", "language"}.
-- p_data.chapters = [{"title", "pages": [{"content", "quizzes": [Q]}], "end": [Q]}]
-- p_data.end      = [Q]  (end of the book)
-- Q = {"title", "questions": [{"prompt", "options": [text], "correct": index|null}]}
-- Chapters are added after the existing ones. A quiz is visible when every
-- question is complete, otherwise it is saved hidden.
create or replace function public.admin_import(p_book_id uuid, p_data jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_book uuid := p_book_id;
  v_ch   jsonb;
  v_pg   jsonb;
  v_qz   jsonb;
  v_chid uuid;
  v_pgid uuid;
  v_lang text;
begin
  perform public._require_admin();
  if v_book is null then
    v_lang := coalesce(p_data #>> '{book,language}', 'en');
    if v_lang not in ('en', 'pt') then v_lang := 'en'; end if;
    insert into public.books (title, language) values (coalesce(p_data #>> '{book,title}', ''), v_lang)
    returning id into v_book;
  elsif not exists (select 1 from public.books where id = v_book) then
    raise exception 'Book not found' using errcode = 'P0002';
  end if;
  if jsonb_array_length(coalesce(p_data -> 'chapters', '[]')) = 0 and jsonb_array_length(coalesce(p_data -> 'end', '[]')) = 0 then
    raise exception 'Nothing to import' using errcode = '22023';
  end if;

  for v_ch in select e from jsonb_array_elements(coalesce(p_data -> 'chapters', '[]')) e loop
    if jsonb_array_length(coalesce(v_ch -> 'pages', '[]')) = 0 then
      raise exception 'Every chapter needs at least one page' using errcode = '22023';
    end if;
    insert into public.chapters (book_id, title) values (v_book, left(btrim(coalesce(v_ch ->> 'title', '')), 200))
    returning id into v_chid;
    for v_pg in select e from jsonb_array_elements(v_ch -> 'pages') e loop
      if coalesce(v_pg ->> 'content', '') !~ '[^[:space:]]' then
        raise exception 'A page has no text' using errcode = '22023';
      end if;
      insert into public.pages (chapter_id, content) values (v_chid, v_pg ->> 'content') returning id into v_pgid;
      for v_qz in select e from jsonb_array_elements(coalesce(v_pg -> 'quizzes', '[]')) e loop
        perform public._import_quiz(v_book, 'page', v_chid, v_pgid, v_qz);
      end loop;
    end loop;
    for v_qz in select e from jsonb_array_elements(coalesce(v_ch -> 'end', '[]')) e loop
      perform public._import_quiz(v_book, 'chapter', v_chid, null, v_qz);
    end loop;
  end loop;
  for v_qz in select e from jsonb_array_elements(coalesce(p_data -> 'end', '[]')) e loop
    perform public._import_quiz(v_book, 'book', null, null, v_qz);
  end loop;
  return v_book;
end $$;

create or replace function public._import_quiz(p_book uuid, p_place text, p_chapter uuid, p_page uuid, p_quiz jsonb)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_complete boolean;
begin
  select jsonb_array_length(coalesce(p_quiz -> 'questions', '[]')) > 0
     and not exists (
       select 1 from jsonb_array_elements(coalesce(p_quiz -> 'questions', '[]')) q
        where jsonb_array_length(coalesce(q -> 'options', '[]')) < 2
           or nullif(q ->> 'correct', '') is null
           or (q ->> 'correct')::int not between 0 and jsonb_array_length(q -> 'options') - 1)
    into v_complete;
  return public.admin_save_quiz(p_book, null, jsonb_build_object(
    'place', p_place, 'chapter_id', p_chapter, 'page_id', p_page,
    'title', coalesce(p_quiz ->> 'title', ''),
    'questions', coalesce(p_quiz -> 'questions', '[]'),
    'status', case when v_complete then 'published' else 'draft' end));
end $$;

revoke execute on function public._import_quiz(uuid, text, uuid, uuid, jsonb) from public, anon, authenticated;

revoke execute on function
  public.admin_save_chapter(uuid, uuid, text, text),
  public.admin_add_page(uuid, text),
  public.admin_split_page(uuid, text, text),
  public.admin_merge_page(uuid),
  public.admin_delete_page(uuid),
  public.admin_save_structure(uuid, jsonb),
  public.admin_save_quiz(uuid, uuid, jsonb),
  public.admin_import(uuid, jsonb)
from public, anon;
grant execute on function
  public.admin_save_chapter(uuid, uuid, text, text),
  public.admin_add_page(uuid, text),
  public.admin_split_page(uuid, text, text),
  public.admin_merge_page(uuid),
  public.admin_delete_page(uuid),
  public.admin_save_structure(uuid, jsonb),
  public.admin_save_quiz(uuid, uuid, jsonb),
  public.admin_import(uuid, jsonb)
to authenticated;
