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
  focusDialog, restoreFocus, trapTab, flag, langSwitch, pickLang, setLangScheme, otherLang, LANGS,
} from "./lib/util.js";
import { countWords } from "./lib/text.js";
import { signupLink, inviteMessage } from "./lib/invite.js";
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
    else if (section === "students") {
      const [stats, language] = await Promise.all([api.getStats(id), api.admin.userLanguage(id)]);
      data = { ...stats, language };
    }
    else { location.hash = "#/dashboard"; return; }
    if (token !== state.token) return;
    state.data = data;
    state.animateNext = true;  // a new screen eases in (reloads after an edit don't)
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

const myLang = () => (state.profile?.default_language === "pt" ? "pt" : "en");

function renderRoute(section, id, tab) {
  // Colours follow the book being edited, otherwise the teacher's language.
  setLangScheme(section === "books" && id && id !== "new" ? state.data?.book?.language : myLang());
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
      <button class="lang-btn lang-btn-sm" data-a="my-lang" aria-label="My language: ${LANGS[myLang()].name}" title="My language: ${LANGS[myLang()].name}">${flag(myLang(), 26, 17)}</button>
      <button class="icon-btn" data-a="theme" aria-label="Toggle dark mode" title="Toggle dark mode">${currentTheme() === "dark" ? ICON.sun(18) : ICON.moon(18)}</button>
      <button class="icon-btn" data-a="sign-out" aria-label="Log out" title="Log out">${ICON.logout(18)}</button>
    </nav>
  </header>
  <main class="page admin${state.animateNext ? " enter" : ""}">${body}</main>
  <div id="modal-root"></div>`;
  state.animateNext = false;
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
    ${tile("Chapters read", formatNumber(o.pages_read_7d), "last 7 days")}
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
        <tr class="row-link" data-href="#/books/${b.id}"><td class="lang-cell">${flag(b.language, 24, 16)}</td><td><div class="book-cell">${cover(b, "cover-xs")}<a class="row-title" href="#/books/${b.id}">${esc(b.title)}</a></div></td>
        <td>${statusPill(b.status)}</td><td class="num">${b.page_count} ch.</td></tr>`).join("")}</tbody></table></div>`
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
      <td class="lang-cell">${flag(b.language, 24, 16)}</td>
      <td><div class="book-cell">${cover(b, "cover-xs")}<span><a class="row-title" href="#/books/${b.id}">${esc(b.title)}</a>${b.author ? `<small class="muted block">${esc(b.author)}</small>` : ""}</span></div></td>
      <td data-label="Status">${statusPill(b.status)}</td>
      <td data-label="Age">${esc(ageLabel(b))}</td>
      <td class="num" data-label="Chapters">${b.page_count}</td>
      <td class="num" data-label="Words">${formatNumber(b.word_count)}</td>
      <td data-label="Quiz">${b.quiz ? `${b.quiz.count} question${b.quiz.count === 1 ? "" : "s"} · ${b.quiz.status === "published" ? "live" : "draft"}` : '<span class="muted">—</span>'}</td>
      <td class="muted nowrap" data-label="Updated">${formatDate(b.updated_at)}</td>
    </tr>`).join("");
  return `
  <div class="section-head page-title"><h1>Books</h1>
    <a class="btn btn-primary btn-sm" href="#/books/new">${ICON.plus(16)} New book</a></div>
  ${books.length ? `<section class="panel"><div class="table-wrap"><table class="table table-stack">
    <thead><tr><th class="lang-cell"><span class="visually-hidden">Language</span></th><th>Book</th><th>Status</th><th>Age</th><th class="num">Chapters</th><th class="num">Words</th><th>Quiz</th><th>Updated</th></tr></thead>
    <tbody>${rows}</tbody></table></div></section>`
    : emptyView("No books yet", "", `<a class="btn btn-primary" href="#/books/new">${ICON.plus(18)} New book</a>`)}`;
}

/* ==========================================================================
   Book editor
   ========================================================================== */
