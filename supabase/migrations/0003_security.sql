-- ============================================================================
-- Reading Platform — Row Level Security, grants and storage
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Visibility helpers (SECURITY DEFINER so policies don't recurse through RLS)
-- ---------------------------------------------------------------------------
create or replace function public.can_view_book(p_book_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or exists (select 1 from public.books where id = p_book_id and status = 'published');
$$;

create or replace function public.can_view_quiz(p_quiz_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.is_admin()
      or exists (select 1 from public.quizzes q join public.books b on b.id = q.book_id
                  where q.id = p_quiz_id and q.status = 'published' and b.status = 'published');
$$;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere
-- ---------------------------------------------------------------------------
alter table public.profiles          enable row level security;
alter table public.books             enable row level security;
alter table public.chapters          enable row level security;
alter table public.pages             enable row level security;
alter table public.quizzes           enable row level security;
alter table public.quiz_questions    enable row level security;
alter table public.quiz_options      enable row level security;
alter table public.quiz_answer_keys  enable row level security;
alter table public.book_progress     enable row level security;
alter table public.reading_sessions  enable row level security;
alter table public.page_reads        enable row level security;
alter table public.quiz_attempts     enable row level security;
alter table public.quiz_answers      enable row level security;

-- ---------------------------------------------------------------------------
-- Profiles: own row (or admin). Students may edit name and timezone only.
-- ---------------------------------------------------------------------------
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- ---------------------------------------------------------------------------
-- Content: everyone signed in reads published content; admins do everything.
-- ---------------------------------------------------------------------------
create policy books_select on public.books for select to authenticated
  using (status = 'published' or public.is_admin());
create policy books_admin_insert on public.books for insert to authenticated with check (public.is_admin());
create policy books_admin_update on public.books for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy books_admin_delete on public.books for delete to authenticated using (public.is_admin());

create policy chapters_select on public.chapters for select to authenticated using (public.can_view_book(book_id));
create policy chapters_admin_insert on public.chapters for insert to authenticated with check (public.is_admin());
create policy chapters_admin_update on public.chapters for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy chapters_admin_delete on public.chapters for delete to authenticated using (public.is_admin());

create policy pages_select on public.pages for select to authenticated using (public.can_view_book(book_id));
create policy pages_admin_insert on public.pages for insert to authenticated with check (public.is_admin());
create policy pages_admin_update on public.pages for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy pages_admin_delete on public.pages for delete to authenticated using (public.is_admin());

create policy quizzes_select on public.quizzes for select to authenticated using (public.can_view_quiz(id));
create policy quizzes_admin_insert on public.quizzes for insert to authenticated with check (public.is_admin());
create policy quizzes_admin_update on public.quizzes for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy quizzes_admin_delete on public.quizzes for delete to authenticated using (public.is_admin());

create policy quiz_questions_select on public.quiz_questions for select to authenticated using (public.can_view_quiz(quiz_id));
create policy quiz_questions_admin_insert on public.quiz_questions for insert to authenticated with check (public.is_admin());
create policy quiz_questions_admin_update on public.quiz_questions for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy quiz_questions_admin_delete on public.quiz_questions for delete to authenticated using (public.is_admin());

create policy quiz_options_select on public.quiz_options for select to authenticated
  using (exists (select 1 from public.quiz_questions q where q.id = question_id and public.can_view_quiz(q.quiz_id)));
create policy quiz_options_admin_insert on public.quiz_options for insert to authenticated with check (public.is_admin());
create policy quiz_options_admin_update on public.quiz_options for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy quiz_options_admin_delete on public.quiz_options for delete to authenticated using (public.is_admin());

-- Correct answers: admins only.
create policy quiz_answer_keys_admin on public.quiz_answer_keys for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------------
-- Student activity: read own rows (admins read all). No direct writes:
-- everything goes through the functions in 0002_functions.sql.
-- ---------------------------------------------------------------------------
create policy book_progress_select on public.book_progress for select to authenticated
  using (student_id = auth.uid() or public.is_admin());
create policy reading_sessions_select on public.reading_sessions for select to authenticated
  using (student_id = auth.uid() or public.is_admin());
create policy page_reads_select on public.page_reads for select to authenticated
  using (student_id = auth.uid() or public.is_admin());
create policy quiz_attempts_select on public.quiz_attempts for select to authenticated
  using (student_id = auth.uid() or public.is_admin());
create policy quiz_answers_select on public.quiz_answers for select to authenticated
  using (student_id = auth.uid() or public.is_admin());

-- ---------------------------------------------------------------------------
-- Grants (defence in depth on top of RLS)
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

-- Profiles: the role column can never be changed through the API.
revoke insert, update, delete on public.profiles from authenticated;
grant select on public.profiles to authenticated;
grant update (full_name, timezone) on public.profiles to authenticated;

-- Activity tables are read-only for API users.
revoke insert, update, delete, truncate on
  public.book_progress, public.reading_sessions, public.page_reads,
  public.quiz_attempts, public.quiz_answers
from authenticated;
grant select on
  public.book_progress, public.reading_sessions, public.page_reads,
  public.quiz_attempts, public.quiz_answers
to authenticated;

-- Content tables: RLS decides (admins write, students read).
grant select, insert, update, delete on
  public.books, public.chapters, public.pages,
  public.quizzes, public.quiz_questions, public.quiz_options, public.quiz_answer_keys
to authenticated;

-- Functions: nothing is executable by default...
revoke execute on all functions in schema public from public, anon, authenticated;

-- ...except what the app calls.
grant execute on function
  public.is_admin(),
  public.can_view_book(uuid),
  public.can_view_quiz(uuid),
  public.count_words(text),
  public.valid_timezone(text),        -- used by the profiles trigger
  public.refresh_book_counts(uuid),   -- used by the pages trigger (RLS still applies)
  public.record_page_read(uuid, uuid, integer, integer, integer),
  public.my_library_progress(),
  public.complete_book(uuid),
  public.start_new_pass(uuid),
  public.start_quiz_attempt(uuid, text),
  public.submit_quiz_answer(uuid, uuid, uuid),
  public.finish_quiz_attempt(uuid),
  public.get_student_stats(uuid),
  public.admin_list_students(),
  public.admin_overview(),
  public.reorder_chapters(uuid, uuid[]),
  public.reorder_pages(uuid, uuid[]),
  public.reorder_questions(uuid, uuid[]),
  public.save_question(uuid, uuid, text, uuid, text[], integer)
to authenticated;

-- Functions created later in this schema must be granted explicitly.
alter default privileges in schema public revoke execute on functions from public, anon;

-- ---------------------------------------------------------------------------
-- Storage: public "covers" bucket, writable by admins only.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('covers', 'covers', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy covers_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'covers' and public.is_admin());
create policy covers_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'covers' and public.is_admin());
create policy covers_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'covers' and public.is_admin()) with check (bucket_id = 'covers' and public.is_admin());
create policy covers_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'covers' and public.is_admin());
