-- The demo seed as it was before migration 0012 (pages + questions with page_id).
-- The database tests load it early to check that later migrations carry old data along.
-- Optional demo content: "Snow White" from the pilot, in the new structure
-- (each pilot "session" became one page; its quick-check question is asked
-- right after that page). Safe to skip or delete from the admin panel.
-- Run AFTER the migrations, in the Supabase SQL editor.
do $$
declare
  v_book uuid; v_ch uuid; v_page uuid; v_quiz uuid; v_q uuid; v_opt uuid;
begin
  if exists (select 1 from public.books where title = 'Snow White') then
    raise notice 'Snow White already exists, skipping';
    return;
  end if;
  insert into public.books (title, author, description, age_min, age_max, cover_color, status)
  values ('Snow White', 'Brothers Grimm (adapted)', 'A kind princess, a jealous queen and a magic mirror that never lies. When Snow White runs into the forest to escape the queen, she finds a tiny house, seven new friends — and a very dangerous apple.', 6, 8, '#BFE3EE', 'draft')
  returning id into v_book;
  insert into public.quizzes (book_id, title) values (v_book, 'Snow White quiz') returning id into v_quiz;

  insert into public.chapters (book_id, position, title) values (v_book, 1, 'The Beautiful Queen') returning id into v_ch;
  insert into public.pages (chapter_id, position, content) values (v_ch, 1, 'Once upon a time, there lived a kind queen. She had skin as white as snow. Her lips were red as cherries. Her hair was black as night. One winter day, she sat by the window and sewed. She pricked her finger with the needle. Three drops of red blood fell on the snow. "I wish for a daughter as white as snow," she said. Soon, she had a baby girl. She named her Snow White.') returning id into v_page;
  insert into public.quiz_questions (quiz_id, page_id, prompt) values (v_quiz, v_page, 'What did the queen name her daughter?') returning id into v_q;
  insert into public.quiz_options (question_id, position, text) values (v_q, 1, 'Rose Red') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 2, 'Snow White') returning id into v_opt;
  insert into public.quiz_answer_keys (question_id, option_id) values (v_q, v_opt);
  insert into public.quiz_options (question_id, position, text) values (v_q, 3, 'Little Cherry') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 4, 'Winter') returning id into v_opt;
  insert into public.pages (chapter_id, position, content) values (v_ch, 2, 'Sadly, the kind queen died. A year later, the king married again. The new queen was beautiful, but proud and cruel. She had a magic mirror on her wall. Every day she asked, "Mirror, mirror on the wall, who is the fairest of them all?" The mirror always answered, "You, my queen, are the fairest of all." The queen was happy with this answer. But Snow White grew more beautiful every year.') returning id into v_page;
  insert into public.quiz_questions (quiz_id, page_id, prompt) values (v_quiz, v_page, 'What did the new queen have on her wall?') returning id into v_q;
  insert into public.quiz_options (question_id, position, text) values (v_q, 1, 'A painting') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 2, 'A big clock') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 3, 'A magic mirror') returning id into v_opt;
  insert into public.quiz_answer_keys (question_id, option_id) values (v_q, v_opt);
  insert into public.quiz_options (question_id, position, text) values (v_q, 4, 'A window') returning id into v_opt;

  insert into public.chapters (book_id, position, title) values (v_book, 2, 'Into the Forest') returning id into v_ch;
  insert into public.pages (chapter_id, position, content) values (v_ch, 1, 'One day, the queen asked her mirror again. This time, the mirror gave a new answer. "Snow White is now the fairest of all." The queen turned green with anger. She called a hunter to the castle. "Take Snow White into the forest," she said. "And never let her come back." The hunter took the girl deep into the woods. But he had a good heart. "Run away, child," he told her, "and never return to the castle."') returning id into v_page;
  insert into public.quiz_questions (quiz_id, page_id, prompt) values (v_quiz, v_page, 'Why was the queen angry?') returning id into v_q;
  insert into public.quiz_options (question_id, position, text) values (v_q, 1, 'Snow White broke the mirror') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 2, 'The mirror said Snow White was the fairest') returning id into v_opt;
  insert into public.quiz_answer_keys (question_id, option_id) values (v_q, v_opt);
  insert into public.quiz_options (question_id, position, text) values (v_q, 3, 'The hunter ran away') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 4, 'The king left the castle') returning id into v_opt;
  insert into public.pages (chapter_id, position, content) values (v_ch, 2, 'Snow White ran through the dark forest. The trees looked like monsters in the night. At last, she found a little house. Inside, there was a little table with seven little plates. There were also seven little beds. Snow White was very tired. She lay down across the beds and fell asleep.') returning id into v_page;
  insert into public.quiz_questions (quiz_id, page_id, prompt) values (v_quiz, v_page, 'How many beds were in the little house?') returning id into v_q;
  insert into public.quiz_options (question_id, position, text) values (v_q, 1, 'Three') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 2, 'Five') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 3, 'Seven') returning id into v_opt;
  insert into public.quiz_answer_keys (question_id, option_id) values (v_q, v_opt);
  insert into public.quiz_options (question_id, position, text) values (v_q, 4, 'Ten') returning id into v_opt;

  insert into public.chapters (book_id, position, title) values (v_book, 3, 'Seven New Friends') returning id into v_ch;
  insert into public.pages (chapter_id, position, content) values (v_ch, 1, 'At night, the owners of the house came home. They were seven dwarfs who worked in the mountains. They found Snow White sleeping in their beds. "Who is this girl?" they whispered. In the morning, Snow White told them her story. The dwarfs felt sorry for her. "You can stay with us," they said. "But be careful, and don''t open the door to anyone."') returning id into v_page;
  insert into public.quiz_questions (quiz_id, page_id, prompt) values (v_quiz, v_page, 'Where did the dwarfs work?') returning id into v_q;
  insert into public.quiz_options (question_id, position, text) values (v_q, 1, 'In the castle') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 2, 'On a farm') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 3, 'In the mountains') returning id into v_opt;
  insert into public.quiz_answer_keys (question_id, option_id) values (v_q, v_opt);
  insert into public.quiz_options (question_id, position, text) values (v_q, 4, 'By the river') returning id into v_opt;
  insert into public.pages (chapter_id, position, content) values (v_ch, 2, 'Back at the castle, the queen asked her mirror again. "Snow White is still the fairest of all," it said. "She lives with the seven dwarfs." The queen was furious. She made a poisoned apple. Then she dressed as an old woman and went to the little house. "Try this sweet apple, my dear," she said. Snow White took one bite and fell to the floor.') returning id into v_page;
  insert into public.quiz_questions (quiz_id, page_id, prompt) values (v_quiz, v_page, 'What did the old woman give Snow White?') returning id into v_q;
  insert into public.quiz_options (question_id, position, text) values (v_q, 1, 'A poisoned apple') returning id into v_opt;
  insert into public.quiz_answer_keys (question_id, option_id) values (v_q, v_opt);
  insert into public.quiz_options (question_id, position, text) values (v_q, 2, 'A golden comb') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 3, 'A red dress') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 4, 'A piece of bread') returning id into v_opt;

  insert into public.chapters (book_id, position, title) values (v_book, 4, 'Happily Ever After') returning id into v_ch;
  insert into public.pages (chapter_id, position, content) values (v_ch, 1, 'The dwarfs came home and found Snow White on the floor. They cried and cried for days. They put her in a glass box on top of a hill. One day, a prince rode by and saw her. He asked the dwarfs to let him take her to his castle. As his servants carried the box, they tripped on a root. The piece of apple fell out of Snow White''s mouth. She opened her eyes and sat up. Snow White and the prince were soon married. And they lived happily ever after.') returning id into v_page;
  insert into public.quiz_questions (quiz_id, page_id, prompt) values (v_quiz, v_page, 'How did Snow White wake up?') returning id into v_q;
  insert into public.quiz_options (question_id, position, text) values (v_q, 1, 'The dwarfs sang to her') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 2, 'The piece of apple fell out of her mouth') returning id into v_opt;
  insert into public.quiz_answer_keys (question_id, option_id) values (v_q, v_opt);
  insert into public.quiz_options (question_id, position, text) values (v_q, 3, 'The mirror broke') returning id into v_opt;
  insert into public.quiz_options (question_id, position, text) values (v_q, 4, 'The queen said sorry') returning id into v_opt;

  update public.books set status = 'published' where id = v_book;
  update public.quizzes set status = 'published' where id = v_quiz;
end $$;

-- With migration 0006 applied, each chapter is one block of text: merge the
-- pages above into one per chapter (same steps as 0006).
do $$
declare c record; v_first uuid;
begin
  if to_regprocedure('public.admin_save_chapter(uuid,uuid,text,text)') is null then return; end if;
  for c in select p.chapter_id from public.pages p join public.books b on b.id = p.book_id
            where b.title = 'Snow White' group by p.chapter_id having count(*) > 1 loop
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