function bookEditorPage(tab) {
  const isNew = tab === null;
  const d = isNew ? { book: { title: "", author: "", description: "", language: myLang(), age_min: null, age_max: null, cover_color: "#BFE3EE", status: "draft" }, chapters: [], pages: [], quiz: null, questions: [] } : state.data;
  const b = d.book;
  const tabLink = (id, label, icon, count) =>
    `<a class="tab ${tab === id ? "on" : ""}" href="#/books/${b.id}${id === "details" ? "" : "/" + id}">${icon} ${label}${count != null ? ` <span class="count">${count}</span>` : ""}</a>`;
  const head = isNew ? `
    <div class="editor-head"><a class="link-btn" href="#/books">${ICON.left(16)} Books</a>
      <div class="editor-title"><h1>New book</h1></div></div>` : `
    <div class="editor-head">
      <a class="link-btn" href="#/books">${ICON.left(16)} Books</a>
      <div class="editor-title">
        ${cover(b, "cover-xs")}
        <div><h1>${esc(b.title)}</h1><div class="editor-meta">${statusPill(b.status)} <span class="muted">${d.chapters.length} chapter${d.chapters.length === 1 ? "" : "s"} · ${formatNumber(b.word_count)} words</span></div></div>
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
      ${tabLink("chapters", "Chapters", ICON.page(16), d.chapters.length)}
      ${tabLink("quiz", "Quiz", ICON.quiz(16), d.questions.length)}
    </nav>`;
  let body;
  if (isNew) setLangScheme(b.language);
  if (isNew || tab === "details") body = detailsForm(b, isNew);
  else if (tab === "chapters" || tab === "pages") body = chaptersEditor(d);
  else body = quizEditor(d);
  return head + body;
}

/* Title is the only required field; the cover is sent together with the form. */
function detailsForm(b, isNew) {
  const num = (v) => (v == null ? "" : v);
  return `
  <form class="details-grid" data-form="book" novalidate>
    <div class="details-lang">${langSwitch(b.language)}</div>
    <div class="panel form-panel">
      <label class="field"><span>Title</span><input name="title" value="${esc(b.title)}" maxlength="200" required></label>
      <label class="field"><span>Author</span><input name="author" value="${esc(b.author)}" maxlength="200"></label>
      <label class="field"><span>Description</span><textarea name="description" rows="5" maxlength="5000">${esc(b.description)}</textarea></label>
      <div class="field-row">
        <label class="field"><span>Age from</span><input name="age_min" type="number" min="0" max="99" value="${num(b.age_min)}"></label>
        <label class="field"><span>Age to</span><input name="age_max" type="number" min="0" max="99" value="${num(b.age_max)}"></label>
        <label class="field"><span>Colour</span><input name="cover_color" type="color" value="${esc(b.cover_color)}"></label>
      </div>
      <p class="form-error" role="alert"></p>
      <div class="form-actions">
        <button class="btn btn-primary" type="submit">${isNew ? "Create book" : "Save"}</button>
        ${isNew ? `<a class="btn btn-ghost" href="#/books">Cancel</a>` : ""}
      </div>
    </div>
    <div class="side-col">
      <section class="panel cover-panel">
        <h3>Cover</h3>
        <div class="cover-preview">${cover(b, "cover-edit")}</div>
        <label class="btn btn-ghost btn-sm file-btn">${ICON.image(16)} <span>${b.cover_path ? "Replace" : "Choose image"}</span>
          <input type="file" name="cover_file" class="visually-hidden" accept="image/jpeg,image/png,image/webp" data-input="cover"></label>
        ${b.cover_path ? `<button type="button" class="link-btn" data-a="remove-cover">Remove</button>` : ""}
        <p class="muted small">JPG, PNG or WebP · up to 5 MB</p>
      </section>
      ${isNew ? "" : `<button type="button" class="btn btn-danger btn-sm" data-a="delete-book">${ICON.trash(16)} Delete book</button>`}
    </div>
  </form>`;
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
    language: f.language === "pt" ? "pt" : "en",
  };
  if (!out.title) throw new Error("Title is required.");
  for (const k of ["age_min", "age_max"]) if (out[k] != null && (!Number.isInteger(out[k]) || out[k] < 0 || out[k] > 99)) throw new Error("Age must be a whole number from 0 to 99.");
  if (out.age_min != null && out.age_max != null && out.age_min > out.age_max) throw new Error("'Age from' can't be higher than 'Age to'.");
  return out;
}

