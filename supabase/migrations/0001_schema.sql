-- ============================================================================
-- Reading Platform — database schema (Supabase / PostgreSQL 15+)
-- ----------------------------------------------------------------------------
-- Run once in the Supabase SQL editor (or `supabase db push`).
--
-- Security model
--   * Every table has Row Level Security enabled.
--   * Students can READ published content and their own statistics only.
--   * Students can never write statistics, progress or quiz answers directly:
--     those go through SECURITY DEFINER functions (record_page_read,
--     submit_quiz_answer, ...) that validate and sanitise every value.
--   * Admins are profiles with role = 'admin'. The role column cannot be
--     changed through the API (column-level grants); promote the owner with
--     the SQL snippet in README.md.
--   * Correct quiz answers live in quiz_answer_keys, readable by admins only.
--     A student learns the correct option only after answering that question.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 0. Helpers
-- ---------------------------------------------------------------------------

create or replace function public.set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Word counting rule (mirrored in js/lib/text.js — keep them identical):
-- split on whitespace, keep tokens that contain at least one letter or digit.
-- "don't" = 1 word, "—" = 0 words, "3" = 1 word.
create or replace function public.count_words(t text) returns integer
language sql immutable parallel safe as $$
  select count(*)::int
  from regexp_split_to_table(btrim(coalesce(t, '')), '\s+') as w
  where w ~ '[[:alnum:]]';
$$;

create or replace function public.valid_timezone(tz text) returns text
language sql stable as $$
  select coalesce((select name from pg_timezone_names where name = tz limit 1), 'UTC');
$$;

-- ---------------------------------------------------------------------------
-- 1. Profiles & roles
-- ---------------------------------------------------------------------------

create table public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  full_name   text not null default '' check (char_length(full_name) <= 120),
  email       text,
  role        text not null default 'student' check (role in ('student', 'admin')),
  timezone    text not null default 'UTC',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

create or replace function public.profiles_before_write() returns trigger
language plpgsql as $$
begin
  new.full_name := btrim(new.full_name);
  new.timezone  := public.valid_timezone(new.timezone);
  new.updated_at := now();
  return new;
end $$;

create trigger profiles_before_write
  before insert or update on public.profiles
  for each row execute function public.profiles_before_write();

