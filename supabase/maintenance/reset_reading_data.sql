-- ============================================================================
-- Reading Platform — erase ALL reading history (test phase only)
-- ----------------------------------------------------------------------------
-- Deletes, for every account: chapters read, reading sessions, book progress,
-- quiz attempts and answers. Keeps accounts, invitations, books, chapters and
-- quizzes. Streaks and statistics start from zero.
-- This cannot be undone.
-- ============================================================================
begin;
delete from public.quiz_answers;
delete from public.quiz_attempts;
delete from public.page_reads;
delete from public.reading_sessions;
delete from public.book_progress;
commit;

select 'Reading history erased' as result,
       (select count(*) from public.page_reads) as chapters_left,
       (select count(*) from public.book_progress) as progress_left;