/* ---------- Chapters (each chapter is one block of text) ---------- */
function chapterText(d, chapterId) {
  return d.pages.filter((p) => p.chapter_id === chapterId).sort((a, b) => a.position - b.position).map((p) => p.content).join("\n\n");
}
function chapterWords(d, chapterId) {
  return d.pages.filter((p) => p.chapter_id === chapterId).reduce((a, p) => a + p.word_count, 0);
}

function chaptersEditor(d) {
  const rows = d.chapters.map((c, ci) => {
    const text = chapterText(d, c.id);
    return `
    <li class="ch-row">
      <span class="ch-icon">${ci + 1}</span>
      <button class="ch-main" data-a="chapter-edit" data-id="${c.id}">
        <b>${esc(c.title || `Chapter ${ci + 1}`)}</b>
        <span class="muted">${esc(text.slice(0, 160))}${text.length > 160 ? "…" : ""}</span>
      </button>
      <span class="muted small nowrap">${formatNumber(chapterWords(d, c.id))} words</span>
      <div class="row-actions">
        <button class="icon-btn" data-a="chapter-edit" data-id="${c.id}" aria-label="Edit chapter">${ICON.edit(16)}</button>
        <button class="icon-btn danger" data-a="chapter-delete" data-id="${c.id}" aria-label="Delete chapter">${ICON.trash(16)}</button>
      </div>
    </li>`;
  }).join("");
  return `
    ${d.chapters.length ? `<ol class="ch-list panel">${rows}</ol>` : emptyView("No chapters yet")}
    <button class="btn btn-primary" data-a="chapter-add">${ICON.plus(18)} Add chapter</button>`;
}

function chapterModal(d, chapter) {
  const n = chapter ? d.chapters.indexOf(chapter) + 1 : d.chapters.length + 1;
  openModal(chapter ? `Chapter ${n}` : "New chapter", `
    <form data-form="chapter" data-id="${chapter?.id || ""}" novalidate>
      <label class="field"><span>Title</span><input name="title" value="${esc(chapter?.title || "")}" maxlength="200" placeholder="Chapter ${n}"></label>
      <label class="field"><span>Text</span>
        <textarea name="content" rows="16" data-input="chapter-text">${esc(chapter ? chapterText(d, chapter.id) : "")}</textarea></label>
      <p class="muted small chapter-counter"></p>
      <p class="form-error" role="alert"></p>
      <div class="modal-foot">
        <button class="btn btn-ghost" type="button" data-a="close-modal">Cancel</button>
        <button class="btn btn-primary" type="submit">Save</button>
      </div>
    </form>`, { wide: true });
  updateChapterCounter();
}
function updateChapterCounter() {
  const ta = $("textarea[data-input=chapter-text]");
  if (ta) $(".chapter-counter").textContent = `${formatNumber(countWords(ta.value))} words`;
}

/* ---------- Quiz ---------- */
/* Questions point at the chapter's text (its page); this maps page → chapter number. */
function chapterOfPage(d) {
  const m = new Map();
  d.chapters.forEach((c, i) => d.pages.filter((p) => p.chapter_id === c.id).forEach((p) => m.set(p.id, i + 1)));
  return m;
}
function chapterTargets(d) {
  return d.chapters.map((c, i) => {
    const page = d.pages.filter((p) => p.chapter_id === c.id).sort((a, b) => a.position - b.position)[0];
    return page && { pageId: page.id, label: `After chapter ${i + 1}${c.title ? ` — ${c.title}` : ""}` };
  }).filter(Boolean);
}

function quizEditor(d) {
  const chNo = chapterOfPage(d);
  const q = d.quiz;
  const questions = d.questions;
  const placement = (x) => (x.page_id && chNo.has(x.page_id) ? `After chapter ${chNo.get(x.page_id)}` : "End of book");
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
  const hasTargets = chapterTargets(d).length > 0;
  return `
    ${q && questions.length ? `<div class="quiz-bar">
      ${q.status === "published" ? `<span class="pill pill-ok">${ICON.check(13)} Published</span>` : `<span class="pill pill-draft">Draft</span>`}
      <div class="editor-actions">
        <a class="btn btn-ghost btn-sm" href="index.html#/preview/${d.book.id}" target="_blank" rel="noopener">${ICON.eye(16)} Preview</a>
        ${q.status === "published"
          ? `<button class="btn btn-ghost btn-sm" data-a="quiz-unpublish">Unpublish</button>`
          : `<button class="btn btn-success btn-sm" data-a="quiz-publish">${ICON.check(16)} Publish quiz</button>`}
      </div>
    </div>` : ""}
    ${questions.length ? `<ol class="question-list">${list}</ol>` : emptyView("No questions yet", hasTargets ? "" : "Add a chapter first.")}
    <button class="btn btn-primary" data-a="q-add" ${hasTargets ? "" : "disabled"}>${ICON.plus(18)} Add question</button>`;
}

