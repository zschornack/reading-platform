-- ============================================================================
-- Reading Platform — long chapters keep their full reading time
-- ----------------------------------------------------------------------------
-- Run after 0001–0008. Safe to run again.
--
-- Since 0006 a chapter is recorded as one reading. record_page_read() still
-- capped every record at 1 hour, a limit meant for a single page: a slow reader
-- spending 75 minutes on a long chapter was credited 60, and the speed was
-- worked out from the shortened time (too fast). The per-word limit stays
-- (4 s per word + 10 min, the same rule the reader applies to each sentence).
-- ============================================================================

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
  -- At most 4 s per word (15 WPM, the reader's own idle limit) plus 10 minutes.
  -- The old flat 1-hour ceiling was meant for a page; a whole chapter can take longer.
  v_active := greatest(0, least(coalesce(p_active_ms, 0), v_words * 4000 + 600000));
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

grant execute on function public.record_page_read(uuid, uuid, integer, integer, integer) to authenticated;
