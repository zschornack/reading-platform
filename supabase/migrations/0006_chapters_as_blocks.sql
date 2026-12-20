-- ============================================================================
-- Reading Platform — each chapter is one block of text
-- ----------------------------------------------------------------------------
-- Run after 0001–0005. Safe to run again.
--
-- The admin now writes a chapter as a single text; the reader shows it one
-- sentence at a time. Internally the text is still stored in public.pages
-- (one page per chapter), so reading records, quizzes and statistics keep
-- working unchanged.
--   * Chapters that had several pages are merged into their first page.
--     Quiz questions placed after any of those pages move to the merged one.
--   * Chapters can be longer: the text limit goes from 20,000 to 200,000
--     characters.
--   * admin_save_chapter() creates or updates a chapter and its text at once.
-- ============================================================================

alter table public.pages drop constraint if exists pages_content_check;
alter table public.pages add constraint pages_content_check
  check (char_length(btrim(content)) between 1 and 200000);

-- Merge multi-page chapters (oldest data only; new chapters have one page).
do $$
declare
  c record;
  v_first uuid;
begin
  for c in select chapter_id from public.pages group by chapter_id having count(*) > 1 loop
    select id into v_first from public.pages where chapter_id = c.chapter_id order by position, created_at limit 1;
    update public.quiz_questions set page_id = v_first
     where page_id in (select id from public.pages where chapter_id = c.chapter_id and id <> v_first);
    update public.pages
       set content = (select string_agg(btrim(content), E'\n\n' order by position, created_at)
                        from public.pages where chapter_id = c.chapter_id)
     where id = v_first;
    delete from public.pages where chapter_id = c.chapter_id and id <> v_first;
  end loop;
end $$;

-- Create (p_chapter_id null) or update a chapter with its text.
create or replace function public.admin_save_chapter(
  p_book_id    uuid,
  p_chapter_id uuid,
  p_title      text,
  p_content    text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id    uuid;
  v_page  uuid;
begin
  perform public._require_admin();
  if coalesce(p_content, '') !~ '[^[:space:]]' then
    raise exception 'Write the chapter text' using errcode = '22023';
  end if;
  if char_length(coalesce(p_title, '')) > 200 then
    raise exception 'The title is too long' using errcode = '22023';
  end if;

  if p_chapter_id is null then
    insert into public.chapters (book_id, title) values (p_book_id, btrim(coalesce(p_title, '')))
    returning id into v_id;
  else
    update public.chapters set title = btrim(coalesce(p_title, ''))
     where id = p_chapter_id and book_id = p_book_id
    returning id into v_id;
    if v_id is null then
      raise exception 'Chapter not found' using errcode = 'P0002';
    end if;
  end if;

  select id into v_page from public.pages where chapter_id = v_id order by position, created_at limit 1;
  if v_page is null then
    insert into public.pages (chapter_id, content) values (v_id, p_content);
  else
    update public.quiz_questions set page_id = v_page
     where page_id in (select id from public.pages where chapter_id = v_id and id <> v_page);
    delete from public.pages where chapter_id = v_id and id <> v_page;
    update public.pages set content = p_content where id = v_page;
  end if;
  return v_id;
end $$;

revoke execute on function public.admin_save_chapter(uuid, uuid, text, text) from public, anon;
grant execute on function public.admin_save_chapter(uuid, uuid, text, text) to authenticated;