function questionModal(q) {
  const d = state.data;
  const targets = chapterTargets(d);
  const chNo = chapterOfPage(d);
  // a question still pointing at an old, merged page shows under its chapter
  const current = q?.page_id ? targets.find((t) => chNo.get(t.pageId) === chNo.get(q.page_id))?.pageId : "";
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
      <label class="field"><span>Show</span>
        <select name="page_id">
          ${targets.map((t) => `<option value="${t.pageId}" ${current === t.pageId ? "selected" : ""}>${esc(t.label)}</option>`).join("")}
          <option value="" ${q && !current ? "selected" : ""}>At the end of the book</option>
        </select></label>
      <div class="field"><span>Answers <small class="muted">· mark the correct one</small></span>
        <div class="option-edits">${options.map(opt).join("")}</div>
        <button type="button" class="link-btn" data-a="q-option-add">${ICON.plus(14)} Add answer</button>
      </div>
      <p class="form-error" role="alert"></p>
      <div class="modal-foot">
        <button class="btn btn-ghost" type="button" data-a="close-modal">Cancel</button>
        <button class="btn btn-primary" type="submit">Save</button>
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
      <td class="num" data-label="Avg WPM">${s.avg_wpm ?? "—"}</td>
      <td class="num" data-label="Words">${formatNumber(s.words)}</td>
      <td class="num" data-label="Time">${formatDuration(s.active_ms)}</td>
      <td class="num" data-label="Books">${s.books_completed}</td>
      <td class="num" data-label="Streak">${s.current_streak}</td>
      <td class="num" data-label="Quiz">${s.quiz_avg != null ? s.quiz_avg + "%" : "—"}</td>
      <td class="muted nowrap" data-label="Last read">${timeAgo(s.last_read_at)}</td>
      <td class="muted nowrap" data-label="Joined">${formatDate(s.created_at)}</td>
    </tr>`).join("");
  const pending = invites.filter((i) => !i.used_at).length;
  return `
  <div class="section-head page-title"><h1>Students</h1><span class="muted">${students.length} registered · ${pending} waiting to sign up</span></div>
  ${invitePanel(invites)}
  <h2 class="sub-title">Registered students</h2>
  ${students.length ? `
  <input class="search" type="search" placeholder="Search by name or email…" value="${esc(state.studentSearch)}" data-input="student-search" aria-label="Search students">
  <section class="panel"><div class="table-wrap"><table class="table table-stack">
    <thead><tr><th>Student</th><th class="num">Avg WPM</th><th class="num">Words</th><th class="num">Time</th><th class="num">Books</th><th class="num">Streak</th><th class="num">Quiz</th><th>Last read</th><th>Joined</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="9" class="muted center">No students match "${esc(state.studentSearch)}".</td></tr>`}</tbody></table></div></section>`
  : emptyView("No students yet")}`;
}

const teacherPill = `<span class="pill pill-teacher">${ICON.shield(12)} Teacher</span>`;

