# Reading Platform

An English reading platform where students read at their own pace, have their  
reading speed measured in the background, answer comprehension quizzes and follow
their progress. The owner manages books, chapters and quizzes and follows every
student from an admin dashboard.

* **Front end:** plain HTML/CSS/JavaScript (ES modules), no build step. It runs on
  any static host.
* **Back end:** [Supabase](https://supabase.com): Auth, PostgreSQL with Row Level
  Security, and Storage for covers.

```
index.html            student app (login, library, reader, quizzes, stats, profile)
admin.html            admin dashboard (books, chapters, quizzes, students)
js/config.js          ← your Supabase URL + anon key
js/app.js             student app: routing, pages
js/reader.js          reader + background reading-time measurement
js/quiz.js            standalone quiz retake
js/admin.js           admin dashboard
js/lib/               api (only module that talks to Supabase), wpm, text, stats view, ui helpers
css/                  styles.css (student + shared), admin.css
supabase/migrations/  database schema, functions, security (run in order)
supabase/seed.sql     optional demo book (Snow White, from the pilot)
supabase/tests/       database tests (RLS + functions) on a local PostgreSQL
tests/                unit tests (node) and end-to-end tests (tests/e2e)
docs/WPM.md           how reading speed, sessions and streaks are calculated
```

## Setup

### 1. Create the Supabase project

1. Create a project at supabase.com.
2. In **SQL Editor**, run these files **in order**, each one completely:
   1. `supabase/migrations/0001_schema.sql`
   2. `supabase/migrations/0002_functions.sql`
   3. `supabase/migrations/0003_security.sql`
   4. `supabase/migrations/0004_qa_fixes.sql` (fixes from the pre-launch QA pass;
      also run it if you already ran 0001–0003)
   5. `supabase/migrations/0005_invite_only.sql` (accounts by invitation only; existing
      accounts keep access)
   6. `supabase/migrations/0006_chapters_as_blocks.sql` (each chapter is one block of
      text; chapters that had several pages are merged)
   7. `supabase/migrations/0007_languages.sql` (books in English or Portuguese; each
      teacher and student has a default language)
   8. `supabase/migrations/0008_invite_roles.sql` (invite teachers as well as students)
   9. `supabase/migrations/0009_long_chapters.sql` (a long chapter keeps its full reading
      time; the old 1-hour ceiling per record was meant for a single page)
   10. `supabase/migrations/0010_streak_chapters.sql` (superseded by 0011, still run it
      in order)
   11. `supabase/migrations/0011_streak_quiz.sql` (streak: read a chapter and get most
      of its questions right)
   12. `supabase/migrations/0012_quiz_places.sql` (chapters have pages again; any
      number of quizzes, each after a page, at a chapter's end or at the book's end;
      existing questions move into a quiz at the end of their chapter)
   13. *(optional)* `supabase/seed.sql`, which adds *Snow White* as a published demo
      book. You can delete it later from the admin dashboard.

   Migration 3 also creates the public **covers** storage bucket (images up to 5 MB)
   and its policies.

### 2. Configure authentication

In **Authentication → URL Configuration**:

* **Site URL**: the address where the site is published, e.g. `https://reading.example.com`.
* **Redirect URLs**: add the same address with `/**` at the end. Confirmation and
  password-reset emails link back here.

Under **Authentication → Providers → Email** you decide whether new students
must confirm their email. Both work: with confirmation on, students see a
"check your email" message after signing up.

Keep **Allow new users to sign up** turned on. Sign-up is still invite-only: the
database refuses any email the teacher hasn't authorized (see *Accounts by
invitation* below).

### 3. Connect the front end

Edit `js/config.js` with the values from **Project Settings → API**:

```js
export const SUPABASE_URL = "https://abcd1234.supabase.co";
export const SUPABASE_ANON_KEY = "eyJ...";   // the "anon public" key
```

The anon key is meant to be public. Every table is protected by RLS.
**Never** put the `service_role` key in the front end.

### 4. Create the administrator

1. Authorize the owner's email. Accounts are invite-only, so in the Supabase
   **SQL Editor** run once:

   ```sql
   insert into public.student_invites (email) values ('owner@example.com');
   ```

2. Open the site, choose **Create your account** and sign up with that email.
3. In the **SQL Editor**, make the account an administrator:

   ```sql
   update public.profiles set role = 'admin' where email = 'owner@example.com';
   ```

4. Open `admin.html` (or use **Account → Admin dashboard** in the student app).

Other teachers don't need SQL: in **Students → Invitations**, turn on **Teacher
access** before inviting them. The account is created as a teacher when they sign up.
An existing account's role can only be changed with SQL; the API can't change it,
even for the user's own profile.

Teacher sign-ups return to `admin.html` after confirming their email. Add
`https://<your-site>/**` to **Authentication → URL Configuration → Redirect URLs** in
Supabase so that link is allowed (otherwise they land on the student app and can
open the dashboard from the account menu).

### 5. Publish

