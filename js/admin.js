/* ==========================================================================
   Reading Platform — admin dashboard
   --------------------------------------------------------------------------
   This page only hides admin screens from non-admins for convenience; the
   real protection is in the database (RLS policies + is_admin() checks in
   every admin function), so a student calling the API directly gets nothing.
   Routes:
     #/dashboard
     #/books   #/books/new   #/books/<id>   #/books/<id>/pages   #/books/<id>/quiz
     #/students   #/students/<id>
   ========================================================================== */
import { isConfigured } from "./lib/supabase.js";
import * as api from "./lib/api.js";
import {
  $, $$, esc, ICON, cover, toast, ageLabel, formatDuration, formatNumber, formatDate, timeAgo,
  loadingView, errorView, emptyView, initTheme, setTheme, currentTheme, notConfiguredView,
  focusDialog, restoreFocus, trapTab,
} from "./lib/util.js";
import { countWords, splitSentences } from "./lib/text.js";
import { statsDashboard, attemptReview } from "./lib/stats-view.js";

initTheme();

const state = { session: null, profile: null, route: [], data: null, token: 0, studentSearch: "", dirty: false };
const app = () => document.getElementById("app");

/* ==========================================================================
   Router
   ========================================================================== */
async function route() {
  if (state.dirty && !confirm("You have unsaved changes. Leave without saving?")) {
    history.replaceState(null, "", state.lastHash);
    return;
  }
  state.dirty = false;
  state.lastHash = location.hash;
  if (!state.session) return renderLogin();
  if (state.profile?.role !== "admin") return renderNoAccess();

  const parts = (location.hash || "#/dashboard").replace(/^#\/?/, "").split("/").filter(Boolean);
  state.route = parts.length ? parts : ["dashboard"];
  const token = ++state.token;
  const [section, id, tab] = state.route;
  render(loadingView());
  try {
    let data;
    if (section === "dashboard") data = await Promise.all([api.admin.overview(), api.admin.students(), api.admin.books()]);
    else if (section === "books" && !id) data = await api.admin.books();
    else if (section === "books" && id === "new") data = null;
    else if (section === "books") data = await api.admin.book(id);
    else if (section === "students" && !id) {
      const [students, invites] = await Promise.all([api.admin.students(), api.admin.invites()]);
      data = { students, invites };
    }
    else if (section === "students") data = await api.getStats(id);
    else { location.hash = "#/dashboard"; return; }
    if (token !== state.token) return;
    state.data = data;
    renderRoute(section, id, tab);
  } catch (err) {
    if (token !== state.token) return;
    render(errorView(err.message));
  }
}
window.addEventListener("hashchange", route);
window.addEventListener("beforeunload", (e) => { if (state.dirty) { e.preventDefault(); e.returnValue = ""; } });

/* Re-fetch the current book after a change, keeping the scroll position. */
async function reloadBook() {
  const y = window.scrollY;
  const [, id, tab] = state.route;
  try {
    state.data = await api.admin.book(id);
    renderRoute("books", id, tab);
    window.scrollTo(0, y);
  } catch (err) {
    toast(err.message, "error");
  }
}

function renderRoute(section, id, tab) {
  if (section === "dashboard") return render(dashboardPage());
  if (section === "books" && !id) return render(booksPage());
  if (section === "books" && id === "new") return render(bookEditorPage(null));
  if (section === "books") return render(bookEditorPage(tab || "details"));
  if (section === "students" && !id) return render(studentsPage());
  if (section === "students") return render(studentPage());
}

/* Re-renders keep keyboard focus on the same control (move up/down, tabs…). */
function focusKey(el) {
  if (!el || el === document.body) return null;
  for (const a of ["data-a", "data-input"]) {
    const v = el.getAttribute?.(a);
    if (v) return `[${a}="${v}"]${el.dataset.id ? `[data-id="${el.dataset.id}"]` : ""}`;
  }
  return null;
}
function render(body) {
  const sec = state.route[0];
  const key = focusKey(document.activeElement);
  const nav = (id, label, icon) =>
    `<a href="#/${id}" class="nav-link ${sec === id ? "active" : ""}" ${sec === id ? 'aria-current="page"' : ""} title="${label}">${icon}<span>${label}</span></a>`;
  app().innerHTML = `
  <header class="topbar admin-top">
    <a href="#/dashboard" class="brand" aria-label="Admin dashboard"><span class="brand-mark">${ICON.shield(18)}</span><span class="brand-name">Admin</span></a>
    <nav class="nav" aria-label="Admin">
      ${nav("dashboard", "Dashboard", ICON.chart(18))}
      ${nav("books", "Books", ICON.library(18))}
      ${nav("students", "Students", ICON.users(18))}
      <a class="nav-link" href="index.html" title="Student app">${ICON.book(18)}<span>Student app</span></a>
      <button class="icon-btn" data-a="theme" aria-label="Toggle dark mode" title="Toggle dark mode">${currentTheme() === "dark" ? ICON.sun(18) : ICON.moon(18)}</button>
      <button class="icon-btn" data-a="sign-out" aria-label="Log out" title="Log out">${ICON.logout(18)}</button>
    </nav>
  </header>
  <main class="page admin">${body}</main>
  <div id="modal-root"></div>`;
  if (key) $(key)?.focus({ preventScroll: true });
}

/* ==========================================================================
   Sign in / no access
   ========================================================================== */
function renderLogin() {
  app().innerHTML = `<main class="auth-page">
    <a class="brand auth-brand" href="index.html"><span class="brand-mark">${ICON.shield(18)}</span><span class="brand-name">Reading Platform · Admin</span></a>
    <div class="auth-card"><h1>Admin sign in</h1>
      <form data-form="login" novalidate>
        <label class="field"><span>Email</span><input name="email" type="email" autocomplete="email" required></label>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required></label>
        <p class="form-error" role="alert"></p>
        <button class="btn btn-primary btn-block" type="submit">Sign in</button>
      </form>
      <p class="auth-links"><a href="index.html#/forgot">Forgot your password?</a></p>
    </div></main>`;
}
function renderNoAccess() {
  app().innerHTML = `<main class="auth-page"><div class="auth-card">
    <h1>No access</h1><p class="muted">This area is only for the platform administrator.</p>
    <p class="auth-links"><a href="index.html">Go to the student app</a> · <button class="link-btn" data-a="sign-out">Log out</button></p>
  </div></main>`;
}

/* ==========================================================================
   Dashboard
   ========================================================================== */
const tile = (label, value, sub = "") =>
  `<div class="tile"><span class="tile-label">${label}</span><span class="tile-value">${value}</span>${sub ? `<span class="tile-sub">${sub}</span>` : ""}</div>`;

function dashboardPage() {
  const [o, students, books] = state.data;
  const recent = students.filter((s) => s.last_read_at).slice(0, 6);
  return `
  <div class="section-head page-title"><h1>Dashboard</h1>
    <a class="btn btn-primary btn-sm" href="#/books/new">${ICON.plus(16)} New book</a></div>
  <div class="tiles">
    ${tile("Students", o.students, `${o.active_students_7d} read in the last 7 days`)}
    ${tile("Books published", o.books_published, `${o.books_draft} draft${o.books_draft === 1 ? "" : "s"}`)}
    ${tile("Pages read", formatNumber(o.pages_read_7d), "last 7 days")}
    ${tile("Words read", formatNumber(o.words_read_7d), "last 7 days")}
    ${tile("Quizzes done", o.quiz_attempts_7d, "last 7 days")}
  </div>
  <div class="stats-grid two">
    <section class="panel"><div class="panel-head"><h3>Recent readers</h3><a class="link-btn" href="#/students">All students</a></div>
      ${recent.length ? `<div class="table-wrap"><table class="table"><tbody>${recent.map((s) => `
        <tr class="row-link" data-href="#/students/${s.id}"><td><a class="row-title" href="#/students/${s.id}">${esc(s.full_name || s.email)}</a></td>
        <td class="num">${s.avg_wpm ?? "—"} WPM</td><td class="muted">${timeAgo(s.last_read_at)}</td></tr>`).join("")}</tbody></table></div>`
        : emptyView("No reading activity yet")}
    </section>
    <section class="panel dash-books"><div class="panel-head"><h3>Books</h3><a class="link-btn" href="#/books">Manage books</a></div>
      ${books.length ? `<div class="table-wrap"><table class="table"><tbody>${books.slice(0, 6).map((b) => `
        <tr class="row-link" data-href="#/books/${b.id}"><td><div class="book-cell">${cover(b, "cover-xs")}<a class="row-title" href="#/books/${b.id}">${esc(b.title)}</a></div></td>
        <td>${statusPill(b.status)}</td><td class="num">${b.page_count} pages</td></tr>`).join("")}</tbody></table></div>`
        : emptyView("No books yet", "", `<a class="btn btn-primary btn-sm" href="#/books/new">${ICON.plus(16)} Add the first book</a>`)}
    </section>
  </div>`;
}

const statusPill = (s) => (s === "published" ? `<span class="pill pill-ok">${ICON.check(13)} Published</span>` : `<span class="pill pill-draft">Draft</span>`);

/* ==========================================================================
   Books list
   ========================================================================== */
function booksPage() {
  const books = state.data;
  const rows = books.map((b) => `
    <tr class="row-link" data-href="#/books/${b.id}">
      <td><div class="book-cell">${cover(b, "cover-xs")}<span><a class="row-title" href="#/books/${b.id}">${esc(b.title)}</a>${b.author ? `<small class="muted block">${esc(b.author)}</small>` : ""}</span></div></td>
      <td>${statusPill(b.status)}</td>
      <td>${esc(ageLabel(b))}</td>
      <td class="num">${b.page_count}</td>
      <td class="num">${formatNumber(b.word_count)}</td>
      <td>${b.quiz ? `${b.quiz.count} question${b.quiz.count === 1 ? "" : "s"} · ${b.quiz.status === "published" ? "live" : "draft"}` : '<span class="muted">—</span>'}</td>
      <td class="muted nowrap">${formatDate(b.updated_at)}</td>
    </tr>`).join("");
  return `
  <div class="section-head page-title"><h1>Books</h1>
    <a class="btn btn-primary btn-sm" href="#/books/new">${ICON.plus(16)} New book</a></div>
  ${books.length ? `<section class="panel"><div class="table-wrap"><table class="table">
    <thead><tr><th>Book</th><th>Status</th><th>Age</th><th class="num">Pages</th><th class="num">Words</th><th>Quiz</th><th>Updated</th></tr></thead>
    <tbody>${rows}</tbody></table></div></section>`
    : emptyView("No books yet", "Create a book, add its pages and publish it when it's ready.", `<a class="btn btn-primary" href="#/books/new">${ICON.plus(18)} New book</a>`)}`;
}

/* ==========================================================================
   Book editor
   ========================================================================== */
function bookEditorPage(tab) {
  const isNew = tab === null;
  const d = isNew ? { book: { title: "", author: "", description: "", age_min: null, age_max: null, cover_color: "#BFE3EE", status: "draft" }, chapters: [], pages: [], quiz: null, questions: [] } : state.data;
  const b = d.book;
  const tabLink = (id, label, icon, count) =>
    `<a class="tab ${tab === id ? "on" : ""}" href="#/books/${b.id}${id === "details" ? "" : "/" + id}">${icon} ${label}${count != null ? ` <span class="count">${count}</span>` : ""}</a>`;
  const head = isNew ? `<div class="section-head page-title"><h1>New book</h1></div>` : `
    <div class="editor-head">
      <a class="link-btn" href="#/books">${ICON.left(16)} Books</a>
      <div class="editor-title">
        ${cover(b, "cover-xs")}
        <div><h1>${esc(b.title)}</h1><div class="editor-meta">${statusPill(b.status)} <span class="muted">${b.page_count} pages · ${formatNumber(b.word_count)} words</span></div></div>
      </div>
      <div class="editor-actions">
        <a class="btn btn-ghost btn-sm" href="index.html#/preview/${b.id}" target="_blank" rel="noopener" ${b.page_count ? "" : 'aria-disabled="true" data-a="need-pages"'}>${ICON.eye(16)} Preview</a>
        ${b.status === "published"
          ? `<button class="btn btn-ghost btn-sm" data-a="unpublish">Unpublish</button>`
          : `<button class="btn btn-success btn-sm" data-a="publish">${ICON.check(16)} Publish</button>`}
      </div>
    </div>
    <nav class="tabs">
      ${tabLink("details", "Details", ICON.edit(16))}
      ${tabLink("pages", "Pages", ICON.page(16), d.pages.length)}
      ${tabLink("quiz", "Quiz", ICON.quiz(16), d.questions.length)}
    </nav>`;
  let body;
  if (isNew || tab === "details") body = detailsForm(b, isNew);
  else if (tab === "pages") body = pagesEditor(d);
  else body = quizEditor(d);
  return head + body;
}

function detailsForm(b, isNew) {
  const num = (v) => (v == null ? "" : v);
  return `
  <div class="details-grid">
    <form class="panel form-panel" data-form="book" novalidate>
      <label class="field"><span>Title *</span><input name="title" value="${esc(b.title)}" maxlength="200" required></label>
      <label class="field"><span>Author</span><input name="author" value="${esc(b.author)}" maxlength="200"></label>
      <label class="field"><span>Description <small class="muted">— shown in the library</small></span><textarea name="description" rows="5" maxlength="5000">${esc(b.description)}</textarea></label>
      <div class="field-row">
        <label class="field"><span>Age from</span><input name="age_min" type="number" min="0" max="99" value="${num(b.age_min)}"></label>
        <label class="field"><span>Age to</span><input name="age_max" type="number" min="0" max="99" value="${num(b.age_max)}"></label>
        <label class="field"><span>Card colour</span><input name="cover_color" type="color" value="${esc(b.cover_color)}"></label>
      </div>
      <p class="form-error" role="alert"></p>
      <div class="form-actions">
        <button class="btn btn-primary" type="submit">${isNew ? "Create book" : "Save details"}</button>
        ${isNew ? `<a class="btn btn-ghost" href="#/books">Cancel</a>` : ""}
      </div>
    </form>
    ${isNew ? `<div class="panel muted">After creating the book you can upload a cover, add chapters and pages, and write the quiz. New books start as drafts: students only see them after you publish.</div>` : `
    <div class="side-col">
      <section class="panel cover-panel">
        <h3>Cover</h3>
        ${cover(b, "cover-edit")}
        <label class="btn btn-ghost btn-sm file-btn">${ICON.image(16)} ${b.cover_path ? "Replace image" : "Upload image"}
          <input type="file" class="visually-hidden" accept="image/jpeg,image/png,image/webp" data-input="cover"></label>
        ${b.cover_path ? `<button class="link-btn" data-a="remove-cover">Remove image</button>` : ""}
        <p class="muted small">JPG, PNG or WebP, up to 5 MB. Portrait (3:4) works best. Without an image, the card colour and title are shown.</p>
      </section>
      <section class="panel danger-zone">
        <h3>Delete book</h3>
        <p class="muted small">Removes the book, its pages and quiz. Students' reading history and statistics are kept.</p>
        <button class="btn btn-danger btn-sm" data-a="delete-book">${ICON.trash(16)} Delete book</button>
      </section>
    </div>`}
  </div>`;
}

function readBookForm(form) {
  const f = Object.fromEntries(new FormData(form));
  const toAge = (v) => (v === "" || v == null ? null : Number(v));
  const out = {
    title: (f.title || "").trim(),
    author: (f.author || "").trim(),
    description: (f.description || "").trim(),
    age_min: toAge(f.age_min),
    age_max: toAge(f.age_max),
    cover_color: f.cover_color,
  };
  if (!out.title) throw new Error("The title is required.");
  for (const k of ["age_min", "age_max"]) if (out[k] != null && (!Number.isInteger(out[k]) || out[k] < 0 || out[k] > 99)) throw new Error("Ages must be whole numbers between 0 and 99.");
  if (out.age_min != null && out.age_max != null && out.age_min > out.age_max) throw new Error("'Age from' must be lower than 'Age to'.");
  return out;
}

/* ---------- Pages ---------- */
function pagesEditor(d) {
  const pagesByChapter = new Map(d.chapters.map((c) => [c.id, []]));
  d.pages.slice().sort((a, b) => a.position - b.position).forEach((p) => pagesByChapter.get(p.chapter_id)?.push(p));
  let n = 0;
  const chapters = d.chapters.map((c, ci) => {
    const pages = pagesByChapter.get(c.id);
    const words = pages.reduce((a, p) => a + p.word_count, 0);
    return `
    <section class="panel chapter-card" data-chapter="${c.id}">
      <div class="chapter-head">
        <span class="ch-icon">${ci + 1}</span>
        <input class="input chapter-title" value="${esc(c.title)}" placeholder="Chapter ${ci + 1} title" data-input="chapter-title" data-id="${c.id}" maxlength="200" aria-label="Chapter ${ci + 1} title">
        <span class="muted small nowrap">${pages.length} page${pages.length === 1 ? "" : "s"} · ${formatNumber(words)} words</span>
        <div class="row-actions">
          <button class="icon-btn" data-a="chapter-up" data-id="${c.id}" ${ci === 0 ? "disabled" : ""} aria-label="Move chapter up">${ICON.up(16)}</button>
          <button class="icon-btn" data-a="chapter-down" data-id="${c.id}" ${ci === d.chapters.length - 1 ? "disabled" : ""} aria-label="Move chapter down">${ICON.down(16)}</button>
          <button class="icon-btn danger" data-a="chapter-delete" data-id="${c.id}" aria-label="Delete chapter">${ICON.trash(16)}</button>
        </div>
      </div>
      <ol class="page-list">
        ${pages.map((p, pi) => { n++; return `
        <li class="page-row">
          <span class="page-num">${n}</span>
          <button class="page-snippet" data-a="page-edit" data-id="${p.id}"><span>${esc(p.content.slice(0, 180))}${p.content.length > 180 ? "…" : ""}</span><small class="muted">${p.word_count} words</small></button>
          <div class="row-actions">
            <button class="icon-btn" data-a="page-up" data-id="${p.id}" ${pi === 0 ? "disabled" : ""} aria-label="Move page up">${ICON.up(16)}</button>
            <button class="icon-btn" data-a="page-down" data-id="${p.id}" ${pi === pages.length - 1 ? "disabled" : ""} aria-label="Move page down">${ICON.down(16)}</button>
            ${d.chapters.length > 1 ? `<select class="input move-select" data-input="page-move" data-id="${p.id}" aria-label="Move to chapter">
              <option value="">Move to…</option>${d.chapters.filter((x) => x.id !== c.id).map((x) => `<option value="${x.id}">Chapter ${d.chapters.indexOf(x) + 1}${x.title ? ": " + esc(x.title) : ""}</option>`).join("")}
            </select>` : ""}
            <button class="icon-btn" data-a="page-edit" data-id="${p.id}" aria-label="Edit page">${ICON.edit(16)}</button>
            <button class="icon-btn danger" data-a="page-delete" data-id="${p.id}" aria-label="Delete page">${ICON.trash(16)}</button>
          </div>
        </li>`; }).join("")}
      </ol>
      <button class="btn btn-ghost btn-sm" data-a="page-add" data-chapter="${c.id}">${ICON.plus(16)} Add page</button>
    </section>`;
  }).join("");
  return `
    <p class="muted help">Students read one page at a time and press <b>Next</b> to continue — reading speed is measured between those clicks. Pages of 50–200 words work well. Use line breaks to separate paragraphs.</p>
    ${d.chapters.length ? chapters : emptyView("No chapters yet", "Every page belongs to a chapter. Even a short text needs one.")}
    <button class="btn btn-primary" data-a="chapter-add">${ICON.plus(18)} Add chapter</button>`;
}

function pageModal(page, chapterId) {
  const text = page?.content || "";
  openModal(page ? "Edit page" : "New page", `
    <form data-form="page" data-id="${page?.id || ""}" data-chapter="${chapterId}" novalidate>
      <label class="field"><span>Page text</span>
        <textarea name="content" rows="12" maxlength="20000" data-input="page-text" placeholder="Type or paste the text of this page…">${esc(text)}</textarea></label>
      <p class="muted small page-counter"></p>
      <details class="split-preview"><summary>How "One sentence" mode will split this page</summary><ol></ol></details>
      <p class="form-error" role="alert"></p>
      <div class="modal-foot">
        <button class="btn btn-ghost" type="button" data-a="close-modal">Cancel</button>
        <button class="btn btn-primary" type="submit">Save page</button>
      </div>
    </form>`, { wide: true });
  updatePageCounter();
}
function updatePageCounter() {
  const ta = $("textarea[data-input=page-text]");
  if (!ta) return;
  const sentences = splitSentences(ta.value);
  $(".page-counter").textContent = `${countWords(ta.value)} words · ${sentences.length} sentence${sentences.length === 1 ? "" : "s"} · ~${Math.max(1, Math.round(countWords(ta.value) / 100 * 60))} s at 100 WPM`;
  $(".split-preview ol").innerHTML = sentences.map((s) => `<li>${esc(s)}</li>`).join("");
}

/* ---------- Quiz ---------- */
function quizEditor(d) {
  const pageNo = new Map();
  const ordered = orderedPages(d);
  ordered.forEach((p, i) => pageNo.set(p.id, i + 1));
  const q = d.quiz;
  const questions = d.questions;
  const placement = (x) => (x.page_id && pageNo.has(x.page_id) ? `After page ${pageNo.get(x.page_id)}` : "End of book");
  const list = questions.map((x, i) => `
    <li class="panel question-card">
      <div class="question-head">
        <span class="ch-icon">${i + 1}</span>
        <div class="question-body">
          <p class="question-prompt">${esc(x.prompt)}</p>
          <p class="muted small">${placement(x)}${!x.correct_option_id || x.options.length < 2 ? ' · <b class="warn">incomplete</b>' : ""}</p>
          <ul class="option-list">${x.options.map((o) => `<li class="${o.id === x.correct_option_id ? "is-key" : ""}">${o.id === x.correct_option_id ? ICON.check(14) : ""}${esc(o.text)}</li>`).join("")}</ul>
        </div>
        <div class="row-actions">
          <button class="icon-btn" data-a="q-up" data-id="${x.id}" ${i === 0 ? "disabled" : ""} aria-label="Move question up">${ICON.up(16)}</button>
          <button class="icon-btn" data-a="q-down" data-id="${x.id}" ${i === questions.length - 1 ? "disabled" : ""} aria-label="Move question down">${ICON.down(16)}</button>
          <button class="icon-btn" data-a="q-edit" data-id="${x.id}" aria-label="Edit question">${ICON.edit(16)}</button>
          <button class="icon-btn danger" data-a="q-delete" data-id="${x.id}" aria-label="Delete question">${ICON.trash(16)}</button>
        </div>
      </div>
    </li>`).join("");
  return `
    <div class="quiz-bar panel">
      <div><b>Quiz status:</b> ${q ? (q.status === "published" ? `<span class="pill pill-ok">${ICON.check(13)} Live for students</span>` : `<span class="pill pill-draft">Draft — hidden from students</span>`) : `<span class="muted">no questions yet</span>`}
        ${d.book.status !== "published" ? `<p class="muted small">The book itself is still a draft, so students can't see the quiz yet either.</p>` : ""}</div>
      <div class="editor-actions">
        ${questions.length ? `<a class="btn btn-ghost btn-sm" href="index.html#/preview/${d.book.id}" target="_blank" rel="noopener">${ICON.eye(16)} Preview with quiz</a>` : ""}
        ${q && questions.length ? (q.status === "published"
          ? `<button class="btn btn-ghost btn-sm" data-a="quiz-unpublish">Unpublish quiz</button>`
          : `<button class="btn btn-success btn-sm" data-a="quiz-publish">${ICON.check(16)} Publish quiz</button>`) : ""}
      </div>
    </div>
    <p class="muted help">Questions placed <b>after a page</b> appear as a quick check right after the student reads it. <b>End of book</b> questions appear after the last page. Every answer is saved; students can retake the whole quiz after finishing the book.</p>
    ${questions.length ? `<ol class="question-list">${list}</ol>` : emptyView("No questions yet")}
    <button class="btn btn-primary" data-a="q-add" ${ordered.length ? "" : "disabled"}>${ICON.plus(18)} Add question</button>
    ${ordered.length ? "" : `<p class="muted small">Add pages first, so questions can be placed after them.</p>`}`;
}

function orderedPages(d) {
  const chPos = new Map(d.chapters.map((c) => [c.id, c.position]));
  return d.pages.slice().sort((a, b) => chPos.get(a.chapter_id) - chPos.get(b.chapter_id) || a.position - b.position);
}

function questionModal(q) {
  const d = state.data;
  const pages = orderedPages(d);
  const options = q ? q.options.map((o) => ({ text: o.text, correct: o.id === q.correct_option_id })) : [{ text: "", correct: true }, { text: "", correct: false }, { text: "", correct: false }];
  const opt = (o, i) => `
    <div class="option-edit">
      <label class="correct-pick"><input type="radio" name="correct" value="${i}" ${o.correct ? "checked" : ""} aria-label="Option ${i + 1} is correct"></label>
      <input class="input" name="option" value="${esc(o.text)}" maxlength="500" placeholder="Option ${i + 1}" aria-label="Option ${i + 1}">
      <button type="button" class="icon-btn danger" data-a="q-option-remove" aria-label="Remove option">${ICON.close(16)}</button>
    </div>`;
  openModal(q ? "Edit question" : "New question", `
    <form data-form="question" data-id="${q?.id || ""}" novalidate>
      <label class="field"><span>Question</span><textarea name="prompt" rows="2" maxlength="1000" required>${esc(q?.prompt || "")}</textarea></label>
      <label class="field"><span>When to ask it</span>
        <select name="page_id">
          <option value="">At the end of the book</option>
          ${pages.map((p, i) => `<option value="${p.id}" ${q?.page_id === p.id ? "selected" : ""}>After page ${i + 1} — ${esc(p.content.slice(0, 60))}${p.content.length > 60 ? "…" : ""}</option>`).join("")}
        </select></label>
      <div class="field"><span>Options <small class="muted">— mark the correct one</small></span>
        <div class="option-edits">${options.map(opt).join("")}</div>
        <button type="button" class="link-btn" data-a="q-option-add">${ICON.plus(14)} Add option</button>
      </div>
      <p class="form-error" role="alert"></p>
      <div class="modal-foot">
        <button class="btn btn-ghost" type="button" data-a="close-modal">Cancel</button>
        <button class="btn btn-primary" type="submit">Save question</button>
      </div>
    </form>`, { wide: true });
  syncOptionButtons();
}
function syncOptionButtons() {
  const rows = $$(".option-edit");
  rows.forEach((r, i) => {
    $("input[type=radio]", r).value = i;
    $("input[type=radio]", r).setAttribute("aria-label", `Option ${i + 1} is correct`);
    $("input[name=option]", r).placeholder = `Option ${i + 1}`;
    $("input[name=option]", r).setAttribute("aria-label", `Option ${i + 1}`);
    $("[data-a=q-option-remove]", r).disabled = rows.length <= 2;
  });
  const add = $("[data-a=q-option-add]");
  if (add) add.hidden = rows.length >= 6;
}

/* ==========================================================================
   Students
   ========================================================================== */
function studentsPage() {
  const { students, invites } = state.data;
  const q = state.studentSearch.trim().toLowerCase();
  const list = students.filter((s) => !q || `${s.full_name} ${s.email}`.toLowerCase().includes(q));
  const rows = list.map((s) => `
    <tr class="row-link" data-href="#/students/${s.id}">
      <td><a class="row-title" href="#/students/${s.id}">${esc(s.full_name || s.email || "—")}</a><small class="muted block">${esc(s.email || "")}</small></td>
      <td class="num">${s.avg_wpm ?? "—"}</td>
      <td class="num">${formatNumber(s.words)}</td>
      <td class="num">${formatDuration(s.active_ms)}</td>
      <td class="num">${s.books_completed}</td>
      <td class="num">${s.current_streak}</td>
      <td class="num">${s.quiz_avg != null ? s.quiz_avg + "%" : "—"}</td>
      <td class="muted nowrap">${timeAgo(s.last_read_at)}</td>
      <td class="muted nowrap">${formatDate(s.created_at)}</td>
    </tr>`).join("");
  const pending = invites.filter((i) => !i.used_at).length;
  return `
  <div class="section-head page-title"><h1>Students</h1><span class="muted">${students.length} registered · ${pending} waiting to sign up</span></div>
  ${invitePanel(invites)}
  <h2 class="sub-title">Registered students</h2>
  ${students.length ? `
  <input class="search" type="search" placeholder="Search by name or email…" value="${esc(state.studentSearch)}" data-input="student-search" aria-label="Search students">
  <section class="panel"><div class="table-wrap"><table class="table">
    <thead><tr><th>Student</th><th class="num">Avg WPM</th><th class="num">Words</th><th class="num">Time</th><th class="num">Books</th><th class="num">Streak</th><th class="num">Quiz</th><th>Last read</th><th>Joined</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="9" class="muted center">No students match "${esc(state.studentSearch)}".</td></tr>`}</tbody></table></div></section>`
  : emptyView("No students yet", "A student appears here after creating an account with an email you authorized.")}`;
}

/* Sign-up link with the email filled in, to send to the student. */
const signupLink = (email) =>
  `${location.origin}${location.pathname.replace(/admin\.html$/, "")}#/signup?email=${encodeURIComponent(email)}`;

function invitePanel(invites) {
  const rows = invites.map((i) => `
    <tr>
      <td><b>${esc(i.email)}</b>${i.full_name ? `<small class="muted block">${esc(i.full_name)}</small>` : ""}</td>
      <td>${i.used_at
        ? `<span class="pill pill-ok">${ICON.check(13)} Account created</span>`
        : `<span class="pill pill-draft">Waiting to sign up</span>`}</td>
      <td class="muted nowrap">${formatDate(i.created_at)}</td>
      <td class="row-actions">${i.used_at
        ? (i.user_id ? `<a class="link-btn" href="#/students/${i.user_id}">View stats</a>` : "")
        : `<button class="btn btn-ghost btn-sm" data-a="invite-copy" data-email="${esc(i.email)}">${ICON.copy(14)} Copy sign-up link</button>
           <button class="icon-btn danger" data-a="invite-remove" data-email="${esc(i.email)}" aria-label="Remove authorization for ${esc(i.email)}">${ICON.trash(16)}</button>`}</td>
    </tr>`).join("");
  return `
  <section class="panel invite-panel">
    <div class="panel-head"><h3>Authorized emails</h3><span class="muted small">Only these emails can create an account.</span></div>
    <form class="invite-form" data-form="invite" novalidate>
      <label class="field"><span>Student email(s) <small class="muted">— one per line, or separated by commas</small></span>
        <textarea name="emails" rows="3" placeholder="aluno@exemplo.com" required></textarea></label>
      <label class="field"><span>Student name <small class="muted">— optional, when adding one email</small></span>
        <input name="full_name" maxlength="120"></label>
      <button class="btn btn-primary" type="submit">${ICON.plus(16)} Authorize</button>
      <p class="form-error" role="alert"></p>
    </form>
    <p class="muted small">Then send the student the sign-up link: <code>${esc(signupLink("").replace(/\?email=$/, ""))}</code>. They choose their own password.</p>
    ${invites.length ? `<div class="table-wrap"><table class="table">
      <thead><tr><th>Email</th><th>Status</th><th>Authorized</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>` : ""}
  </section>`;
}

function studentPage() {
  const s = state.data;
  const p = s.profile;
  return `
  <div class="editor-head">
    <a class="link-btn" href="#/students">${ICON.left(16)} Students</a>
    <div class="editor-title"><span class="avatar avatar-lg">${esc((p.full_name || "?").charAt(0).toUpperCase())}</span>
      <div><h1>${esc(p.full_name || p.email)}</h1><div class="editor-meta muted">${esc(p.email || "")} · joined ${formatDate(p.created_at)} · ${esc(p.timezone)}</div></div></div>
  </div>
  ${statsDashboard(s, { reviewAction: "review-attempt" })}`;
}

/* ==========================================================================
   Modal & confirm
   ========================================================================== */
function openModal(title, html, { wide = false } = {}) {
  $("#modal-root").innerHTML = `<div class="overlay" data-a="close-modal-bg"><div class="modal ${wide ? "modal-wide" : ""}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div class="modal-head"><h2 id="modal-title">${esc(title)}</h2><button class="icon-btn" data-a="close-modal" aria-label="Close">${ICON.close(20)}</button></div>
    <div class="modal-content">${html}</div></div></div>`;
  document.body.classList.add("no-scroll");
  focusDialog($("#modal-root .modal"), "textarea, input:not([type=radio]), [data-a=confirm-no]");
}
function closeModal() {
  const root = $("#modal-root");
  if (root) root.innerHTML = "";
  document.body.classList.remove("no-scroll");
  restoreFocus();
}
function confirmDialog(title, message, okLabel = "Delete") {
  return new Promise((resolve) => {
    openModal(title, `<p>${message}</p><div class="modal-foot">
      <button class="btn btn-ghost" data-a="confirm-no">Cancel</button>
      <button class="btn btn-danger" data-a="confirm-yes">${esc(okLabel)}</button></div>`);
    confirmDialog.resolve = (v) => { closeModal(); resolve(v); };
  });
}

/* Runs an async admin action with button feedback and error toast. */
async function act(btn, fn, success) {
  if (btn) btn.disabled = true;
  try {
    await fn();
    if (success) toast(success);
    return true;
  } catch (err) {
    toast(err.message, "error");
    return false;
  } finally {
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

const swap = (arr, i, j) => { const a = arr.slice(); [a[i], a[j]] = [a[j], a[i]]; return a; };

/* ==========================================================================
   Events
   ========================================================================== */
document.addEventListener("click", async (e) => {
  const row = e.target.closest("tr.row-link");
  if (row && !e.target.closest("a,button,input,select")) { location.hash = row.dataset.href; return; }
  // data-a: admin controls; data-action: shared views (stats tables, error "Try again")
  const el = e.target.closest("[data-a],[data-action]");
  if (!el || el.disabled) return;
  const a = el.dataset.a || el.dataset.action;
  if (a === "close-modal-bg" && e.target !== el) return;
  const d = state.data;
  const id = el.dataset.id;

  switch (a) {
    case "theme":  // swap the icon only: re-rendering would wipe unsaved form edits
      setTheme(currentTheme() === "dark" ? "light" : "dark");
      el.innerHTML = currentTheme() === "dark" ? ICON.sun(18) : ICON.moon(18);
      break;
    case "sign-out": await api.auth.signOut().catch((err) => toast(err.message, "error")); break;
    case "retry": route(); break;
    case "close-modal": case "close-modal-bg":
      if (confirmDialog.resolve && $("[data-a=confirm-yes]")) { const r = confirmDialog.resolve; confirmDialog.resolve = null; r(false); }
      else closeModal();
      break;
    case "confirm-yes": case "confirm-no": { const r = confirmDialog.resolve; confirmDialog.resolve = null; r?.(a === "confirm-yes"); break; }
    case "need-pages": e.preventDefault(); toast("Add at least one page to preview the book."); break;

    /* --- book status --- */
    case "publish":
      if (await act(el, () => api.admin.saveBook(d.book.id, { status: "published" }), "Book published — students can see it now")) reloadBook();
      break;
    case "unpublish":
      if (!(await confirmDialog("Unpublish book?", "Students will no longer see this book in the library. Their progress and statistics are kept.", "Unpublish"))) return;
      if (await act(null, () => api.admin.saveBook(d.book.id, { status: "draft" }), "Book moved back to draft")) reloadBook();
      break;
    case "delete-book":
      if (!(await confirmDialog("Delete this book?", `<b>${esc(d.book.title)}</b>, its ${d.pages.length} pages and its quiz will be deleted permanently. Students' reading history and statistics are kept. This can't be undone.`))) return;
      if (await act(null, () => api.admin.deleteBook(d.book), "Book deleted")) { state.dirty = false; location.hash = "#/books"; }
      break;
    case "remove-cover":
      if (await act(el, async () => { await api.admin.removeCover(d.book); }, "Cover removed")) reloadBook();
      break;

    /* --- chapters --- */
    case "chapter-add":
      if (await act(el, () => api.admin.addChapter(d.book.id, ""), "Chapter added")) reloadBook();
      break;
    case "chapter-up": case "chapter-down": {
      const ids = d.chapters.map((c) => c.id), i = ids.indexOf(id), j = a === "chapter-up" ? i - 1 : i + 1;
      if (await act(el, () => api.admin.reorderChapters(d.book.id, swap(ids, i, j)))) reloadBook();
      break;
    }
    case "chapter-delete": {
      const count = d.pages.filter((p) => p.chapter_id === id).length;
      if (!(await confirmDialog("Delete chapter?", count ? `This chapter and its <b>${count} page${count === 1 ? "" : "s"}</b> will be deleted. Quiz questions placed after those pages move to the end of the book.` : "This empty chapter will be deleted."))) return;
      if (await act(null, () => api.admin.deleteChapter(id), "Chapter deleted")) reloadBook();
      break;
    }

    /* --- pages --- */
    case "page-add": pageModal(null, el.dataset.chapter); break;
    case "page-edit": { const p = d.pages.find((x) => x.id === id); if (p) pageModal(p, p.chapter_id); break; }
    case "page-up": case "page-down": {
      const p = d.pages.find((x) => x.id === id);
      const ids = d.pages.filter((x) => x.chapter_id === p.chapter_id).sort((x, y) => x.position - y.position).map((x) => x.id);
      const i = ids.indexOf(id), j = a === "page-up" ? i - 1 : i + 1;
      if (await act(el, () => api.admin.reorderPages(p.chapter_id, swap(ids, i, j)))) reloadBook();
      break;
    }
    case "page-delete":
      if (!(await confirmDialog("Delete page?", "The page will be deleted. Students' past reading of it stays in their statistics."))) return;
      if (await act(null, () => api.admin.deletePage(id), "Page deleted")) reloadBook();
      break;

    /* --- quiz --- */
    case "q-add": questionModal(null); break;
    case "q-edit": questionModal(d.questions.find((x) => x.id === id)); break;
    case "q-delete":
      if (!(await confirmDialog("Delete question?", "Answers students already gave stay in their history."))) return;
      if (await act(null, () => api.admin.deleteQuestion(id), "Question deleted")) reloadBook();
      break;
    case "q-up": case "q-down": {
      const ids = d.questions.map((x) => x.id), i = ids.indexOf(id), j = a === "q-up" ? i - 1 : i + 1;
      if (await act(el, () => api.admin.reorderQuestions(d.quiz.id, swap(ids, i, j)))) reloadBook();
      break;
    }
    case "q-option-add": {
      const wrap = $(".option-edits");
      const i = $$(".option-edit").length;
      wrap.insertAdjacentHTML("beforeend", `<div class="option-edit"><label class="correct-pick"><input type="radio" name="correct" value="${i}"></label><input class="input" name="option" maxlength="500"><button type="button" class="icon-btn danger" data-a="q-option-remove" aria-label="Remove option">${ICON.close(16)}</button></div>`);
      syncOptionButtons();
      $$(".option-edit input[name=option]").pop().focus();
      break;
    }
    case "q-option-remove": el.closest(".option-edit").remove(); syncOptionButtons(); break;
    case "quiz-publish":
      if (await act(el, () => api.admin.setQuizStatus(d.quiz.id, "published"), "Quiz published")) reloadBook();
      break;
    case "quiz-unpublish":
      if (await act(el, () => api.admin.setQuizStatus(d.quiz.id, "draft"), "Quiz moved back to draft")) reloadBook();
      break;

    /* --- students --- */
    case "invite-copy": {
      const link = signupLink(el.dataset.email);
      try { await navigator.clipboard.writeText(link); toast("Sign-up link copied — send it to the student"); }
      catch { prompt("Copy this link and send it to the student:", link); }
      break;
    }
    case "invite-remove": {
      const email = el.dataset.email;
      if (!(await confirmDialog("Remove authorization?", `<b>${esc(email)}</b> will no longer be able to create an account.`, "Remove"))) return;
      if (await act(null, () => api.admin.removeInvite(email), "Authorization removed")) {
        state.data.invites = state.data.invites.filter((i) => i.email !== email);
        render(studentsPage());
      }
      break;
    }
    case "review-attempt": {
      openModal("Quiz review", loadingView());
      try {
        const answers = await api.getAttemptAnswers(id);
        const c = $(".modal-content"); if (c) c.innerHTML = attemptReview(answers);
      } catch (err) {
        const c = $(".modal-content"); if (c) c.innerHTML = `<p class="form-error">${esc(err.message)}</p>`;
      }
      break;
    }
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target.closest("form[data-form]");
  if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form;
  const errorEl = $(".form-error", form);
  const btn = $("button[type=submit]", form);
  if (errorEl) errorEl.textContent = "";
  const fail = (err) => { if (errorEl) errorEl.textContent = err.message; btn.disabled = false; };
  btn.disabled = true;
  try {
    if (kind === "login") {
      const f = Object.fromEntries(new FormData(form));
      await api.auth.signIn({ email: (f.email || "").trim(), password: f.password || "" });
      return;
    }
    if (kind === "invite") {
      const emails = form.emails.value.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
      if (!emails.length) throw new Error("Type at least one email.");
      const r = await api.admin.authorizeEmails(emails, form.full_name.value.trim());
      const parts = [];
      if (r.added.length) parts.push(`${r.added.length} authorized`);
      if (r.already.length) parts.push(`${r.already.length} already on the list`);
      if (r.invalid.length) parts.push(`not valid: ${r.invalid.join(", ")}`);
      state.data.invites = await api.admin.invites();
      render(studentsPage());
      if (r.invalid.length) {  // keep the invalid ones in the box so they can be fixed
        $("textarea[name=emails]").value = r.invalid.join("\n");
      }
      toast(parts.join(" · ") || "Nothing to add", r.invalid.length ? "error" : "info");
      return;
    }
    if (kind === "book") {
      const fields = readBookForm(form);
      const isNew = state.route[1] === "new";
      const saved = await api.admin.saveBook(isNew ? null : state.data.book.id, fields);
      state.dirty = false;
      toast(isNew ? "Book created — now add its pages" : "Details saved");
      if (isNew) location.hash = `#/books/${saved.id}/pages`;
      else reloadBook();
      return;
    }
    if (kind === "page") {
      const content = form.content.value.trim();
      if (!content) throw new Error("The page can't be empty.");
      if (form.dataset.id) await api.admin.updatePage(form.dataset.id, { content });
      else await api.admin.addPage(form.dataset.chapter, content);
      closeModal();
      toast("Page saved");
      return reloadBook();
    }
    if (kind === "question") {
      const prompt = form.prompt.value.trim();
      const options = $$("input[name=option]", form).map((i) => i.value.trim());
      const checked = $("input[name=correct]:checked", form);
      if (!prompt) throw new Error("Write the question.");
      if (options.filter(Boolean).length < 2) throw new Error("Add at least two options.");
      if (!checked) throw new Error("Mark the correct option.");
      const correctIdx = Number(checked.value);
      if (!options[correctIdx]) throw new Error("The correct option can't be empty.");
      // drop empty options and re-map the correct index
      const kept = options.map((t, i) => ({ t, i })).filter((x) => x.t);
      const quiz = state.data.quiz || (await api.admin.ensureQuiz(state.data.book.id));
      await api.admin.saveQuestion(quiz.id, {
        id: form.dataset.id || null,
        prompt,
        page_id: form.page_id.value || null,
        options: kept.map((x) => x.t),
        correct_index: kept.findIndex((x) => x.i === correctIdx),
      });
      closeModal();
      toast("Question saved");
      return reloadBook();
    }
  } catch (err) {
    fail(err);
  }
});

document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.dataset.input === "page-text") updatePageCounter();
  if (t.dataset.input === "student-search") {
    state.studentSearch = t.value;
    const pos = t.selectionStart;
    render(studentsPage());
    const s = $("[data-input=student-search]");
    s.focus();
    s.setSelectionRange(pos, pos);
  }
  if (t.closest("form[data-form=book]")) state.dirty = true;
});

document.addEventListener("change", async (e) => {
  const t = e.target;
  if (t.dataset.input === "chapter-title") {
    const title = t.value.trim();
    await act(null, () => api.admin.renameChapter(t.dataset.id, title), "Chapter renamed");
    const ch = state.data.chapters.find((c) => c.id === t.dataset.id);
    if (ch) ch.title = title;
  }
  if (t.dataset.input === "page-move" && t.value) {
    if (await act(t, () => api.admin.updatePage(t.dataset.id, { chapter_id: t.value }), "Page moved")) reloadBook();
  }
  if (t.dataset.input === "cover" && t.files?.[0]) {
    const label = t.closest("label");
    label?.classList.add("is-busy");
    const ok = await act(null, () => api.admin.uploadCover(state.data.book, t.files[0]), "Cover uploaded");
    label?.classList.remove("is-busy");
    t.value = "";  // picking the same file again after an error must fire "change"
    if (ok) reloadBook();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Tab") trapTab(e, $("#modal-root .modal"));
  if (e.key === "Escape" && $("#modal-root")?.innerHTML) {
    if (confirmDialog.resolve && $("[data-a=confirm-yes]")) { const r = confirmDialog.resolve; confirmDialog.resolve = null; r(false); }
    else closeModal();
  }
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
    const form = $("#modal-root form");
    if (form) { e.preventDefault(); form.requestSubmit(); }
  }
  if (e.key === "Enter" && e.target.dataset?.input === "chapter-title") e.target.blur();
});

/* ==========================================================================
   Boot
   ========================================================================== */
async function setSession(session) {
  state.session = session;
  state.profile = null;
  if (!session) return;
  try { state.profile = await api.getMyProfile(session.user.id); }
  catch (err) { toast(err.message, "error"); }
}

async function boot() {
  if (!isConfigured) { app().innerHTML = notConfiguredView(); return; }
  app().innerHTML = loadingView();
  try { await setSession(await api.auth.session()); }
  catch (err) { app().innerHTML = errorView(err.message); return; }
  api.auth.onChange((event, session) => setTimeout(async () => {
    if (event === "SIGNED_IN" && session?.user?.id !== state.session?.user?.id) { await setSession(session); route(); }
    else if (event === "SIGNED_OUT") { await setSession(null); route(); }
    else if (event === "TOKEN_REFRESHED") state.session = session;
  }, 0));
  route();
}

boot();