/* Role switch of the invite form: student by default, teacher turns it red. */
function roleToggle(role) {
  const on = role === "admin";
  return `<div class="role-toggle ${on ? "on" : ""}">
    <button type="button" class="switch" role="switch" aria-checked="${on}" data-a="invite-role" aria-labelledby="role-label" aria-describedby="role-desc"><span class="knob"></span></button>
    <div><b id="role-label">Teacher access</b>
      <small id="role-desc">${on ? `${ICON.alert(13)} Can edit every book and see all students' data.` : "Off: joins as a student."}</small></div>
    <input type="hidden" name="role" value="${on ? "admin" : "student"}">
  </div>`;
}

/* The message to send after authorizing: editable, then copy, WhatsApp or email. */
function inviteModal(invite) {
  const m = inviteMessage(invite);
  openModal("Send the invitation", `
    <div class="invite-to">${flag(invite.language, 24, 16)}<b>${esc(invite.email)}</b>${invite.role === "admin" ? teacherPill : ""}</div>
    <label class="field"><span>Message <small class="muted">· you can edit it before sending</small></span>
      <textarea class="invite-msg" data-input="invite-msg" rows="8" lang="${invite.language === "pt" ? "pt-BR" : "en"}">${esc(m.body)}</textarea></label>
    <div class="invite-actions" data-email="${esc(invite.email)}" data-subject="${esc(m.subject)}" data-link="${esc(signupLink(invite))}">
      <a class="btn btn-whatsapp" data-share="whatsapp" target="_blank" rel="noopener">${ICON.chat(18)} WhatsApp</a>
      <a class="btn btn-ghost" data-share="email">${ICON.mail(18)} Email</a>
      <button type="button" class="btn btn-primary" data-a="invite-msg-copy">${ICON.copy(18)} Copy message</button>
    </div>
    <button type="button" class="link-btn invite-link-only" data-a="invite-link-copy">Copy only the link</button>`, { wide: true });
  updateShareLinks();
  fitTextarea($(".invite-msg"));
}
/* Grows a textarea with its text, so the dialog scrolls as one piece instead of
   showing a second scrollbar inside the message box. */
function fitTextarea(ta) {
  if (!ta || CSS.supports?.("field-sizing", "content")) return;
  ta.style.height = "auto";
  ta.style.height = `${ta.scrollHeight + 6}px`;
}
function updateShareLinks() {
  const box = $(".invite-actions");
  if (!box) return;
  const body = $(".invite-msg").value;
  $("[data-share=whatsapp]", box).href = `https://wa.me/?text=${encodeURIComponent(body)}`;
  $("[data-share=email]", box).href = `mailto:${encodeURIComponent(box.dataset.email)}?subject=${encodeURIComponent(box.dataset.subject)}&body=${encodeURIComponent(body)}`;
}
async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { prompt("Copy:", text); }
}

