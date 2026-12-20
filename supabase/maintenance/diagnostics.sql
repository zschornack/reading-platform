-- ============================================================================
-- Reading Platform — diagnostics (read-only, changes nothing)
-- Run in the Supabase SQL Editor and copy the result.
-- One row per account: what the database has recorded for it.
-- ============================================================================
select
  p.email,
  p.role,
  p.timezone,
  (select count(*) from public.page_reads r where r.student_id = p.id)                         as chapters_recorded,
  (select count(*) from public.page_reads r where r.student_id = p.id and r.is_valid)          as chapters_valid_for_wpm,
  (select count(*) from public.page_reads r where r.student_id = p.id and r.page_id is null)   as chapters_from_old_pages,
  (select round(sum(active_ms) / 60000.0, 1) from public.page_reads r where r.student_id = p.id) as minutes_read,
  (select max(read_at) from public.page_reads r where r.student_id = p.id)                     as last_read_at,
  (select string_agg(b.title || ': ' || bp.status || ' (pass ' || bp.pass_no || ', finished ' || bp.times_completed || 'x)', '; ')
     from public.book_progress bp join public.books b on b.id = bp.book_id where bp.student_id = p.id) as books,
  (select count(*) from public.quiz_attempts a where a.student_id = p.id)                      as quiz_attempts,
  (select current_streak from public._streak(p.id))                                             as streak
from public.profiles p
order by p.role, p.email;

-- Books: published? one text block per chapter?
select b.title, b.language, b.status, b.page_count as chapters_with_text,
       (select count(*) from public.chapters c where c.book_id = b.id) as chapters,
       (select count(*) from public.pages pg where pg.book_id = b.id) as text_blocks,
       b.word_count
  from public.books b order by b.updated_at desc;