Upload the folder to any static host (Netlify, Vercel, Cloudflare Pages, GitHub
Pages, …). No build command is needed. For local testing, serve the folder over
HTTP (ES modules don't load from `file://`):

```bash
python3 -m http.server 8080      # then open http://localhost:8080
```

## Using the admin dashboard

1. **Books → New book**: title (required), author, description, age range, colour
   and cover, all on the first screen. Everything can be edited later in **Details**.
2. **Chapters & quizzes**: the whole book as one list in reading order: chapters,
   their pages, and quizzes exactly where students meet them.
   * A **quiz** is one or more multiple-choice questions (2–6 answers, one correct).
     It sits **after a page**, at the **end of a chapter** or at the **end of the
     book**; several quizzes can share a place. Each quiz has a **Visible** switch:
     a visible quiz must be complete, so a new quiz can be prepared in a published
     book without students seeing it.
   * Move anything by dragging it, with its ↑ ↓ buttons, or with Alt+↑ / Alt+↓.
     The **+ Page** and **+ Quiz** line between two items adds one right there.
   * Clicking an item opens it in the side panel (a sheet from the bottom on a
     phone). Text, titles and questions save by themselves a moment after you stop
     typing. A page can be **split** where the cursor is or **merged** with the next.
   * In the reader a page's text appears one sentence at a time; each line starts a
     new paragraph, and a thin rule marks where a new page begins.
3. **Import text** (in a book, or **Import book** on the Books page) builds chapters,
   pages and quizzes from pasted text:

   ```text
   Capítulo 1: The Garden        (or "Chapter 1"; the title is optional)
   Página 1                      (or "Page 1")
   Lily has a small garden.
   Quiz: What does Lily have?    (questions right after a page are shown after it)
   * A small garden ✔            (✔ marks the correct answer)
   * A big dog
   Fim do capítulo               (or "End of chapter": the next questions go there)
   Fim do livro                  (or "End of book")
   Novo quiz: Final check        (or "New quiz": another quiz in the same place)
   ```

   It shows what it understood and any problem before saving. A quiz with an
   unfinished question is imported hidden.
4. **Publish** makes the book visible in the library.
5. **Preview** opens the book in the reader exactly as students see it, including
   drafts and quizzes. Nothing is saved in preview.
6. **Students**: list with speed, words, time, books, streak and quiz average.
   Open a student for the full statistics, reading history and every quiz answer.

### Accounts by invitation

Students can't sign up on their own. The flow is:

1. The student gives the teacher an email address.
2. In **Students → Authorized emails**, the teacher adds it (several at once: one
   per line or separated by commas; the name is optional).
3. The teacher sends the student the sign-up link (**Copy sign-up link** fills in
   the email). The student picks a name and password and is in.

Any other email is refused by the database (`0005_invite_only.sql`), not only by the
page. Removing a *waiting* authorization stops that email from signing up. Removing
an authorization doesn't delete an account that already exists: to remove a student
completely, delete the user in Supabase **Authentication → Users**.

Deleting a book, chapter, page, quiz or question keeps the students' history and totals.
Deleting a page moves its quizzes to the previous page.
Unpublishing hides the book from the library but keeps everyone's progress.

## How the data is protected

* RLS is on for every table. Students read published content and **only their own**
  progress and statistics. Admins read everything.
* Students can't write statistics, progress or answers directly. The browser calls
  `SECURITY DEFINER` functions (`record_page_read`, `submit_quiz_answer`, …) that act
  only for the signed-in user and validate every value.
* Correct quiz answers are in `quiz_answer_keys`, which only admins can read. A
  student sees the correct option only after answering. The first answer to each
  question is final.
* Admin-only functions check `is_admin()` in the database, so hiding admin screens
  in the browser is a convenience, not the protection.

## Reading speed, sessions and streaks

See **[docs/WPM.md](docs/WPM.md)**. In short: time is measured between presses of
*Next*, paused whenever the student isn't reading, very fast clicks and long breaks
are left out, each chapter is stored once per read-through, and average WPM = measured
words ÷ measured minutes. A day counts for the streak when the student
finishes a chapter and gets more than half of its questions right (a chapter with no
questions counts just by being finished), in the student's own time zone. A chapter is saved when its last sentence is
read; the admin **Preview** never saves anything.

### Checking or clearing reading data

Both scripts are run in the Supabase **SQL Editor**:

- `supabase/maintenance/diagnostics.sql` (read-only): what has been recorded for each
  account (chapters read, minutes, books, streak) and whether each book is published.
- `supabase/maintenance/reset_reading_data.sql`: erases every account's reading
  history (chapters read, progress, quiz attempts). Accounts, books and quizzes stay.
  Meant for the test phase; it cannot be undone.

## Tests

```bash
node --test tests/*.test.mjs   # word counting, sentence splitting, WPM rules
supabase/tests/run.sh          # database: RLS, grants, functions, streaks, regressions (needs local PostgreSQL)
tests/e2e/run.sh               # full flows in headless Chrome, incl. keyboard/focus regressions (see the script header)
```

The database and end-to-end tests use a throwaway local database. They never touch
a Supabase project. The end-to-end harness (`tests/e2e/server.mjs`) imitates the
small part of the Supabase API the app uses, and runs every query as the signed-in
user so RLS applies.

## Out of scope (by design)

Audio/narration, text-to-speech, native mobile apps, games beyond quizzes, a visible
reading stopwatch, and producing or registering the books' content.

## License

MIT — see `LICENSE`.