function invitePanel(invites) {
  const rows = invites.map((i) => `
    <tr>
      <td><div class="book-cell">${flag(i.language, 22, 15)}<span><b>${esc(i.email)}</b>${i.role === "admin" ? ` ${teacherPill}` : ""}${i.full_name ? `<small class="muted block">${esc(i.full_name)}</small>` : ""}</span></div></td>
      <td>${i.used_at
        ? `<span class="pill pill-ok">${ICON.check(13)} Account created</span>`
        : `<span class="pill pill-draft">Waiting to sign up</span>`}</td>
      <td class="muted nowrap">${formatDate(i.created_at)}</td>
      <td class="row-actions">${i.used_at
        ? (i.user_id ? `<a class="link-btn" href="#/students/${i.user_id}">View stats</a>` : "")
        : `<button class="btn btn-ghost btn-sm" data-a="invite-send" data-email="${esc(i.email)}" aria-label="Send invitation to ${esc(i.email)}">${ICON.send(14)} Send</button>
           <button class="icon-btn danger" data-a="invite-remove" data-email="${esc(i.email)}" aria-label="Remove authorization for ${esc(i.email)}">${ICON.trash(16)}</button>`}</td>
    </tr>`).join("");
  return `
  <section class="panel invite-panel">
    <div class="panel-head"><h3>Invitations</h3></div>
    <form class="invite-form" data-form="invite" novalidate>
      ${langSwitch(state.inviteLang || myLang())}
      <label class="field"><span>Emails</span>
        <textarea name="emails" rows="3" placeholder="name@email.com" required></textarea></label>
      <label class="field"><span>Name <small class="muted">(optional)</small></span>
        <input name="full_name" maxlength="120"></label>
      ${roleToggle("student")}
      <button class="btn btn-primary invite-submit" type="submit">${ICON.plus(16)} <span>Invite</span></button>
      <p class="form-error" role="alert"></p>
    </form>
    ${invites.length ? `<div class="table-wrap"><table class="table invite-table">
      <thead><tr><th>Email</th><th>Status</th><th>Authorized</th><th><span class="visually-hidden">Actions</span></th></tr></thead>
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
  <div class="student-lang" data-student-lang="${p.id}">${langSwitch(s.language, "student_language")}</div>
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

/* English | Português switches: book form, authorize form, student page. */
async function onLangPick(btn) {
  const sw = btn.closest(".lang-switch");
  const lang = btn.dataset.langPick;
  if (sw.dataset.value === lang) return;
  const prev = sw.dataset.value;
  pickLang(sw, lang);
  if (sw.closest("form[data-form=book]")) { setLangScheme(lang); state.dirty = true; return; }
  if (sw.closest("form[data-form=invite]")) { state.inviteLang = lang; return; }
  const holder = sw.closest("[data-student-lang]");
  if (holder) {
    try { await api.admin.setLanguage(holder.dataset.studentLang, lang); toast("Saved"); }
    catch (err) { pickLang(sw, prev); toast(err.message, "error"); }
  }
}

/* ==========================================================================
   Events
   ========================================================================== */
document.addEventListener("click", async (e) => {
  const row = e.target.closest("tr.row-link");
  if (row && !e.target.closest("a,button,input,select")) { location.hash = row.dataset.href; return; }
  const pick = e.target.closest("[data-lang-pick]");
  if (pick) return onLangPick(pick);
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
    case "my-lang": {
      const lang = otherLang(myLang());
      if (!(await act(el, async () => { state.profile = await api.updateMyProfile(state.profile.id, { default_language: lang }); }))) break;
      toast(`New books start in ${LANGS[lang].name}`);
      if (state.dirty) { el.outerHTML = el.outerHTML.replace(/<span class="flag"[\s\S]*<\/span>/, flag(lang, 26, 17)); break; }
      route();
      break;
    }
    case "sign-out": await api.auth.signOut().catch((err) => toast(err.message, "error")); break;
    case "retry": route(); break;
    case "close-modal": case "close-modal-bg":
      if (confirmDialog.resolve && $("[data-a=confirm-yes]")) { const r = confirmDialog.resolve; confirmDialog.resolve = null; r(false); }
      else closeModal();
      break;
    case "confirm-yes": case "confirm-no": { const r = confirmDialog.resolve; confirmDialog.resolve = null; r?.(a === "confirm-yes"); break; }
    case "need-pages": e.preventDefault(); toast("Add a chapter first."); break;

    /* --- book status --- */
    case "publish":
      if (await act(el, () => api.admin.saveBook(d.book.id, { status: "published" }), "Published")) reloadBook();
      break;
    case "unpublish":
      if (!(await confirmDialog("Unpublish this book?", "It will be hidden from students. Their progress is kept.", "Unpublish"))) return;
      if (await act(null, () => api.admin.saveBook(d.book.id, { status: "draft" }), "Moved to draft")) reloadBook();
      break;
    case "delete-book":
      if (!(await confirmDialog("Delete this book?", `<b>${esc(d.book.title)}</b> and its chapters and quiz will be deleted. Students' statistics are kept.`))) return;
      if (await act(null, () => api.admin.deleteBook(d.book), "Book deleted")) { state.dirty = false; location.hash = "#/books"; }
      break;
    case "remove-cover":
      if (await act(el, async () => { await api.admin.removeCover(d.book); }, "Cover removed")) reloadBook();
      break;

    /* --- chapters --- */
    case "chapter-add": chapterModal(d, null); break;
    case "chapter-edit": chapterModal(d, d.chapters.find((c) => c.id === id)); break;
    case "chapter-delete": {
      const c = d.chapters.find((x) => x.id === id);
      if (!(await confirmDialog("Delete this chapter?", `<b>${esc(c?.title || "This chapter")}</b> will be deleted.`))) return;
      if (await act(null, () => api.admin.deleteChapter(id), "Chapter deleted")) reloadBook();
      break;
    }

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
      wrap.insertAdjacentHTML("beforeend", `<div class="option-edit"><label class="correct-pick"><input type="radio" name="correct" value="${i}"></label><input class="input" name="option" maxlength="500"><button type="button" class="icon-btn danger" data-a="q-option-remove" aria-label="Remove answer">${ICON.close(16)}</button></div>`);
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
    case "invite-role": {
      const on = el.getAttribute("aria-checked") !== "true";
      el.closest(".role-toggle").outerHTML = roleToggle(on ? "admin" : "student");
      const form = $("form[data-form=invite]");
      form.classList.toggle("is-teacher", on);
      const submit = $(".invite-submit", form);
      submit.classList.toggle("btn-danger", on);
      submit.classList.toggle("btn-primary", !on);
      $("span", submit).textContent = on ? "Invite teacher" : "Invite";
      $("[data-a=invite-role]").focus();
      break;
    }
    case "invite-send": {
      const inv = d.invites.find((x) => x.email === el.dataset.email);
      if (inv) inviteModal(inv);
      break;
    }
    case "invite-msg-copy": await copyText($(".invite-msg").value, "Message copied"); break;
    case "invite-link-copy": await copyText($(".invite-actions").dataset.link, "Link copied"); break;
    case "invite-remove": {
      const email = el.dataset.email;
      if (!(await confirmDialog("Remove this email?", `<b>${esc(email)}</b> won't be able to sign up.`, "Remove"))) return;
      if (await act(null, () => api.admin.removeInvite(email), "Removed")) {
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
      const lang = form.language.value === "pt" ? "pt" : "en";
      const role = form.role.value === "admin" ? "admin" : "student";
      state.inviteLang = lang;
      const r = await api.admin.authorizeEmails(emails, form.full_name.value.trim(), lang, role);
      const parts = [];
      if (r.added.length) parts.push(`${r.added.length} ${role === "admin" ? `teacher${r.added.length === 1 ? "" : "s"} ` : ""}invited`);
      if (r.already.length) parts.push(`${r.already.length} already on the list`);
      if (r.invalid.length) parts.push(`not valid: ${r.invalid.join(", ")}`);
      state.data.invites = await api.admin.invites();
      render(studentsPage());
      if (r.invalid.length) {  // keep the invalid ones in the box so they can be fixed
        $("textarea[name=emails]").value = r.invalid.join("\n");
      }
      toast(parts.join(" · ") || "Nothing to add", r.invalid.length ? "error" : "info");
      // one person invited: the message is ready to send right away
      const fresh = r.added.length === 1 && state.data.invites.find((x) => x.email === r.added[0]);
      if (fresh && !fresh.used_at) inviteModal(fresh);
      return;
    }
    if (kind === "book") {
      const fields = readBookForm(form);
      const file = form.cover_file?.files?.[0] || null;
      const isNew = state.route[1] === "new";
      let saved = await api.admin.saveBook(isNew ? null : state.data.book.id, fields);
      if (file) {
        try { saved = await api.admin.uploadCover(saved, file); }
        catch (err) { toast(`Saved, but the cover failed: ${err.message}`, "error"); }
      }
      state.dirty = false;
      if (isNew) { toast("Book created"); location.hash = `#/books/${saved.id}/chapters`; }
      else { toast("Saved"); reloadBook(); }
      return;
    }
    if (kind === "chapter") {
      const content = form.content.value;
      if (!content.trim()) throw new Error("Write the chapter text.");
      await api.admin.saveChapter(state.data.book.id, form.dataset.id || null, form.title.value.trim(), content);
      closeModal();
      toast("Chapter saved");
      return reloadBook();
    }
    if (kind === "question") {
      const prompt = form.prompt.value.trim();
      const options = $$("input[name=option]", form).map((i) => i.value.trim());
      const checked = $("input[name=correct]:checked", form);
      if (!prompt) throw new Error("Write the question.");
      if (options.filter(Boolean).length < 2) throw new Error("Add at least two answers.");
      if (!checked) throw new Error("Mark the correct answer.");
      const correctIdx = Number(checked.value);
      if (!options[correctIdx]) throw new Error("The correct answer can't be empty.");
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
  if (t.dataset.input === "chapter-text") updateChapterCounter();
  if (t.dataset.input === "invite-msg") { updateShareLinks(); fitTextarea(t); }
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
  if (t.dataset.input === "cover" && t.files?.[0]) {
    // preview only: the image is uploaded when the form is saved
    const f = t.files[0];
    if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size > 5 * 1024 * 1024) {
      toast("Use a JPG, PNG or WebP image up to 5 MB.", "error");
      t.value = "";
      return;
    }
    const box = $(".cover-preview");
    if (box) box.innerHTML = `<div class="cover cover-edit"><img src="${URL.createObjectURL(f)}" alt=""></div>`;
    const label = t.closest("label")?.querySelector("span");
    if (label) label.textContent = f.name.length > 22 ? f.name.slice(0, 20) + "…" : f.name;
    state.dirty = true;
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