-- Create a profile automatically for every new auth user.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, full_name, email, timezone)
  values (
    new.id,
    left(coalesce(nullif(btrim(new.raw_user_meta_data ->> 'full_name'), ''), split_part(new.email, '@', 1), ''), 120),
    new.email,
    coalesce(new.raw_user_meta_data ->> 'timezone', 'UTC')
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.handle_user_email_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set email = new.email where id = new.id;
  return new;
end $$;

create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function public.handle_user_email_change();

-- ---------------------------------------------------------------------------
-- 2. Content: books -> chapters -> pages
-- ---------------------------------------------------------------------------

create table public.books (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (char_length(btrim(title)) between 1 and 200),
  author       text not null default '' check (char_length(author) <= 200),
  description  text not null default '' check (char_length(description) <= 5000),
  age_min      smallint check (age_min between 0 and 99),
  age_max      smallint check (age_max between 0 and 99),
  cover_path   text,                                   -- object path in the "covers" bucket
  cover_color  text not null default '#BFE3EE' check (cover_color ~ '^#[0-9A-Fa-f]{6}$'),
  status       text not null default 'draft' check (status in ('draft', 'published')),
  published_at timestamptz,
  word_count   integer not null default 0,             -- maintained by trigger
  page_count   integer not null default 0,             -- maintained by trigger
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (age_min is null or age_max is null or age_min <= age_max)
);

create table public.chapters (
  id         uuid primary key default gen_random_uuid(),
  book_id    uuid not null references public.books (id) on delete cascade,
  position   integer not null,
  title      text not null default '' check (char_length(title) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint chapters_position_unique unique (book_id, position) deferrable initially deferred
);

create table public.pages (
  id         uuid primary key default gen_random_uuid(),
  book_id    uuid not null references public.books (id) on delete cascade, -- set from chapter by trigger
  chapter_id uuid not null references public.chapters (id) on delete cascade,
  position   integer not null,                                             -- order inside the chapter
  content    text not null check (char_length(btrim(content)) between 1 and 20000),
  word_count integer not null default 0,                                   -- computed by trigger
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pages_position_unique unique (chapter_id, position) deferrable initially deferred
);

create index chapters_book_idx on public.chapters (book_id, position);
create index pages_book_idx on public.pages (book_id);
create index pages_chapter_idx on public.pages (chapter_id, position);

create trigger books_updated_at before update on public.books
  for each row execute function public.set_updated_at();
create trigger chapters_updated_at before update on public.chapters
  for each row execute function public.set_updated_at();

-- Chapters: append at the end when no position is given.
create or replace function public.chapters_before_insert() returns trigger
language plpgsql as $$
begin
  if new.position is null then
    select coalesce(max(position), 0) + 1 into new.position from public.chapters where book_id = new.book_id;
  end if;
  return new;
end $$;

create trigger chapters_before_insert before insert on public.chapters
  for each row execute function public.chapters_before_insert();

-- Pages: derive book_id from the chapter, compute word_count, default position.
create or replace function public.pages_before_write() returns trigger
language plpgsql as $$
begin
  select book_id into new.book_id from public.chapters where id = new.chapter_id;
  if new.book_id is null then
    raise exception 'Chapter % does not exist', new.chapter_id using errcode = '23503';
  end if;
  new.content := btrim(new.content);
  new.word_count := public.count_words(new.content);
  if tg_op = 'INSERT' and new.position is null then
    select coalesce(max(position), 0) + 1 into new.position from public.pages where chapter_id = new.chapter_id;
  elsif tg_op = 'UPDATE' and new.chapter_id <> old.chapter_id and new.position = old.position then
    select coalesce(max(position), 0) + 1 into new.position from public.pages where chapter_id = new.chapter_id;
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger pages_before_write before insert or update on public.pages
  for each row execute function public.pages_before_write();

-- Keep books.word_count / page_count in sync.
create or replace function public.refresh_book_counts(p_book uuid) returns void
language sql as $$
  update public.books b
     set word_count = coalesce(s.words, 0), page_count = coalesce(s.pages, 0)
    from (select sum(word_count)::int as words, count(*)::int as pages
            from public.pages where book_id = p_book) s
   where b.id = p_book;
$$;

create or replace function public.pages_after_write() returns trigger
language plpgsql as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then perform public.refresh_book_counts(old.book_id); end if;
  if tg_op in ('INSERT', 'UPDATE') and (tg_op = 'INSERT' or new.book_id <> old.book_id) then
    perform public.refresh_book_counts(new.book_id);
  end if;
  return null;
end $$;

create trigger pages_after_write after insert or update or delete on public.pages
  for each row execute function public.pages_after_write();

-- A book can only be published when it has at least one page.
create or replace function public.books_before_write() returns trigger
language plpgsql as $$
begin
  new.title := btrim(new.title);
  if new.status = 'published' and (tg_op = 'INSERT' or old.status <> 'published') then
    if tg_op = 'INSERT' or not exists (select 1 from public.pages where book_id = new.id) then
      raise exception 'Add at least one page before publishing this book' using errcode = 'P0001';
    end if;
    new.published_at := now();
  end if;
  return new;
end $$;

create trigger books_before_write before insert or update on public.books
  for each row execute function public.books_before_write();

-- ---------------------------------------------------------------------------
-- 3. Quizzes
-- ---------------------------------------------------------------------------

create table public.quizzes (
  id         uuid primary key default gen_random_uuid(),
  book_id    uuid not null unique references public.books (id) on delete cascade,
  title      text not null default 'Quiz' check (char_length(title) <= 200),
  status     text not null default 'draft' check (status in ('draft', 'published')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.quiz_questions (
  id          uuid primary key default gen_random_uuid(),
  quiz_id     uuid not null references public.quizzes (id) on delete cascade,
  book_id     uuid not null references public.books (id) on delete cascade, -- set from quiz by trigger
  page_id     uuid references public.pages (id) on delete set null,         -- asked right after this page; null = end of book
  position    integer not null,
  prompt      text not null check (char_length(btrim(prompt)) between 1 and 1000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table public.quiz_options (
  id          uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.quiz_questions (id) on delete cascade,
  position    integer not null,
  text        text not null check (char_length(btrim(text)) between 1 and 500),
  unique (question_id, position)
);

-- Correct answers. Admin-only (see RLS below).
create table public.quiz_answer_keys (
  question_id uuid primary key references public.quiz_questions (id) on delete cascade,
  option_id   uuid not null unique references public.quiz_options (id) on delete cascade
);

create index quiz_questions_quiz_idx on public.quiz_questions (quiz_id, position);
create index quiz_options_question_idx on public.quiz_options (question_id, position);

create trigger quizzes_updated_at before update on public.quizzes
  for each row execute function public.set_updated_at();

create or replace function public.quiz_questions_before_write() returns trigger
language plpgsql as $$
begin
  select book_id into new.book_id from public.quizzes where id = new.quiz_id;
  if new.page_id is not null and not exists (
    select 1 from public.pages where id = new.page_id and book_id = new.book_id) then
    raise exception 'The page must belong to the same book as the quiz' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' and new.position is null then
    select coalesce(max(position), 0) + 1 into new.position from public.quiz_questions where quiz_id = new.quiz_id;
  end if;
  new.prompt := btrim(new.prompt);
  new.updated_at := now();
  return new;
end $$;

create trigger quiz_questions_before_write before insert or update on public.quiz_questions
  for each row execute function public.quiz_questions_before_write();

create or replace function public.quiz_answer_keys_check() returns trigger
language plpgsql as $$
begin
  if not exists (select 1 from public.quiz_options where id = new.option_id and question_id = new.question_id) then
    raise exception 'The correct option must belong to the question' using errcode = 'P0001';
  end if;
  return new;
end $$;

create trigger quiz_answer_keys_check before insert or update on public.quiz_answer_keys
  for each row execute function public.quiz_answer_keys_check();

-- Publishing a quiz requires every question to be complete.
create or replace function public.quizzes_before_write() returns trigger
language plpgsql as $$
begin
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
  return new;
end $$;

create trigger quizzes_before_write before insert or update on public.quizzes
  for each row execute function public.quizzes_before_write();

-- ---------------------------------------------------------------------------
-- 4. Student activity
-- ---------------------------------------------------------------------------

-- One row per student and book. A "pass" is one read-through; "Read again"
-- starts a new pass so a second reading is measured again without
-- double-counting the first one.
create table public.book_progress (
  student_id      uuid not null references public.profiles (id) on delete cascade,
  book_id         uuid not null references public.books (id) on delete cascade,
  pass_no         integer not null default 1,
  status          text not null default 'in_progress' check (status in ('in_progress', 'completed')),
  times_completed integer not null default 0,
  last_page_id    uuid references public.pages (id) on delete set null,
  started_at      timestamptz not null default now(),
  completed_at    timestamptz,
  updated_at      timestamptz not null default now(),
  primary key (student_id, book_id)
);

-- A sitting in the reader. The id is generated by the browser so retried
-- requests are idempotent. Aggregates are kept up to date by record_page_read.
create table public.reading_sessions (
  id               uuid primary key,
  student_id       uuid not null references public.profiles (id) on delete cascade,
  book_id          uuid references public.books (id) on delete set null,
  book_title       text not null,
  started_at       timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  pages            integer not null default 0,
  words            integer not null default 0,
  active_ms        bigint  not null default 0,
  measured_words   integer not null default 0,
  measured_ms      bigint  not null default 0
);

-- One row per page read, once per pass. This is the source of truth for
-- every reading statistic (see docs/WPM.md).
create table public.page_reads (
  id             bigint generated always as identity primary key,
  student_id     uuid not null references public.profiles (id) on delete cascade,
  book_id        uuid references public.books (id) on delete set null,
  page_id        uuid references public.pages (id) on delete set null,
  session_id     uuid references public.reading_sessions (id) on delete set null,
  pass_no        integer not null,
  words          integer not null check (words >= 0),                       -- page word count at read time
  active_ms      integer not null check (active_ms >= 0),                   -- reading time, idle excluded
  measured_words integer not null check (measured_words between 0 and words),
  measured_ms    integer not null check (measured_ms between 0 and active_ms),
  is_valid       boolean not null,                                          -- usable for WPM
  read_at        timestamptz not null default now(),
  local_date     date not null                                              -- day in the student's timezone
);

create unique index page_reads_once_per_pass on public.page_reads (student_id, page_id, pass_no);
create index page_reads_student_date_idx on public.page_reads (student_id, local_date);
create index page_reads_student_book_idx on public.page_reads (student_id, book_id, pass_no);
create index page_reads_session_idx on public.page_reads (session_id);
create index reading_sessions_student_idx on public.reading_sessions (student_id, started_at desc);

create table public.quiz_attempts (
  id              uuid primary key default gen_random_uuid(),
  student_id      uuid not null references public.profiles (id) on delete cascade,
  book_id         uuid references public.books (id) on delete set null,
  quiz_id         uuid references public.quizzes (id) on delete set null,
  book_title      text not null,
  kind            text not null check (kind in ('reading', 'retake')),       -- inside the reader, or a standalone retake
  pass_no         integer not null,
  total_questions integer not null check (total_questions >= 0),
  answered_count  integer not null default 0,
  correct_count   integer not null default 0,
  started_at      timestamptz not null default now(),
  completed_at    timestamptz
);

create unique index quiz_attempts_one_per_pass on public.quiz_attempts (student_id, book_id, pass_no) where kind = 'reading';
create index quiz_attempts_student_idx on public.quiz_attempts (student_id, started_at desc);

-- Answers keep a text snapshot so a student can review an attempt even after
-- the admin edits or deletes the question.
create table public.quiz_answers (
  id                 bigint generated always as identity primary key,
  attempt_id         uuid not null references public.quiz_attempts (id) on delete cascade,
  student_id         uuid not null references public.profiles (id) on delete cascade,
  question_id        uuid references public.quiz_questions (id) on delete set null,
  selected_option_id uuid references public.quiz_options (id) on delete set null,
  correct_option_id  uuid references public.quiz_options (id) on delete set null,
  is_correct         boolean not null,
  question_prompt    text not null,
  selected_text      text not null,
  correct_text       text not null,
  answered_at        timestamptz not null default now()
);

create unique index quiz_answers_once on public.quiz_answers (attempt_id, question_id);
create index quiz_answers_student_idx on public.quiz_answers (student_id);
