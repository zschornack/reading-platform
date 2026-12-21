# How reading speed (WPM) is measured

Reading speed is the core statistic of the platform, so the method is fixed,
documented here, and enforced in two places:

* **Browser** — `js/lib/wpm.js` measures time and classifies it.
* **Database** — `record_page_read()` in `supabase/migrations/0002_functions.sql`
  re-validates every value before storing it.

The student never sees a clock or a live speed counter. Speed is shown only in the
chapter/book summaries and on the Stats page.

## 1. Words

Word counts come from the database, never from the browser. When the admin saves
a page, a trigger computes `pages.word_count` with `count_words()`:

> split the text on whitespace and keep the pieces that contain at least one
> letter or digit.

So `don't` is 1 word, `—` is 0 words and `3` is 1 word. `js/lib/text.js` has an
identical copy, used only for live feedback in the admin page editor.

## 2. Time

A **unit** is one sentence: the reader shows a chapter one sentence at a time and
the student advances with **Next**, Enter/Space/↓, the mouse wheel or a swipe up.
Sentences already read stay readable above; the following ones are blurred.

A hidden stopwatch runs for the current unit **only while**:

* that unit is on screen, and it is the first time the student reaches it
  (going **Back** to re-read never adds time, and an earlier chapter is never timed again);
* the browser tab is visible and the window has focus;
* the pause menu is closed.

Switching tabs or minimising opens the pause menu automatically. Chapter intros,
quiz questions and summaries are never timed.

## 3. Classifying each unit

When the student presses Next, the unit's time is classified:

| Class | Rule | Reading time credited | Counts for WPM |
|---|---|---|---|
| **ok** | between 15 and 1000 WPM | the measured time | yes |
| **fast** | faster than 1000 WPM, or under 0.25 s (double tap, skipping) | the measured time | no |
| **idle** | slower than 15 WPM, never before 30 s (the student walked away) | the unit's words at 60 WPM | no |

Constants: `RULES` in `js/lib/wpm.js` (`MIN_WPM`, `MAX_WPM`, `MIN_UNIT_MS`,
`IDLE_FLOOR_MS`, `IDLE_CREDIT_WPM`). One idle or skipped sentence removes only that
sentence from the measurement, not the whole chapter.

## 4. Per page

A chapter has one or more pages (migration 0012; between 0006 and 0012 every
chapter was a single page). The reader shows a whole chapter on one track, but
each page is measured and saved on its own: when the last sentence of a page is
done, the browser sends `record_page_read` with:

* `active_ms` — total reading time credited for the page;
* `measured_words` / `measured_ms` — words and time of the **ok** units only.

The database then:

1. takes the word count from `pages.word_count`;
2. clamps the values (`measured_words ≤ words`, `measured_ms ≤ active_ms`,
   `active_ms ≤ words × 4 s + 10 min`, never more than 1 hour);
3. marks the page **valid for WPM** when at least **60 %** of its words were
   measured and the page speed is between 15 and 1000 WPM;
4. stores one row in `page_reads`. A page is stored **at most once per
   read-through (pass)**: refreshing, going back and forth, double-submitting or
   retrying from the offline queue cannot create duplicates.

## 5. Statistics

All statistics are computed from `page_reads` by `get_student_stats()`:

* **Average WPM** = Σ measured words ÷ Σ measured minutes, over **valid** pages only.
  This is a words-weighted average, so a long page counts more than a short one.
  Averaging per-page WPM values would let very short pages distort the result.
* **Reading time** = Σ `active_ms` (all pages, idle time excluded).
* **Words read** = Σ page words (all pages read, valid or not).
* Per book and per day use the same formulas, filtered.
* A **reading session** is one sitting in the reader. A new session starts when the
  reader is opened, or after 30 minutes without finishing a page.

## 6. Interrupted sessions

* Each finished chapter is saved immediately. Inside a chapter, the sentences
  already read and their measurements are kept in `localStorage`, so a refresh or a
  closed tab continues on the same sentence.
* Saves go through a small queue in `localStorage`. If the connection drops, they
  are retried (and resent on the next visit). The server ignores duplicates.
* Refreshing resumes at the first sentence that hasn't been read in the current pass.

## 7. Reading again

"Read again" starts a new **pass** (`book_progress.pass_no + 1`). Pages are then
measured again and count again in time, words and WPM, because the student really
read them again. Re-opening a finished book without starting a new pass only lets
the student browse it, and nothing is recorded.

## 8. Streak

* A day counts when, that day, the student **finishes a chapter and gets more than
  half of that chapter's questions right** in the reading itself (retakes don't
  count). A chapter's questions are those of its quizzes, whether placed after one
  of its pages or at its end; quizzes at the end of the book belong to the last
  chapter, and hidden quizzes don't count. A chapter with **no questions** counts
  when its last page is read. Reading time and speed don't affect the streak
  (migrations 0011 and 0012; `_qualified_days()`).
* Days are calendar days in the **student's time zone** (`profiles.timezone`, set
  from the browser at sign-up and editable in Profile). Each page read stores its
  `local_date` when it is saved.
* **Current streak** = consecutive qualifying days ending today. If the student
  read yesterday but not yet today, the streak stays alive until today ends.
  **Longest streak** = the longest run ever.
* The streak is computed from the records each time, never stored as a counter,
  so it can't drift or be double-counted.
